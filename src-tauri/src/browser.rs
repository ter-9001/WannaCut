// Navegador embutido: divide a janela com o editor para buscar imagens e vídeos.
//
// É um WebKit próprio, desenhado por cima da área que o frontend reserva para ele. Ele
// não é uma janela do Tauri: as páginas não têm acesso aos comandos do app, e a única
// mensagem que chega delas é a escolha feita no menu do browser_inject.js.
//
// Só no Linux por enquanto. No Windows e no macOS o frontend não mostra a opção.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct Labels {
    add: String,
    #[serde(rename = "addAt")]
    add_at: String,
    open: String,
}

/// Área do navegador na janela, em pixels de CSS.
#[derive(serde::Deserialize, Clone, Copy)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    visible: bool,
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{Bounds, Labels};
    use std::cell::{Cell, RefCell};
    use tauri::{Emitter, Manager};
    use webkit2gtk::gio::prelude::*;
    use webkit2gtk::{
        CookieManagerExt, NavigationPolicyDecisionExt, PolicyDecisionExt, SettingsExt,
        URIRequestExt, UserContentManagerExt, WebContextExt, WebViewExt,
    };
    use webkit2gtk::{
        CacheModel, CookiePersistentStorage, HardwareAccelerationPolicy, NavigationPolicyDecision, PolicyDecisionType, UserContentInjectedFrames,
        UserContentManager, UserScript, UserScriptInjectionTime, WebContext, WebView,
        WebsiteDataManager,
    };
    use gtk::prelude::*;

    const WORLD: &str = "wannacut";
    /// Maior mensagem aceita de uma página (imagens embutidas em data: vêm inteiras).
    const MAX_MESSAGE: usize = 60 * 1024 * 1024;

    thread_local! {
        // Só existe na thread do GTK
        static VIEW: RefCell<Option<WebView>> = const { RefCell::new(None) };
        /// Processos de página que já existiam: os da interface do app
        static OWN: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
        static AREA: Cell<(i32, i32, i32, i32)> = const { Cell::new((0, 0, 1, 1)) };
    }

    fn view() -> Option<WebView> {
        VIEW.with(|v| v.borrow().clone())
    }

    /// Endereços que o navegador pode abrir. file:// e afins ficam de fora.
    fn allowed(uri: &str) -> bool {
        let uri = uri.to_ascii_lowercase();
        ["https://", "http://", "about:", "blob:", "data:"].iter().any(|s| uri.starts_with(s))
    }

    #[derive(serde::Serialize, Clone)]
    #[serde(rename_all = "camelCase")]
    struct State {
        url: String,
        loading: bool,
        can_back: bool,
        can_forward: bool,
    }

    fn emit_state(app: &tauri::AppHandle, view: &WebView) {
        let _ = app.emit(
            "browser-state",
            State {
                url: view.uri().map(|u| u.to_string()).unwrap_or_default(),
                loading: view.is_loading(),
                can_back: view.can_go_back(),
                can_forward: view.can_go_forward(),
            },
        );
    }

    /// Camada sobre a interface do app, criada na primeira vez que o navegador abre.
    ///
    /// Ela toma o lugar da caixa que o tao põe na janela, em vez de entrar dentro dela: a
    /// cada clique o Tauri espera que o avô do WebView seja a janela, e encerra o app se não for.
    fn overlay_of(main: &WebView) -> Option<gtk::Overlay> {
        let parent = main.parent()?;
        if let Ok(overlay) = parent.clone().downcast::<gtk::Overlay>() {
            return Some(overlay);
        }
        let container = parent.downcast::<gtk::Box>().ok()?;
        let window = container.parent()?.downcast::<gtk::Window>().ok()?;
        let overlay = gtk::Overlay::new();
        // Tamanho exato: sem isto o GTK usa o tamanho natural da página, que em sites
        // como o YouTube é maior que a área e cobriria a timeline.
        overlay.connect_get_child_position(|_, _| {
            let (x, y, width, height) = AREA.with(Cell::get);
            Some(gtk::gdk::Rectangle::new(x, y, width, height))
        });
        container.remove(main);
        window.remove(&container);
        overlay.add(main);
        window.add(&overlay);
        overlay.show();
        main.grab_focus();
        Some(overlay)
    }

    fn build(app: &tauri::AppHandle, labels: &Labels) -> Result<WebView, String> {
        // Perfil próprio, separado do app: logins e consentimentos dos sites continuam
        // valendo na próxima abertura.
        let data = app.path().app_data_dir().map_err(|e| e.to_string())?.join("browser");
        let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("browser");
        std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
        let manager = WebsiteDataManager::builder()
            .base_data_directory(data.to_string_lossy().to_string())
            .base_cache_directory(cache.to_string_lossy().to_string())
            .build();
        // Um processo só, sem guardar as páginas anteriores na memória: cada site guardado
        // ocupava centenas de MB, e pode cair ao ser descartado (ver gpu::end_web_process).
        let context = WebContext::builder()
            .website_data_manager(&manager)
            .process_swap_on_cross_site_navigation_enabled(false)
            .build();
        context.set_cache_model(CacheModel::DocumentViewer);
        if let Some(cookies) = context.cookie_manager() {
            cookies.set_persistent_storage(
                &data.join("cookies.sqlite").to_string_lossy(),
                CookiePersistentStorage::Sqlite,
            );
        }

        let content = UserContentManager::new();
        let labels = serde_json::to_string(labels).map_err(|e| e.to_string())?;
        content.add_script(&UserScript::for_world(
            &include_str!("browser_inject.js").replace("__LABELS__", &labels),
            UserContentInjectedFrames::AllFrames,
            UserScriptInjectionTime::Start,
            WORLD,
            &[],
            &[],
        ));
        content.register_script_message_handler_in_world("wannacut", WORLD);
        let handle = app.clone();
        content.connect_script_message_received(Some("wannacut"), move |_, result| {
            use javascriptcore::ValueExt;
            let Some(value) = result.js_value() else { return };
            let text = value.to_str();
            if text.len() > MAX_MESSAGE {
                return;
            }
            if let Ok(item) = serde_json::from_str::<serde_json::Value>(&text) {
                let _ = handle.emit("browser-add", item);
            }
        });

        let view: WebView = gtk::glib::Object::builder()
            .property("web-context", &context)
            .property("user-content-manager", &content)
            .build();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_developer_extras(false);
            settings.set_enable_page_cache(false);
            // Sem a placa de vídeo: alguns sites trocam de processo ao navegar, e o antigo,
            // saindo sozinho, cai no driver da NVIDIA (ver gpu::end_web_process).
            settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
            settings.set_enable_smooth_scrolling(true);
        }

        view.connect_decide_policy(|view, decision, kind| {
            let Some(navigation) = decision.downcast_ref::<NavigationPolicyDecision>() else {
                return false;
            };
            let uri = navigation
                .navigation_action()
                .and_then(|a| a.request())
                .and_then(|r| r.uri())
                .unwrap_or_default();
            if !allowed(&uri) {
                decision.ignore();
                return true;
            }
            if kind == PolicyDecisionType::NewWindowAction {
                // Links de "nova janela" abrem aqui mesmo
                view.load_uri(&uri);
                decision.ignore();
                return true;
            }
            false
        });
        // Pop-ups criados por script: sem janelas soltas
        view.connect_create(|_, _| None);
        // Tela cheia (ex.: vídeos) ocupa o painel, e não a janela do editor
        view.connect_enter_fullscreen(|_| true);
        view.connect_leave_fullscreen(|_| true);
        // O menu padrão do WebKit tem opções que aqui não funcionam (baixar, nova janela)
        view.connect_context_menu(|_, _, _, hit| {
            use webkit2gtk::HitTestResultExt;
            !hit.context_is_editable() && !hit.context_is_selection()
        });

        let handle = app.clone();
        view.connect_load_changed(move |view, _| emit_state(&handle, view));
        let handle = app.clone();
        // Também avisa quando o site troca de página sem recarregar (YouTube)
        view.connect_uri_notify(move |view| emit_state(&handle, view));
        let handle = app.clone();
        view.connect_is_loading_notify(move |view| emit_state(&handle, view));
        Ok(view)
    }

    fn place(view: &WebView, b: Bounds) {
        AREA.with(|area| area.set((b.x.max(0), b.y.max(0), b.width.max(1), b.height.max(1))));
        view.set_visible(b.visible && b.width > 1 && b.height > 1);
        view.queue_resize();
    }

    pub fn open(app: &tauri::AppHandle, main: &WebView, url: &str, bounds: Bounds, labels: &Labels) -> Result<(), String> {
        if !allowed(url) {
            return Err("invalid address".into());
        }
        close(None);
        let overlay = overlay_of(main).ok_or("no container")?;
        OWN.with(|own| *own.borrow_mut() = crate::gpu::web_processes());
        let view = build(app, labels)?;
        overlay.add_overlay(&view);
        place(&view, bounds);
        view.load_uri(url);
        VIEW.with(|v| *v.borrow_mut() = Some(view));
        Ok(())
    }

    pub fn set_bounds(bounds: Bounds, main: &WebView) {
        if let Some(view) = view() {
            let had_focus = view.has_focus();
            place(&view, bounds);
            if had_focus && !bounds.visible {
                main.grab_focus();
            }
        }
    }

    pub fn navigate(url: &str) -> Result<(), String> {
        if !allowed(url) {
            return Err("invalid address".into());
        }
        if let Some(view) = view() {
            view.load_uri(url);
            view.grab_focus();
        }
        Ok(())
    }

    pub fn action(name: &str) {
        let Some(view) = view() else { return };
        match name {
            "back" => view.go_back(),
            "forward" => view.go_forward(),
            "reload" => view.reload(),
            "stop" => view.stop_loading(),
            _ => {}
        }
    }

    pub fn close(main: Option<&WebView>) {
        if let Some(view) = VIEW.with(|v| v.borrow_mut().take()) {
            // De uma vez, pelo mesmo motivo de gpu::end_web_process
            view.terminate_web_process();
            unsafe { view.destroy() };
            OWN.with(|own| crate::gpu::kill_web_processes(&own.borrow()));
        }
        if let Some(main) = main {
            main.grab_focus();
        }
    }
}

/// Encerra o navegador, se estiver aberto. Chamar na thread principal.
#[cfg(target_os = "linux")]
pub fn end() {
    linux::close(None);
}

/// Executa na thread do GTK, com o WebKit da interface, e espera a resposta.
#[cfg(target_os = "linux")]
async fn on_main<T: Send + 'static>(
    app: &tauri::AppHandle,
    task: impl FnOnce(&webkit2gtk::WebView) -> T + Send + 'static,
) -> Result<T, String> {
    use tauri::Manager;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let window = app.get_webview_window("main").ok_or("no window")?;
    window
        .with_webview(move |webview| {
            let _ = tx.send(task(&webview.inner()));
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_open(app: tauri::AppHandle, url: String, bounds: Bounds, labels: Labels) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let handle = app.clone();
        return on_main(&app, move |main| linux::open(&handle, main, &url, bounds, &labels)).await?;
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, url, bounds, labels);
        Err("not available on this system".into())
    }
}

#[tauri::command]
pub async fn browser_bounds(app: tauri::AppHandle, bounds: Bounds) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    on_main(&app, move |main| linux::set_bounds(bounds, main)).await?;
    let _ = (app, bounds);
    Ok(())
}

#[tauri::command]
pub async fn browser_navigate(app: tauri::AppHandle, url: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    return on_main(&app, move |_| linux::navigate(&url)).await?;
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, url);
        Ok(())
    }
}

/// "back" | "forward" | "reload" | "stop" | "close"
#[tauri::command]
pub async fn browser_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    on_main(&app, move |main| match action.as_str() {
        "close" => linux::close(Some(main)),
        name => linux::action(name),
    })
    .await?;
    #[cfg(not(target_os = "linux"))]
    let _ = action;
    let _ = app;
    Ok(())
}

// ─── IMAGENS ─────────────────────────────────────────────────────────────────

const MAX_IMAGE: usize = 40 * 1024 * 1024;

fn decode_data_url(url: &str) -> Result<Vec<u8>, String> {
    let (header, body) = url.split_once(',').ok_or("invalid data URL")?;
    if header.ends_with(";base64") {
        BASE64.decode(percent_encoding::percent_decode_str(body).collect::<Vec<u8>>()).map_err(|e| e.to_string())
    } else {
        Ok(percent_encoding::percent_decode_str(body).collect())
    }
}

async fn fetch_image(client: &reqwest::Client, url: &str, page: &str) -> Result<Vec<u8>, String> {
    if url.starts_with("data:image/") {
        return decode_data_url(url);
    }
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("unsupported address".into());
    }
    let mut request = client.get(url).header("Accept", "image/webp,image/png,image/jpeg,image/*;q=0.8");
    // Muitos sites só entregam a imagem para quem vem da própria página
    if page.starts_with("http") {
        request = request.header("Referer", page);
    }
    let mut response = request.send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_IMAGE {
            return Err("image too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn safe_name(title: &str) -> String {
    let name: String = title
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' })
        .collect();
    let name = name.split('_').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("_");
    let name: String = name.chars().take(50).collect();
    if name.is_empty() { "image".into() } else { name }
}

/// Grava a imagem em `videos/`. O editor só abre JPG, PNG e WebP; o resto vira PNG.
/// A mesma imagem gera sempre o mesmo nome, sem cópias repetidas.
fn store_image(bytes: &[u8], title: &str, videos: &Path) -> Result<String, String> {
    let hash: String = Sha256::digest(bytes).iter().take(4).map(|b| format!("{b:02x}")).collect();
    let base = format!("{}_{}", safe_name(title), hash);
    std::fs::create_dir_all(videos).map_err(|e| e.to_string())?;
    let extension = match image::guess_format(bytes) {
        Ok(image::ImageFormat::Jpeg) => Some("jpg"),
        Ok(image::ImageFormat::Png) => Some("png"),
        Ok(image::ImageFormat::WebP) => Some("webp"),
        _ => None,
    };
    if let Some(extension) = extension {
        let name = format!("{base}.{extension}");
        std::fs::write(videos.join(&name), bytes).map_err(|e| e.to_string())?;
        return Ok(name);
    }

    let name = format!("{base}.png");
    let source = std::env::temp_dir().join(format!("wannacut-{}-{hash}.img", std::process::id()));
    std::fs::write(&source, bytes).map_err(|e| e.to_string())?;
    let output = crate::process::command("ffmpeg")
        .args(["-v", "error", "-y", "-protocol_whitelist", "file,pipe", "-i"])
        .arg(&source)
        .args(["-frames:v", "1"])
        .arg(videos.join(&name))
        .output();
    let _ = std::fs::remove_file(&source);
    match output {
        Ok(o) if o.status.success() && videos.join(&name).is_file() => Ok(name),
        _ => {
            let _ = std::fs::remove_file(videos.join(&name));
            Err("not a supported image".into())
        }
    }
}

/// Baixa a imagem escolhida no navegador para o projeto e devolve o nome do arquivo.
/// `fallback` é a versão que estava na tela, para quando a original não abre.
#[tauri::command]
pub async fn browser_save_image(
    project_path: String,
    url: String,
    fallback: Option<String>,
    page: String,
    title: String,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
        .build()
        .map_err(|e| e.to_string())?;
    let videos = Path::new(&project_path).join("videos");
    let mut error = String::from("no image");
    for candidate in [Some(url), fallback].into_iter().flatten() {
        match fetch_image(&client, &candidate, &page).await.and_then(|bytes| store_image(&bytes, &title, &videos)) {
            Ok(name) => return Ok(name),
            Err(e) => error = e,
        }
    }
    Err(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(safe_name("  Praia / pôr do sol!  "), "Praia_pôr_do_sol");
        assert_eq!(safe_name("../../etc/passwd"), "etc_passwd");
        assert_eq!(safe_name("???"), "image");
        assert_eq!(safe_name(&"a".repeat(200)).len(), 50);
    }

    #[test]
    fn data_urls() {
        assert_eq!(decode_data_url("data:image/png;base64,aGk%3D").unwrap(), b"hi");
        assert_eq!(decode_data_url("data:image/svg+xml,%3Csvg/%3E").unwrap(), b"<svg/>");
        assert!(decode_data_url("data:image/png").is_err());
    }

    #[test]
    fn stores_and_converts() {
        let dir = std::env::temp_dir().join(format!("wannacut-browser-test-{}", std::process::id()));
        let picture = image::DynamicImage::new_rgb8(20, 10);
        let encode = |format| {
            let mut out = std::io::Cursor::new(Vec::new());
            picture.write_to(&mut out, format).unwrap();
            out.into_inner()
        };
        let png = store_image(&encode(image::ImageFormat::Png), "a", &dir).unwrap();
        assert!(png.ends_with(".png"));
        assert!(store_image(&encode(image::ImageFormat::Jpeg), "a", &dir).unwrap().ends_with(".jpg"));
        let gif = store_image(&encode(image::ImageFormat::Gif), "gif", &dir).unwrap();
        assert!(gif.ends_with(".png") && image::open(dir.join(gif)).is_ok());
        assert!(store_image(b"<html>nada</html>", "x", &dir).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 3);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
