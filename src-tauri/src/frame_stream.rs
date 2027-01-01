//! Trechos desenhados quadro a quadro no export. O frontend manda os pixels crus de
//! cada quadro pelo IPC binário, e eles entram direto na entrada de um ffmpeg.
//!
//! Antes cada quadro virava um PNG no JavaScript (toDataURL), ia em base64 pelo IPC,
//! era gravado no disco e depois lido de volta pelo ffmpeg: ~0,7 s por quadro em
//! 1080p, quase tudo comprimindo e descomprimindo PNG.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use tauri::ipc::{InvokeBody, Request};

use crate::{export_files, gpu, process};

/// Cabeçalho do quadro que diz a qual trecho ele pertence: "<export_id>:<trecho>".
const STREAM_HEADER: &str = "x-frame-stream";

struct Stream {
    child: Child,
    /// Fechar a entrada é o que avisa o ffmpeg de que os quadros acabaram.
    stdin: Option<ChildStdin>,
    /// Lido em paralelo: com o pipe cheio, o ffmpeg ficaria parado.
    stderr: Option<JoinHandle<Vec<u8>>>,
    segment: PathBuf,
    export_id: String,
    frame_bytes: usize,
    frames: u32,
    started_at: Instant,
}

impl Stream {
    fn stderr_text(&mut self) -> String {
        let text = self.stderr.take().and_then(|h| h.join().ok()).unwrap_or_default();
        String::from_utf8_lossy(&text).trim().to_string()
    }

    /// Encerra o ffmpeg e devolve o que ele escreveu no stderr.
    fn kill(&mut self) -> String {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        self.stderr_text()
    }
}

/// Trechos abertos. Cada um tem a própria trava: duas exportações em paralelo não
/// esperam uma pela outra enquanto o quadro é escrito.
static STREAMS: Mutex<BTreeMap<String, Arc<Mutex<Stream>>>> = Mutex::new(BTreeMap::new());

fn key(export_id: &str, seg_index: u32) -> String {
    format!("{export_id}:{seg_index}")
}

/// Tira o trecho da lista e encerra o ffmpeg dele.
fn abort(key: &str) -> Option<String> {
    let stream = STREAMS.lock().unwrap().remove(key)?;
    let reason = stream.lock().unwrap().kill();
    Some(reason)
}

/// Abre o ffmpeg que vai codificar o trecho `seg_index`, com o mesmo codificador,
/// tamanho e fps dos cortes diretos, para o concat final juntar sem recodificar.
#[tauri::command]
pub async fn start_frames_segment(
    project_path: String,
    seg_index: u32,
    fps: f64, // pode ser 23.976
    width: u32,
    height: u32,
    export_id: String,
    encoder: Option<gpu::Encoder>,
) -> Result<(), String> {
    if process::is_export_cancelled(&export_id) {
        return Err("exportação cancelada".into());
    }
    let segments = Path::new(&project_path).join("export_segments");
    std::fs::create_dir_all(&segments)
        .map_err(|e| format!("Erro ao criar pasta de segmentos: {e}"))?;
    let segment = segments.join(format!("seg_{seg_index:06}.mp4"));

    let encoder = encoder.unwrap_or_default();
    let mut ffmpeg = process::app_ffmpeg();
    ffmpeg
        .args(["-y", "-v", "error"])
        .args(encoder.input_args())
        .args(["-f", "rawvideo", "-pix_fmt", "rgba"])
        .args(["-s", &format!("{width}x{height}"), "-framerate", &fps.to_string()])
        .args(["-i", "pipe:0"])
        // O WebGL entrega as linhas de baixo para cima.
        .args(["-vf", &encoder.filters("vflip")])
        .args(encoder.output_args())
        .arg(export_files::partial_segment(&segment))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = ffmpeg.spawn().map_err(|e| format!("Erro ao iniciar o ffmpeg: {e}"))?;
    process::stop_with_app(&child);
    let stdin = child.stdin.take();
    let stderr = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut text = Vec::new();
            let _ = pipe.read_to_end(&mut text);
            text
        })
    });

    let stream = Stream {
        child,
        stdin,
        stderr,
        segment,
        export_id: export_id.clone(),
        frame_bytes: width as usize * height as usize * 4,
        frames: 0,
        started_at: Instant::now(),
    };
    // Uma tentativa anterior do mesmo trecho que ficou aberta.
    let previous = STREAMS
        .lock()
        .unwrap()
        .insert(key(&export_id, seg_index), Arc::new(Mutex::new(stream)));
    if let Some(previous) = previous {
        previous.lock().unwrap().kill();
    }
    Ok(())
}

/// Recebe um quadro (RGBA cru, largura x altura x 4 bytes) e o passa ao ffmpeg.
/// Só volta depois que o ffmpeg leu o quadro: se ele estiver mais lento que o
/// WebGL, o frontend espera em vez de acumular quadros na memória.
#[tauri::command]
pub async fn push_export_frame(request: Request<'_>) -> Result<(), String> {
    let key = request
        .headers()
        .get(STREAM_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or("quadro sem o trecho a que pertence")?
        .to_string();
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("o quadro precisa vir como bytes".into());
    };
    let stream = STREAMS.lock().unwrap().get(&key).cloned().ok_or("trecho não iniciado")?;
    let frame = bytes.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = stream.lock().unwrap();
        if process::is_export_cancelled(&guard.export_id) {
            drop(guard);
            abort(&key);
            return Err("exportação cancelada".to_string());
        }
        if frame.len() != guard.frame_bytes {
            return Err(format!("quadro com {} bytes, esperado {}", frame.len(), guard.frame_bytes));
        }
        let written = match guard.stdin.as_mut() {
            Some(stdin) => stdin.write_all(&frame),
            None => return Err("trecho já fechado".to_string()),
        };
        if let Err(e) = written {
            // O ffmpeg parou no meio (ex.: a placa de vídeo falhou): o motivo está no stderr.
            drop(guard);
            let reason = abort(&key).filter(|r| !r.is_empty()).unwrap_or_else(|| e.to_string());
            return Err(format!("FFmpeg (quadros→segmento) parou: {reason}"));
        }
        guard.frames += 1;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Avisa o ffmpeg de que os quadros acabaram, espera ele fechar o arquivo e dá ao
/// trecho o nome definitivo. Devolve o caminho do trecho.
#[tauri::command]
pub async fn finish_frames_segment(export_id: String, seg_index: u32) -> Result<String, String> {
    let stream = STREAMS
        .lock()
        .unwrap()
        .remove(&key(&export_id, seg_index))
        .ok_or("trecho não iniciado")?;

    tauri::async_runtime::spawn_blocking(move || {
        let mut s = stream.lock().unwrap();
        s.stdin.take();
        loop {
            if process::is_export_cancelled(&s.export_id) {
                s.kill();
                return Err("exportação cancelada".to_string());
            }
            if let Some(status) = s.child.try_wait().map_err(|e| e.to_string())? {
                let stderr = s.stderr_text();
                if !status.success() {
                    return Err(format!("FFmpeg (quadros→segmento {seg_index}) erro: {stderr}"));
                }
                export_files::finish_segment(&s.segment)?;
                let seconds = s.started_at.elapsed().as_secs_f64();
                println!(
                    "[frames_segment] seg {seg_index}: {} quadros em {seconds:.2}s ({:.0} ms por quadro)",
                    s.frames,
                    seconds * 1000.0 / s.frames.max(1) as f64,
                );
                return Ok(s.segment.to_string_lossy().to_string());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Encerra um trecho aberto quando a exportação falha ou é cancelada no meio dele.
#[tauri::command]
pub async fn abort_frames_segment(export_id: String, seg_index: u32) {
    abort(&key(&export_id, seg_index));
}
