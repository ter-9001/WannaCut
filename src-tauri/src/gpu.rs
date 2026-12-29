//! Placa de vídeo escolhida nas configurações: usada para codificar a exportação e,
//! no Linux, para desenhar a interface.

use crate::process;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Debug)]
enum Vendor {
    Nvidia,
    Amd,
    Intel,
}

impl Vendor {
    fn from_name(name: &str) -> Option<Self> {
        let name = name.to_lowercase();
        let has = |words: &[&str]| words.iter().any(|w| name.contains(w));
        if has(&["nvidia", "geforce", "quadro", "rtx", "gtx"]) {
            Some(Self::Nvidia)
        } else if has(&["amd", "radeon"]) {
            Some(Self::Amd)
        } else if has(&["intel"]) {
            Some(Self::Intel)
        } else {
            None
        }
    }

    #[cfg(target_os = "linux")]
    fn pci_id(self) -> u32 {
        match self {
            Self::Nvidia => 0x10de,
            Self::Amd => 0x1002,
            Self::Intel => 0x8086,
        }
    }
}

/// Placas de verdade, sem repetir e sem os renderizadores por software.
fn detect_gpus() -> Vec<(String, wgpu::DeviceType)> {
    let mut gpus: Vec<(String, wgpu::DeviceType)> = Vec::new();
    // O OpenGL repete as mesmas placas com outro nome: só serve se for o único.
    for backends in [wgpu::Backends::PRIMARY, wgpu::Backends::GL] {
        for adapter in wgpu::Instance::default().enumerate_adapters(backends) {
            let info = adapter.get_info();
            let known = gpus.iter().any(|g| g.0 == info.name);
            if info.device_type != wgpu::DeviceType::Cpu && !known {
                gpus.push((info.name, info.device_type));
            }
        }
        if !gpus.is_empty() {
            break;
        }
    }
    gpus
}

/// A integrada ou, se não houver, a primeira encontrada.
fn choose_default(gpus: &[(String, wgpu::DeviceType)]) -> Option<String> {
    gpus.iter()
        .find(|g| g.1 == wgpu::DeviceType::IntegratedGpu)
        .or(gpus.first())
        .map(|g| g.0.clone())
}

/// Sem escolha salva, usa a placa padrão. "none" é a escolha de não usar nenhuma.
fn resolve(name: Option<String>) -> Option<String> {
    match name.as_deref() {
        None | Some("") | Some("null") => choose_default(&detect_gpus()),
        Some("none") => None,
        Some(_) => name,
    }
}

#[tauri::command]
pub async fn get_system_gpus() -> Vec<String> {
    detect_gpus().into_iter().map(|g| g.0).collect()
}

#[tauri::command]
pub async fn get_default_gpu() -> Option<String> {
    choose_default(&detect_gpus())
}

// ─── EXPORTAÇÃO ───────────────────────────────────────────────────────────────

/// Codificador H.264 da exportação. Todos os trechos precisam usar o mesmo, porque no
/// final são juntados sem recodificar. O frontend só guarda e devolve o valor.
#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Encoder {
    #[default]
    Cpu,
    Nvenc,
    /// Caminho da placa, ex.: /dev/dri/renderD128
    Vaapi(String),
    Qsv,
    Amf,
}

impl Encoder {
    /// Argumentos que vêm antes do `-i`.
    pub fn input_args(&self) -> Vec<String> {
        match self {
            Self::Vaapi(node) => vec!["-vaapi_device".into(), node.clone()],
            _ => vec![],
        }
    }

    /// Completa os filtros de vídeo com o que o codificador precisa.
    pub fn filters(&self, filters: &str) -> String {
        match self {
            Self::Vaapi(_) => format!("{filters},format=nv12,hwupload"),
            _ => filters.to_string(),
        }
    }

    /// Codec e qualidade. Os números foram escolhidos para ficar perto do crf 18 do x264.
    pub fn output_args(&self) -> Vec<String> {
        let args: &[&str] = match self {
            Self::Cpu => &[
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
            ],
            Self::Nvenc => &[
                "-c:v", "h264_nvenc", "-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", "24",
                "-b:v", "0", "-spatial-aq", "1", "-pix_fmt", "yuv420p",
            ],
            Self::Vaapi(_) => &["-c:v", "h264_vaapi", "-qp", "20"],
            Self::Qsv => &["-c:v", "h264_qsv", "-global_quality", "20", "-pix_fmt", "nv12"],
            Self::Amf => &[
                "-c:v", "h264_amf", "-rc", "cqp", "-qp_i", "20", "-qp_p", "20", "-pix_fmt",
                "yuv420p",
            ],
        };
        args.iter().map(|a| a.to_string()).collect()
    }
}

fn encoder_candidates(vendor: Vendor) -> Vec<Encoder> {
    if vendor == Vendor::Nvidia {
        return vec![Encoder::Nvenc];
    }
    #[cfg(target_os = "linux")]
    return linux::render_nodes(vendor.pci_id())
        .into_iter()
        .map(|node| Encoder::Vaapi(node.path))
        .collect();
    #[cfg(not(target_os = "linux"))]
    return vec![if vendor == Vendor::Amd { Encoder::Amf } else { Encoder::Qsv }];
}

/// Escolhe o codificador da placa selecionada, testando alguns quadros no tamanho do
/// projeto. Se a placa, o driver ou o ffmpeg não derem conta, fica com a CPU.
#[tauri::command]
pub async fn pick_export_encoder(
    gpu_name: Option<String>,
    width: u32,
    height: u32,
    export_id: String,
) -> Encoder {
    let Some(vendor) = resolve(gpu_name).as_deref().and_then(Vendor::from_name) else {
        return Encoder::Cpu;
    };
    for encoder in encoder_candidates(vendor) {
        let mut args = encoder.input_args();
        args.extend(["-f".into(), "lavfi".into(), "-i".into()]);
        args.push(format!("color=s={width}x{height}:r=30"));
        args.extend(["-frames:v".into(), "5".into(), "-vf".into(), encoder.filters("null")]);
        args.extend(encoder.output_args());
        args.extend(["-f".into(), "null".into(), "-".into()]);
        match process::export_ffmpeg(&export_id, args).await {
            Ok(output) if output.status.success() => return encoder,
            Ok(output) => eprintln!(
                "[gpu] {encoder:?} indisponível: {}",
                String::from_utf8_lossy(&output.stderr)
            ),
            Err(e) => eprintln!("[gpu] {encoder:?} indisponível: {e}"),
        }
    }
    Encoder::Cpu
}

// ─── INTERFACE ────────────────────────────────────────────────────────────────
//
// O WebKit só escolhe a placa ao iniciar, por variáveis de ambiente, então a troca vale
// a partir da próxima abertura. Uma placa com problema pode deixar a janela em branco e
// impedir o usuário de desfazer a escolha. Por isso a primeira abertura é um teste: se
// ele não confirmar que está vendo a tela, a seguinte volta sozinha ao padrão.

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UiGpuState {
    /// Escolhida agora: será testada na próxima abertura.
    Pending,
    /// Em uso, esperando o usuário confirmar.
    Testing,
    Confirmed,
    /// Não foi confirmada: fica no padrão até o usuário escolher de novo.
    Failed,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct UiGpu {
    name: String,
    state: UiGpuState,
}

/// Estado com que o app deve seguir ao abrir, e se a placa deve ser usada.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn state_on_startup(state: UiGpuState) -> (UiGpuState, bool) {
    match state {
        UiGpuState::Pending => (UiGpuState::Testing, true),
        UiGpuState::Confirmed => (UiGpuState::Confirmed, true),
        // Continuou em teste: a última abertura travou ou ficou em branco.
        UiGpuState::Testing | UiGpuState::Failed => (UiGpuState::Failed, false),
    }
}

/// `user_choice`: o usuário acabou de escolher, então uma placa que falhou ganha outra
/// chance. Na sincronização ao abrir o app, não.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn next_choice(current: Option<UiGpu>, name: Option<String>, user_choice: bool) -> Option<UiGpu> {
    let name = name.filter(|n| Vendor::from_name(n).is_some())?;
    match current {
        Some(gpu) if gpu.name == name && !(user_choice && gpu.state == UiGpuState::Failed) => {
            Some(gpu)
        }
        _ => Some(UiGpu { name, state: UiGpuState::Pending }),
    }
}

/// Guarda a placa da interface. Devolve o estado dela, ou `None` se fica no padrão.
#[tauri::command]
pub async fn set_ui_gpu(name: Option<String>, user_choice: bool) -> Result<Option<UiGpu>, String> {
    #[cfg(target_os = "linux")]
    {
        let name = resolve(name);
        // A placa que o sistema já usa não precisa de ajuste, nem de teste.
        let wanted = name.clone().filter(|n| !linux::is_system_default(n));
        let next = next_choice(linux::load(), wanted, user_choice);
        linux::save(next.as_ref())?;
        if next.is_none() && linux::env_applied() {
            // Ainda na placa anterior: volta ao padrão só na próxima abertura.
            let name = name.unwrap_or_default();
            return Ok(Some(UiGpu { name, state: UiGpuState::Pending }));
        }
        Ok(next)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (name, user_choice);
        Ok(None)
    }
}

/// Encerra de uma vez o processo do WebKit que desenha a interface. Chamar só ao fechar
/// o app: saindo sozinho, ele descarrega o driver da NVIDIA com threads de desenho ainda
/// ativas, cai (SIGSEGV no libnvidia-eglcore) e o sistema mostra um aviso de erro.
#[cfg(target_os = "linux")]
pub fn end_web_process(app: &tauri::AppHandle) {
    use tauri::Manager;
    use webkit2gtk::WebViewExt;
    for window in app.webview_windows().values() {
        let _ = window.with_webview(|webview| webview.inner().terminate_web_process());
    }
    kill_web_processes(&[]);
}

/// Processos de página do WebKit abertos por este app. Além do da interface, os sites do
/// navegador embutido criam outros (service workers), que o WebView não sabe encerrar.
#[cfg(target_os = "linux")]
pub fn web_processes() -> Vec<i32> {
    let me = std::process::id().to_string();
    let Ok(entries) = std::fs::read_dir("/proc") else { return Vec::new() };
    entries
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse::<i32>().ok())
        .filter(|pid| {
            // "pid (nome) estado pid_do_pai ..."
            let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { return false };
            let Some((head, tail)) = stat.rsplit_once(')') else { return false };
            head.ends_with("(WebKitWebProces") && tail.split_whitespace().nth(1) == Some(me.as_str())
        })
        .collect()
}

/// Encerra de uma vez os processos de página, menos os de `keep`.
#[cfg(target_os = "linux")]
pub fn kill_web_processes(keep: &[i32]) {
    for pid in web_processes() {
        if !keep.contains(&pid) {
            // Filho deste app: o número não é reaproveitado enquanto o app estiver aberto
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
    }
}

/// Resposta do usuário ao teste. Se não funcionou, reabre o app no padrão.
#[tauri::command]
pub fn confirm_ui_gpu(app: tauri::AppHandle, works: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(mut gpu) = linux::load() {
        gpu.state = if works { UiGpuState::Confirmed } else { UiGpuState::Failed };
        linux::save(Some(&gpu))?;
        if !works {
            linux::clear_env();
            end_web_process(&app);
            app.restart();
        }
    }
    let _ = (app, works);
    Ok(())
}

#[cfg(target_os = "linux")]
pub use linux::apply_ui_gpu;

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    pub struct RenderNode {
        pub path: String,
        /// Ex.: 0000:01:00.0
        pub pci_slot: String,
        /// Placa com que o computador inicia, a que o sistema usa por padrão.
        pub primary: bool,
    }

    pub fn render_nodes(vendor_id: u32) -> Vec<RenderNode> {
        let mut nodes = Vec::new();
        for entry in std::fs::read_dir("/sys/class/drm").into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("renderD") {
                continue;
            }
            let device = entry.path().join("device");
            let vendor = std::fs::read_to_string(device.join("vendor")).unwrap_or_default();
            if u32::from_str_radix(vendor.trim().trim_start_matches("0x"), 16) != Ok(vendor_id) {
                continue;
            }
            let pci_slot = std::fs::canonicalize(&device)
                .ok()
                .and_then(|p| Some(p.file_name()?.to_string_lossy().to_string()))
                .unwrap_or_default();
            let primary = std::fs::read_to_string(device.join("boot_vga"))
                .is_ok_and(|v| v.trim() == "1");
            nodes.push(RenderNode { path: format!("/dev/dri/{name}"), pci_slot, primary });
        }
        nodes.sort_by(|a, b| a.path.cmp(&b.path));
        nodes
    }

    pub fn is_system_default(name: &str) -> bool {
        Vendor::from_name(name)
            .and_then(|vendor| render_nodes(vendor.pci_id()).into_iter().next())
            .is_some_and(|node| node.primary)
    }

    fn state_file() -> Option<PathBuf> {
        Some(dirs::config_dir()?.join("com.wannacut").join("ui_gpu.json"))
    }

    pub fn load() -> Option<UiGpu> {
        serde_json::from_str(&std::fs::read_to_string(state_file()?).ok()?).ok()
    }

    pub fn save(gpu: Option<&UiGpu>) -> Result<(), String> {
        let path = state_file().ok_or("Pasta de configuração não encontrada")?;
        match gpu {
            Some(gpu) => {
                std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
                let json = serde_json::to_string(gpu).map_err(|e| e.to_string())?;
                std::fs::write(path, json).map_err(|e| e.to_string())
            }
            None if path.exists() => std::fs::remove_file(path).map_err(|e| e.to_string()),
            None => Ok(()),
        }
    }

    /// Variáveis definidas por nós, para tirar ao reabrir: o processo novo as herdaria.
    static APPLIED: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

    pub fn env_applied() -> bool {
        !APPLIED.lock().unwrap().is_empty()
    }

    pub fn clear_env() {
        for name in APPLIED.lock().unwrap().drain(..) {
            std::env::remove_var(name);
        }
    }

    /// Driver EGL (glvnd) do fabricante, ex.: 10_nvidia.json.
    fn egl_driver(vendor: &str) -> Option<String> {
        ["/etc/glvnd/egl_vendor.d", "/usr/share/glvnd/egl_vendor.d"]
            .iter()
            .flat_map(|dir| std::fs::read_dir(dir).into_iter().flatten().flatten())
            .map(|entry| entry.path())
            .find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().contains(vendor)))
            .map(|p| p.to_string_lossy().to_string())
    }

    fn env_for(vendor: Vendor) -> Vec<(&'static str, String)> {
        let mut env = Vec::new();
        if vendor == Vendor::Nvidia && Path::new("/proc/driver/nvidia/version").exists() {
            // Driver oficial. Sem o arquivo do EGL a janela não abriria: fica no padrão.
            if let Some(driver) = egl_driver("nvidia") {
                env.push(("__NV_PRIME_RENDER_OFFLOAD", "1".into()));
                env.push(("__GLX_VENDOR_LIBRARY_NAME", "nvidia".into()));
                env.push(("__EGL_VENDOR_LIBRARY_FILENAMES", driver));
            }
        } else if let Some(node) = render_nodes(vendor.pci_id()).first() {
            // Mesa: AMD, Intel e NVIDIA com o driver livre.
            env.push(("DRI_PRIME", format!("pci-{}", node.pci_slot.replace([':', '.'], "_"))));
            if let Some(driver) = egl_driver("mesa") {
                env.push(("__GLX_VENDOR_LIBRARY_NAME", "mesa".into()));
                env.push(("__EGL_VENDOR_LIBRARY_FILENAMES", driver));
            }
        }
        env
    }

    /// Chamar no começo do `main`, antes de a janela e as threads existirem.
    pub fn apply_ui_gpu() {
        let Some(mut gpu) = load() else { return };
        let (state, enabled) = state_on_startup(gpu.state);
        if state != gpu.state {
            gpu.state = state;
            // Sem conseguir gravar, um travamento se repetiria para sempre.
            if save(Some(&gpu)).is_err() {
                return;
            }
        }
        let Some(vendor) = Vendor::from_name(&gpu.name).filter(|_| enabled) else { return };
        for (name, value) in env_for(vendor) {
            // O que o usuário já definiu no sistema tem prioridade.
            if std::env::var_os(name).is_none() {
                std::env::set_var(name, value);
                APPLIED.lock().unwrap().push(name);
            }
        }
        println!("[gpu] interface em {} ({:?})", gpu.name, gpu.state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unconfirmed_gpu_is_dropped_on_the_next_start() {
        assert_eq!(state_on_startup(UiGpuState::Pending), (UiGpuState::Testing, true));
        assert_eq!(state_on_startup(UiGpuState::Testing), (UiGpuState::Failed, false));
        assert_eq!(state_on_startup(UiGpuState::Failed), (UiGpuState::Failed, false));
        assert_eq!(state_on_startup(UiGpuState::Confirmed), (UiGpuState::Confirmed, true));
    }

    #[test]
    fn default_gpu() {
        use wgpu::DeviceType::{DiscreteGpu, IntegratedGpu};
        let gpus = [("RTX".to_string(), DiscreteGpu), ("Intel".to_string(), IntegratedGpu)];
        assert_eq!(choose_default(&gpus).as_deref(), Some("Intel"));
        assert_eq!(choose_default(&gpus[..1]).as_deref(), Some("RTX"));
        assert_eq!(choose_default(&[]), None);
        assert_eq!(resolve(Some("none".into())), None);
        assert_eq!(resolve(Some("RTX".into())).as_deref(), Some("RTX"));
        println!("nesta máquina: {:?} padrão {:?}", detect_gpus(), resolve(None));
        #[cfg(target_os = "linux")]
        for (name, _) in detect_gpus() {
            println!("{name}: padrão do sistema = {}", linux::is_system_default(&name));
        }
    }

    #[test]
    fn choosing_a_gpu() {
        let rtx = "NVIDIA GeForce RTX 3050 Laptop GPU".to_string();
        let gpu = |state| Some(UiGpu { name: rtx.clone(), state });
        assert_eq!(next_choice(None, Some(rtx.clone()), true), gpu(UiGpuState::Pending));
        for state in [UiGpuState::Confirmed, UiGpuState::Testing] {
            assert_eq!(next_choice(gpu(state), Some(rtx.clone()), true), gpu(state));
        }
        let failed = gpu(UiGpuState::Failed);
        assert_eq!(next_choice(failed.clone(), Some(rtx.clone()), false), failed);
        assert_eq!(next_choice(failed, Some(rtx.clone()), true), gpu(UiGpuState::Pending));
        for none in [None, Some("none".to_string()), Some("null".to_string())] {
            assert_eq!(next_choice(gpu(UiGpuState::Confirmed), none, true), None);
        }
    }

    #[test]
    fn falls_back_to_the_cpu() {
        let pick = |gpu: Option<&str>, size: u32| {
            let id = "teste-gpu".to_string();
            tauri::async_runtime::block_on(pick_export_encoder(gpu.map(Into::into), size, size, id))
        };
        assert_eq!(pick(Some("none"), 640), Encoder::Cpu);
        assert_eq!(pick(Some("Placa Desconhecida"), 640), Encoder::Cpu);
        // Nenhuma placa codifica H.264 neste tamanho.
        assert_eq!(pick(Some("NVIDIA GeForce"), 16000), Encoder::Cpu);
    }

    /// Com a placa desta máquina (ou a CPU, se não houver): os trechos juntados sem
    /// recodificar precisam continuar com todos os quadros e sem erro de leitura.
    #[test]
    fn segments_can_be_joined() {
        let dir = std::env::temp_dir().join(format!("wannacut-gpu-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |args: Vec<String>| {
            let output = tauri::async_runtime::block_on(process::export_ffmpeg("teste-juntar", args)).unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8_lossy(&output.stderr).to_string()
        };
        for gpu in ["NVIDIA", "AMD", "Intel"] {
            let encoder = tauri::async_runtime::block_on(pick_export_encoder(
                Some(gpu.into()), 640, 360, "teste-juntar".into(),
            ));
            println!("{gpu}: {encoder:?}");
            let mut list = String::new();
            for (i, frames) in ["40", "7", "23"].iter().enumerate() {
                let mut args = vec!["-y".to_string()];
                args.extend(encoder.input_args());
                args.extend(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30", "-frames:v", frames, "-vf"].map(String::from));
                args.push(encoder.filters("scale=640:360"));
                args.extend(encoder.output_args());
                let file = dir.join(format!("{i}.mp4")).to_string_lossy().to_string();
                list.push_str(&format!("file '{file}'\n"));
                args.push(file);
                run(args);
            }
            let list_file = dir.join("lista.txt").to_string_lossy().to_string();
            std::fs::write(&list_file, list).unwrap();
            let joined = dir.join("junto.mp4").to_string_lossy().to_string();
            run(["-y", "-f", "concat", "-safe", "0", "-i", &list_file, "-c", "copy", &joined].map(String::from).to_vec());
            let log = run(["-xerror", "-stats", "-i", &joined, "-f", "null", "-"].map(String::from).to_vec());
            assert!(log.contains("frame=   70"), "{log}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
