//! Proxies de preview: cópias 540p dos vídeos da timeline, usadas só para tocar
//! no editor. O export sempre lê o arquivo original.
//!
//! Ficam em `<projeto>/proxies/` e são geradas uma por vez, com prioridade baixa.

use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Emitter};

const PROXY_SHORT_SIDE: u32 = 540;
/// Vídeos já pequenos não ganham proxy: a economia não paga a conversão.
const MIN_SOURCE_SHORT_SIDE: u32 = 720;
const PROXY_SUFFIX: &str = ".proxy.mp4";
const TEMP_SUFFIX: &str = ".proxy.tmp";
/// Não gera proxies se sobrar menos que isso no disco.
const MIN_FREE_BYTES: u64 = 3 * 1024 * 1024 * 1024;

#[derive(Serialize, Debug)]
pub struct PreviewProxy {
    path: String,
    /// Tamanho do vídeo original: máscara e posição são medidas nele.
    width: u32,
    height: u32,
}

#[derive(Clone, Serialize)]
struct ProxyReady {
    project_path: String,
    file_name: String,
}

struct Queue {
    project: String,
    pending: VecDeque<String>,
    /// (projeto, arquivo) em conversão. Termina mesmo se o usuário trocar de projeto:
    /// cancelar fazia um vídeo longo recomeçar do zero a cada troca.
    current: Option<(String, String)>,
    /// Já falharam nesta sessão: não tenta de novo.
    failed: HashSet<String>,
    running: bool,
}

static QUEUE: Mutex<Option<Queue>> = Mutex::new(None);

fn with_queue<T>(f: impl FnOnce(&mut Queue) -> T) -> T {
    let mut guard = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(|| Queue {
        project: String::new(),
        pending: VecDeque::new(),
        current: None,
        failed: HashSet::new(),
        running: false,
    }))
}

/// Muda quando o arquivo original muda, então um proxy velho nunca é reaproveitado.
fn source_key(source: &Path) -> Option<String> {
    let meta = fs::metadata(source).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    let mut hasher = DefaultHasher::new();
    source.file_name()?.hash(&mut hasher);
    meta.len().hash(&mut hasher);
    modified.as_nanos().hash(&mut hasher);
    Some(format!("{:016x}", hasher.finish()))
}

/// Nome do proxy: `<chave>-<largura>x<altura>.proxy.mp4`
fn find_proxy(source: &Path, dir: &Path) -> Option<PreviewProxy> {
    let key = source_key(source)?;
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let size = name
            .strip_prefix(&key)
            .and_then(|n| n.strip_prefix('-'))
            .and_then(|n| n.strip_suffix(PROXY_SUFFIX))
            .and_then(|n| n.split_once('x'));
        if let Some((w, h)) = size {
            return Some(PreviewProxy {
                path: entry.path().to_string_lossy().into_owned(),
                width: w.parse().ok()?,
                height: h.parse().ok()?,
            });
        }
    }
    None
}

fn project_proxy(project: &Path, file_name: &str) -> Option<PreviewProxy> {
    find_proxy(&project.join("videos").join(file_name), &project.join("proxies"))
}

fn probe_size(source: &Path) -> Option<(u32, u32)> {
    let output = Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "v:0"])
        .args(["-show_entries", "stream=width,height", "-of", "csv=p=0:s=x"])
        .arg(source)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let (w, h) = text.lines().next()?.trim().trim_end_matches('x').split_once('x')?;
    Some((w.parse().ok()?, h.parse().ok()?))
}

#[cfg(unix)]
fn free_bytes(dir: &Path) -> Option<u64> {
    let output = Command::new("df").args(["-Pk"]).arg(dir).output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let available = text.lines().nth(1)?.split_whitespace().nth(3)?;
    Some(available.parse::<u64>().ok()? * 1024)
}

#[cfg(not(unix))]
fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

fn ffmpeg_low_priority() -> Command {
    if cfg!(unix) {
        let mut command = Command::new("nice");
        command.args(["-n", "15", "ffmpeg"]);
        command
    } else {
        Command::new("ffmpeg")
    }
}

/// Apaga restos de conversões interrompidas e proxies de vídeos que mudaram ou saíram.
fn clean_stale(project: &Path, converting: Option<String>) {
    let Ok(videos) = fs::read_dir(project.join("videos")) else { return };
    let keys: HashSet<String> = videos.flatten().filter_map(|v| source_key(&v.path())).collect();
    let Ok(entries) = fs::read_dir(project.join("proxies")) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let key = name.split('-').next().unwrap_or_default();
        let stale_proxy = name.ends_with(PROXY_SUFFIX) && !keys.contains(key);
        let abandoned = name.ends_with(TEMP_SUFFIX) && converting.as_deref() != name.strip_suffix(TEMP_SUFFIX);
        if stale_proxy || abandoned {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Ok(true) = gerado. Ok(false) = não precisa.
fn build_proxy(source: &Path, dir: &Path) -> Result<bool, String> {
    let (width, height) = probe_size(source).ok_or("não foi possível ler o tamanho do vídeo")?;
    if width.min(height) < MIN_SOURCE_SHORT_SIDE {
        return Ok(false);
    }

    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if free_bytes(dir).is_some_and(|free| free < MIN_FREE_BYTES) {
        return Err("pouco espaço em disco".into());
    }

    let key = source_key(source).ok_or("vídeo original não encontrado")?;
    let temp: PathBuf = dir.join(format!("{key}{TEMP_SUFFIX}"));
    let target = dir.join(format!("{key}-{width}x{height}{PROXY_SUFFIX}"));

    // Lado menor em 540 (funciona para vertical). GOP curto deixa o seek rápido.
    let scale = format!(
        "scale='if(gt(iw,ih),-2,{s})':'if(gt(iw,ih),{s},-2)'",
        s = PROXY_SHORT_SIDE
    );
    let status = ffmpeg_low_priority()
        .args(["-v", "error", "-nostdin", "-y", "-threads", "4", "-i"])
        .arg(source)
        .args(["-map", "0:v:0", "-an", "-sn", "-dn", "-vf", &scale])
        .args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-g", "12"])
        .args(["-pix_fmt", "yuv420p", "-threads", "4", "-movflags", "+faststart", "-f", "mp4"])
        .arg(&temp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;

    if !status.success() {
        let _ = fs::remove_file(&temp);
        return Err(format!("ffmpeg terminou com {status}"));
    }
    fs::rename(&temp, &target).map_err(|e| e.to_string())?;
    Ok(true)
}

fn run_queue(app: AppHandle) {
    loop {
        let job = with_queue(|q| {
            q.current = q.pending.pop_front().map(|file| (q.project.clone(), file));
            if q.current.is_none() {
                q.running = false;
            }
            q.current.clone()
        });
        let Some((project, file_name)) = job else { return };

        let root = Path::new(&project);
        let result = build_proxy(&root.join("videos").join(&file_name), &root.join("proxies"));
        match result {
            Ok(true) => {
                let _ = app.emit("preview-proxy-ready", ProxyReady { project_path: project, file_name });
            }
            Ok(false) => {}
            Err(e) => {
                eprintln!("[proxy] {file_name}: {e}");
                with_queue(|q| q.failed.insert(format!("{project}/{file_name}")));
            }
        }
    }
}

/// Põe na fila os vídeos que ainda não têm proxy. Trocar de projeto (ou passar um
/// caminho vazio) esvazia a fila; só a conversão em andamento vai até o fim.
#[tauri::command]
pub async fn prepare_preview_proxies(app: AppHandle, project_path: String, file_names: Vec<String>) {
    let project = Path::new(&project_path);
    let (switched, converting) = with_queue(|q| {
        let switched = q.project != project_path;
        if switched {
            q.project = project_path.clone();
            q.pending.clear();
        }
        (switched, q.current.clone().filter(|(p, _)| *p == project_path).map(|(_, file)| file))
    });
    if switched && !project_path.is_empty() {
        let key = converting.and_then(|file| source_key(&project.join("videos").join(file)));
        clean_stale(project, key);
    }

    let missing: Vec<String> =
        file_names.into_iter().filter(|name| project_proxy(project, name).is_none()).collect();

    let start = with_queue(|q| {
        if q.project != project_path {
            return false; // trocou de projeto enquanto isto rodava
        }
        for name in missing {
            let known = q.pending.contains(&name)
                || q.current.as_ref().is_some_and(|(p, file)| *p == project_path && *file == name)
                || q.failed.contains(&format!("{project_path}/{name}"));
            if !known {
                q.pending.push_back(name);
            }
        }
        let start = !q.running && !q.pending.is_empty();
        q.running |= start;
        start
    });
    if start {
        std::thread::spawn(move || run_queue(app));
    }
}

#[tauri::command]
pub async fn get_preview_proxy(project_path: String, file_name: String) -> Option<PreviewProxy> {
    project_proxy(Path::new(&project_path), &file_name)
}

/// Proxy de um vídeo de efeito (VHS, poeira). São curtos, então é criado na hora do
/// primeiro uso, em `<configurações>/effects/proxies/`.
#[tauri::command]
pub async fn get_effect_proxy(settings_folder: String, video_name: String) -> Option<PreviewProxy> {
    let effects = Path::new(&settings_folder).join("effects");
    let (source, dir) = (effects.join(&video_name), effects.join("proxies"));
    if let Some(proxy) = find_proxy(&source, &dir) {
        return Some(proxy);
    }
    if let Err(e) = build_proxy(&source, &dir) {
        eprintln!("[proxy] {video_name}: {e}");
    }
    find_proxy(&source, &dir)
}
