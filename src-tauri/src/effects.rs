//! Vídeos dos efeitos (VHS, poeira): baixados no primeiro uso para `<configurações>/effects/`.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const SERVER: &str = "https://wannacut.app/assets/effects";

#[derive(Clone, Serialize)]
struct EffectDownload<'a> {
    name: &'a str,
    /// "downloading", "preparing", "done" ou "failed"
    state: &'a str,
    /// None quando o servidor não diz o tamanho.
    percent: Option<u8>,
}

pub fn notify(app: &AppHandle, name: &str, state: &str, percent: Option<u8>) {
    let _ = app.emit("effect-download", EffectDownload { name, state, percent });
}

/// Todo MP4/MOV tem "ftyp" depois do tamanho do primeiro bloco. Antes, uma página de erro
/// do servidor era salva com o nome do vídeo e o efeito nunca mais funcionava.
fn is_video(path: &Path) -> bool {
    let mut head = [0u8; 8];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head[4..] == b"ftyp"
}

/// Um download por arquivo: preview e exportação podem pedir o mesmo efeito juntos.
fn lock_for(path: &Path) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: Mutex<Option<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> = Mutex::new(None);
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    locks.get_or_insert_with(HashMap::new).entry(path.to_path_buf()).or_default().clone()
}

/// Baixa `url` para `file`, que só aparece com esse nome depois de completo.
async fn download(url: &str, file: &Path, mut on_percent: impl FnMut(Option<u8>)) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    on_percent(None);
    let mut response = client.get(url).send().await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;

    let total = response.content_length().filter(|t| *t > 0);
    let temp = file.with_extension("download");
    let result = async {
        let mut out = std::fs::File::create(&temp).map_err(|e| e.to_string())?;
        let (mut received, mut shown) = (0u64, None);
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            out.write_all(&chunk).map_err(|e| e.to_string())?;
            received += chunk.len() as u64;
            let percent = total.map(|t| (received * 100 / t).min(100) as u8);
            if percent != shown {
                shown = percent;
                on_percent(percent);
            }
        }
        out.flush().map_err(|e| e.to_string())?;
        drop(out);
        if total.is_some_and(|t| t != received) {
            return Err("download incompleto".to_string());
        }
        if !is_video(&temp) {
            return Err("o servidor não devolveu um vídeo".to_string());
        }
        std::fs::rename(&temp, file).map_err(|e| e.to_string())
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[tauri::command]
pub async fn sync_video_effect(app: AppHandle, settings_folder: String, video_name: String) -> Result<String, String> {
    if video_name.contains(['/', '\\']) || video_name.contains("..") {
        return Err("nome de efeito inválido".into());
    }
    let dir = Path::new(&settings_folder).join("effects");
    let file = dir.join(&video_name);
    let path = file.to_string_lossy().into_owned();

    let lock = lock_for(&file);
    let _guard = lock.lock().await;
    if is_video(&file) {
        return Ok(path);
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let result = download(&format!("{SERVER}/{video_name}"), &file, |percent| {
        notify(&app, &video_name, "downloading", percent)
    })
    .await;
    match result {
        Ok(()) => {
            notify(&app, &video_name, "done", None);
            Ok(path)
        }
        Err(e) => {
            eprintln!("[efeito] {video_name}: {e}");
            notify(&app, &video_name, "failed", None);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Servidor de uma resposta só; devolve o endereço.
    fn serve(status: u16, body: Vec<u8>) -> String {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}/VHS.mp4", server.server_addr());
        std::thread::spawn(move || {
            let request = server.recv().unwrap();
            let length = body.len();
            let _ = request.respond(tiny_http::Response::new(
                status.into(), vec![], std::io::Cursor::new(body), Some(length), None,
            ).with_chunked_threshold(usize::MAX));
        });
        url
    }

    fn target(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wannacut_effects_{}_{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("VHS.mp4")
    }

    fn run(url: &str, file: &Path) -> (Result<(), String>, Vec<Option<u8>>) {
        let mut seen = vec![];
        let result = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap()
            .block_on(download(url, file, |p| seen.push(p)));
        (result, seen)
    }

    #[test]
    fn baixa_mostrando_a_porcentagem() {
        let mut body = b"\0\0\0\x20ftypisom".to_vec();
        body.resize(3_000_000, 7);
        let file = target("ok");
        let (result, seen) = run(&serve(200, body.clone()), &file);
        result.unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), body);
        assert!(!file.with_extension("download").exists());
        let values: Vec<u8> = seen.iter().flatten().copied().collect();
        assert_eq!(values.last(), Some(&100));
        assert!(values.len() > 3 && values.windows(2).all(|w| w[0] < w[1]), "{values:?}");
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn erro_do_servidor_nao_vira_arquivo() {
        for (name, status) in [("erro", 522), ("pagina", 200)] {
            let file = target(name);
            let (result, _) = run(&serve(status, b"<!DOCTYPE html><p>erro</p>".to_vec()), &file);
            assert!(result.is_err());
            assert_eq!(std::fs::read_dir(file.parent().unwrap()).unwrap().count(), 0);
            std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
        }
    }

    #[test]
    fn pagina_salva_antes_nao_conta_como_video() {
        let file = target("velho");
        std::fs::write(&file, "<!DOCTYPE html>").unwrap();
        assert!(!is_video(&file));
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }
}
