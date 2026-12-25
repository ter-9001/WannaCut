//! Programas externos (ffmpeg, ffprobe, yt-dlp...).

use std::ffi::OsStr;
use std::process::{Child, Command};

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
