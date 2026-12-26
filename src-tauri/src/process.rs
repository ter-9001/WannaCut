//! Programas externos (ffmpeg, ffprobe, yt-dlp...).

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::sync::Mutex;
use std::time::Duration;

/// Não abre uma janela de terminal para o programa.
#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

/// Igual a `Command::new`, mas no Windows não pisca uma janela preta a cada chamada.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// ffmpeg com prioridade baixa, para conversões em segundo plano.
#[cfg(windows)]
pub fn background_ffmpeg() -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new("ffmpeg");
    command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    command
}

/// ffmpeg com prioridade baixa, para conversões em segundo plano.
#[cfg(not(windows))]
pub fn background_ffmpeg() -> Command {
    let mut command = Command::new("nice");
    command.args(["-n", "15", "ffmpeg"]);
    #[cfg(target_os = "linux")]
    die_with_app(&mut command);
    command
}

/// ffmpeg que é encerrado se o app fechar. No Windows, chamar também `stop_with_app`.
pub fn app_ffmpeg() -> Command {
    #[allow(unused_mut)]
    let mut ffmpeg = command("ffmpeg");
    #[cfg(target_os = "linux")]
    die_with_app(&mut ffmpeg);
    ffmpeg
}

/// Se o app fechar (ou cair), a conversão para junto. Sem isto o ffmpeg continuava
/// sozinho, pesando no PC, e o resultado era jogado fora.
#[cfg(target_os = "linux")]
fn die_with_app(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    extern "C" {
        fn prctl(option: i32, ...) -> i32;
    }
    const PR_SET_PDEATHSIG: i32 = 1;
    const SIGTERM: std::ffi::c_ulong = 15;
    // SAFETY: prctl é uma chamada direta ao kernel, segura entre o fork e o exec.
    unsafe {
        command.pre_exec(|| {
            prctl(PR_SET_PDEATHSIG, SIGTERM);
            Ok(())
        });
    }
}

/// No Linux quem cuida disso é o `die_with_app`, antes de o programa começar.
#[cfg(not(windows))]
pub fn stop_with_app(_child: &Child) {}

/// Põe o programa num "job" do Windows que é encerrado junto com o app, mesmo se ele cair.
#[cfg(windows)]
pub fn stop_with_app(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    // O handle fica aberto até o app terminar: é o fechamento dele que encerra o job.
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| {
        // SAFETY: a struct só tem números e ponteiros, então zerada é válida, e o
        // tamanho passado é o dela.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            );
            job as usize
        }
    });
    if job != 0 {
        // SAFETY: os dois handles estão abertos. Se falhar, só perde o encerramento automático.
        unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle() as _) };
    }
}

/// Exportações canceladas pelo usuário. Cada exportação tem um id próprio, então
/// cancelar uma não afeta as outras nem a próxima do mesmo projeto.
static CANCELLED_EXPORTS: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub fn cancel_export(export_id: String) {
    CANCELLED_EXPORTS.lock().unwrap().insert(export_id);
}

pub fn is_export_cancelled(export_id: &str) -> bool {
    CANCELLED_EXPORTS.lock().unwrap().contains(export_id)
}

/// Roda um ffmpeg da exportação e espera terminar. Se ela for cancelada (ou o app
/// fechar), o ffmpeg é encerrado na hora.
pub async fn export_ffmpeg<I, S>(export_id: &str, args: I) -> Result<Output, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    export_ffmpeg_with_progress(export_id, args, |_| {}).await
}

/// Igual a `export_ffmpeg`, avisando a cada meio segundo quantos segundos de vídeo
/// já foram gravados.
pub async fn export_ffmpeg_with_progress<I, S>(
    export_id: &str,
    args: I,
    on_progress: impl Fn(f64) + Send + 'static,
) -> Result<Output, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut ffmpeg = app_ffmpeg();
    ffmpeg
        .args(["-nostats", "-progress", "pipe:1"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let export_id = export_id.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        run_until_cancelled(&export_id, ffmpeg, on_progress)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run_until_cancelled(
    export_id: &str,
    mut command: Command,
    on_progress: impl Fn(f64) + Send + 'static,
) -> Result<Output, String> {
    if is_export_cancelled(export_id) {
        return Err("exportação cancelada".into());
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    stop_with_app(&child);

    // Lido em paralelo: com o pipe cheio, o ffmpeg ficaria parado.
    let mut pipe = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut text = Vec::new();
        if let Some(pipe) = pipe.as_mut() {
            let _ = pipe.read_to_end(&mut text);
        }
        text
    });

    // Termina sozinho quando o ffmpeg fecha a saída.
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let time = line.strip_prefix("out_time_us=").and_then(|t| t.parse::<f64>().ok());
                if let Some(microseconds) = time {
                    on_progress((microseconds / 1_000_000.0).max(0.0));
                }
            }
        });
    }

    loop {
        if is_export_cancelled(export_id) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = reader.join();
            return Err("exportação cancelada".into());
        }
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            let stderr = reader.join().unwrap_or_default();
            return Ok(Output { status, stdout: Vec::new(), stderr });
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Grava o arquivo final com um nome temporário, na mesma pasta, e só troca para o nome
/// escolhido quando fica pronto. Assim, cancelar não deixa um vídeo pela metade nem
/// estraga um arquivo que já existia. `args` são os do ffmpeg, sem o arquivo de saída.
pub async fn export_ffmpeg_to_target(
    export_id: &str,
    mut args: Vec<String>,
    target: &Path,
) -> Result<(), String> {
    let stem = target.file_stem().unwrap_or_default().to_string_lossy();
    let extension = target.extension().unwrap_or_default().to_string_lossy();
    let short_id: String = export_id.chars().take(8).collect();
    let partial = target.with_file_name(format!("{stem}.{short_id}.part.{extension}"));
    args.push(partial.to_string_lossy().to_string());

    let result = match export_ffmpeg(export_id, args).await {
        Ok(output) if !output.status.success() => {
            Err(String::from_utf8_lossy(&output.stderr).to_string())
        }
        Ok(_) if is_export_cancelled(export_id) => Err("exportação cancelada".into()),
        Ok(_) => std::fs::rename(&partial, target).map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    if result.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn folder(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("wannacut-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn video(seconds: &str) -> Vec<String> {
        // -re: gera em tempo real, para dar tempo de cancelar no meio.
        ["-y", "-re", "-f", "lavfi", "-i", "testsrc=s=64x64:r=10", "-t", seconds]
            .map(String::from)
            .to_vec()
    }

    #[test]
    fn cancel_stops_ffmpeg_and_keeps_the_existing_file() {
        let dir = folder("cancel");
        let target = dir.join("video.mp4");
        std::fs::write(&target, "antigo").unwrap();
        let started = Instant::now();
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(700));
            cancel_export("teste-cancelar".into());
        });
        let result = tauri::async_runtime::block_on(export_ffmpeg_to_target(
            "teste-cancelar",
            video("30"),
            &target,
        ));
        assert!(result.is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(std::fs::read(&target).unwrap(), b"antigo");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reports_progress() {
        let times = std::sync::Arc::new(Mutex::new(Vec::new()));
        let seen = times.clone();
        let args = ["-f", "lavfi", "-i", "testsrc=s=64x64:r=10", "-t", "3", "-f", "null", "-"];
        let done = export_ffmpeg_with_progress("teste-progresso", args, move |t| {
            seen.lock().unwrap().push(t)
        });
        assert!(tauri::async_runtime::block_on(done).unwrap().status.success());
        std::thread::sleep(Duration::from_millis(200));
        assert!((times.lock().unwrap().last().unwrap() - 3.0).abs() < 0.2);
    }

    #[test]
    fn finished_export_replaces_the_target() {
        let dir = folder("finish");
        let target = dir.join("video.mp4");
        std::fs::write(&target, "antigo").unwrap();
        tauri::async_runtime::block_on(export_ffmpeg_to_target("teste-ok", video("1"), &target))
            .unwrap();
        assert!(std::fs::metadata(&target).unwrap().len() > 500);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
