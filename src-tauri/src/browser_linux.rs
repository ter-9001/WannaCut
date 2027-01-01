// Navegador embutido no Linux, sobre o WebKitGTK. O que é comum fica no browser.rs.

use super::{allowed, Bounds, Labels, State, BASE64};
use base64::Engine as _;
use gtk::prelude::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use tauri::{Emitter, Manager};
use webkit2gtk::{
    BackForwardListExt, BackForwardListItemExt, CookieManagerExt, DownloadExt, NavigationPolicyDecisionExt,
    PolicyDecisionExt, SettingsExt, URIRequestExt, UserContentManagerExt, WebContextExt, WebViewExt,
    WebsiteDataManagerExt,
};
use webkit2gtk::{
    CacheModel, CookiePersistentStorage, HardwareAccelerationPolicy, NavigationPolicyDecision, NavigationType,
    PolicyDecisionType, UserContentInjectedFrames, UserContentManager, UserScript, UserScriptInjectionTime,
    WebContext, WebView, WebViewSessionState, WebsiteDataManager,
};

/// O que as funções daqui recebem de `on_main`: o WebKit da interface do app.
pub type Main = WebView;

/// Para os sites que só entregam a imagem a um navegador conhecido.
pub const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

const WORLD: &str = "wannacut";
/// Maior mensagem aceita de uma página (imagens embutidas em data: vêm inteiras).
const MAX_MESSAGE: usize = 60 * 1024 * 1024;

/// Página carregada. `quiet` cala os avisos dela enquanto é encerrada.
struct Live {
    view: WebView,
    quiet: Rc<Cell<bool>>,
}

/// Dormindo (`live` vazio), a aba guarda só o endereço e o histórico.
struct Tab {
    id: u32,
    url: String,
    live: Option<Live>,
    saved: Option<WebViewSessionState>,
}

struct Browser {
    app: tauri::AppHandle,
    main: WebView,
    overlay: gtk::Overlay,
    /// Perfil comum às abas: é ele que mantém os logins de uma para a outra
    manager: WebsiteDataManager,
    content: UserContentManager,
    data: std::path::PathBuf,
    /// Da usada há mais tempo para a mais recente
    tabs: Vec<Tab>,
    active: u32,
    bounds: Bounds,
    /// Processos de página que já existiam: os da interface do app
    own: Vec<i32>,
}

/// Quantas abas ficam carregadas ao mesmo tempo; as outras dormem (memória em kB).
pub fn live_limit(total: u64, available: u64) -> usize {
    // Um computador de "8 GB" mostra um pouco menos que isso
    if total >= 7_300_000 && available >= 1_500_000 { 2 } else { 1 }
}

thread_local! {
    // Só existem na thread do GTK
    static BROWSER: RefCell<Option<Browser>> = const { RefCell::new(None) };
    static AREA: Cell<(i32, i32, i32, i32)> = const { Cell::new((0, 0, 1, 1)) };
}

/// (total, disponível) em kB
fn memory() -> (u64, u64) {
    let info = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let read = |name: &str| {
        info.lines()
            .find_map(|l| l.strip_prefix(name)?.split_whitespace().next()?.parse().ok())
            .unwrap_or(0)
    };
    (read("MemTotal:"), read("MemAvailable:"))
}

fn emit_state(app: &tauri::AppHandle, tab: u32, view: &WebView) {
    let _ = app.emit(
        "browser-state",
        State {
            tab,
            url: view.uri().map(|u| u.to_string()).unwrap_or_default(),
            title: view.title().map(|t| t.chars().take(200).collect()).unwrap_or_default(),
            loading: view.is_loading(),
            can_back: view.can_go_back(),
            can_forward: view.can_go_forward(),
        },
    );
}

/// Ícone do site, como imagem embutida.
fn icon(view: &WebView) -> Option<String> {
    let surface = gtk::cairo::ImageSurface::try_from(view.favicon()?).ok()?;
    let pixbuf = gtk::gdk::pixbuf_get_from_surface(&surface, 0, 0, surface.width(), surface.height())?;
    let png = pixbuf
        .scale_simple(32, 32, gtk::gdk_pixbuf::InterpType::Bilinear)?
        .save_to_bufferv("png", &[])
        .ok()?;
    Some(format!("data:image/png;base64,{}", BASE64.encode(png)))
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

impl Browser {
    fn new(app: &tauri::AppHandle, main: &WebView, bounds: Bounds, labels: &Labels) -> Result<Self, String> {
        // Perfil próprio, separado do app: logins e consentimentos dos sites continuam
        // valendo na próxima abertura.
        let data = app.path().app_data_dir().map_err(|e| e.to_string())?.join("browser");
        let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("browser");
        std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
        let manager = WebsiteDataManager::builder()
            .base_data_directory(data.to_string_lossy().to_string())
            .base_cache_directory(cache.to_string_lossy().to_string())
            .build();
        if let Some(cookies) = manager.cookie_manager() {
            cookies.set_persistent_storage(
                &data.join("cookies.sqlite").to_string_lossy(),
                CookiePersistentStorage::Sqlite,
            );
        }

        let content = UserContentManager::new();
        let labels = serde_json::to_string(labels).map_err(|e| e.to_string())?;
        content.add_script(&UserScript::for_world(
            &super::inject_script(&labels, "(text) => window.webkit.messageHandlers.wannacut.postMessage(text)"),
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

        Ok(Browser {
            app: app.clone(),
            main: main.clone(),
            overlay: overlay_of(main).ok_or("no container")?,
            manager,
            content,
            data,
            tabs: Vec::new(),
            active: 0,
            bounds,
            own: crate::gpu::web_processes(),
        })
    }

    fn build(&self, tab: u32) -> Live {
        // Um processo por aba, sem guardar as páginas anteriores na memória: cada site
        // guardado ocupava centenas de MB, e pode cair ao ser descartado (ver
        // gpu::end_web_process). O contexto é novo a cada vez para nunca reaproveitar
        // um processo que acabou de ser encerrado.
        let context = WebContext::builder()
            .website_data_manager(&self.manager)
            .process_swap_on_cross_site_navigation_enabled(false)
            .build();
        context.set_cache_model(CacheModel::DocumentViewer);
        // Um banco de ícones por aba: dois contextos não dividem o mesmo arquivo
        let icons = self.data.join(format!("icons-{}", tab % 5));
        context.set_favicon_database_directory(Some(&icons.to_string_lossy()));

        let view: WebView = gtk::glib::Object::builder()
            .property("web-context", &context)
            .property("user-content-manager", &self.content)
            .build();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_developer_extras(false);
            settings.set_enable_page_cache(false);
            // Sem a placa de vídeo: alguns sites trocam de processo ao navegar, e o antigo,
            // saindo sozinho, cai no driver da NVIDIA (ver gpu::end_web_process).
            settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
            settings.set_enable_smooth_scrolling(true);
        }

        let handle = self.app.clone();
        view.connect_decide_policy(move |_, decision, kind| {
            let Some(navigation) = decision.downcast_ref::<NavigationPolicyDecision>() else {
                return false;
            };
            let Some(action) = navigation.navigation_action() else { return false };
            let uri = action.request().and_then(|r| r.uri()).unwrap_or_default();
            if !allowed(&uri) {
                decision.ignore();
                return true;
            }
            // Botão do meio ou Ctrl: abre sem sair da página atual
            let background = action.navigation_type() == NavigationType::LinkClicked
                && (action.mouse_button() == 2 || action.modifiers() & gtk::gdk::ModifierType::CONTROL_MASK.bits() != 0);
            if kind == PolicyDecisionType::NewWindowAction || background {
                decision.ignore();
                if uri.starts_with("http") {
                    let _ = handle.emit("browser-tab", serde_json::json!({ "url": uri.as_str(), "background": background }));
                }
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
        // Com o foco na página, a interface do app não recebe o teclado
        let handle = self.app.clone();
        let main = self.main.clone();
        view.connect_key_press_event(move |_, event| {
            use gtk::gdk::{keys::constants as key, ModifierType};
            let state = event.state();
            if !state.contains(ModifierType::CONTROL_MASK) || state.contains(ModifierType::MOD1_MASK) {
                return gtk::glib::Propagation::Proceed;
            }
            let name = match event.keyval() {
                key::d | key::D => "star",
                key::t | key::T => "new",
                key::w | key::W => "close",
                key::l | key::L => "address",
                key::r | key::R => "reload",
                key::ISO_Left_Tab => "previous",
                key::Tab => "next",
                _ => return gtk::glib::Propagation::Proceed,
            };
            if name == "address" {
                main.grab_focus();
            }
            let _ = handle.emit("browser-key", name);
            gtk::glib::Propagation::Stop
        });

        let quiet = Rc::new(Cell::new(false));
        let notify = {
            let (app, quiet) = (self.app.clone(), quiet.clone());
            Rc::new(move |view: &WebView| {
                if !quiet.get() {
                    emit_state(&app, tab, view);
                }
            })
        };
        let n = notify.clone();
        view.connect_load_changed(move |view, _| n(view));
        let n = notify.clone();
        // Também avisa quando o site troca de página sem recarregar (YouTube)
        view.connect_uri_notify(move |view| n(view));
        let n = notify.clone();
        view.connect_title_notify(move |view| n(view));
        view.connect_is_loading_notify(move |view| notify(view));
        let (handle, silent) = (self.app.clone(), quiet.clone());
        view.connect_favicon_notify(move |view| {
            if silent.get() {
                return;
            }
            if let Some(icon) = icon(view) {
                let _ = handle.emit("browser-icon", serde_json::json!({ "tab": tab, "url": view.uri().as_deref(), "icon": icon }));
            }
        });
        Live { view, quiet }
    }

    /// Encerra as páginas indicadas; as abas continuam existindo, dormindo.
    fn sleep(&mut self, which: impl Fn(&Tab) -> bool) {
        let mut ended = false;
        for tab in self.tabs.iter_mut().filter(|t| which(t)) {
            let Some(Live { view, quiet }) = tab.live.take() else { continue };
            quiet.set(true);
            tab.url = view.uri().map(|u| u.to_string()).filter(|u| !u.is_empty()).unwrap_or(std::mem::take(&mut tab.url));
            tab.saved = view.session_state();
            // De uma vez, pelo mesmo motivo de gpu::end_web_process
            view.terminate_web_process();
            unsafe { view.destroy() };
            ended = true;
        }
        // Os sites deixam outros processos (service workers), que o WebView não encerra
        if ended && self.tabs.iter().all(|t| t.live.is_none()) {
            crate::gpu::kill_web_processes(&self.own);
        }
    }

    /// Põe para dormir as páginas usadas há mais tempo, além de `limit`.
    fn trim(&mut self, limit: usize) {
        let live: Vec<u32> = self.tabs.iter().filter(|t| t.live.is_some()).map(|t| t.id).collect();
        let extra = &live[..live.len().saturating_sub(limit)];
        let active = self.active;
        self.sleep(|t| extra.contains(&t.id) && t.id != active);
    }

    fn place(&self) {
        let b = self.bounds;
        AREA.with(|area| area.set((b.x.max(0), b.y.max(0), b.width.max(1), b.height.max(1))));
        for tab in &self.tabs {
            if let Some(live) = &tab.live {
                live.view.set_visible(tab.id == self.active && b.visible && b.width > 1 && b.height > 1);
                live.view.queue_resize();
            }
        }
    }

    fn active(&self) -> Option<&WebView> {
        self.tabs.iter().find(|t| t.id == self.active)?.live.as_ref().map(|l| &l.view)
    }

    /// Mostra a aba, acordando-a se preciso. Com `load`, abre `url` nela.
    /// Sem endereço é a página inicial, que é desenhada pelo frontend.
    fn show(&mut self, id: u32, url: &str, load: bool) {
        let mut tab = match self.tabs.iter().position(|t| t.id == id) {
            Some(i) => self.tabs.remove(i),
            None => Tab { id, url: url.to_string(), live: None, saved: None },
        };
        if load {
            tab.url = url.to_string();
        }
        let wake = tab.live.is_none() && !tab.url.is_empty();
        let load = load && !url.is_empty();
        self.tabs.push(tab);
        self.active = id;
        if wake {
            // Libera a memória antes de carregar a próxima
            let (total, available) = memory();
            self.trim(live_limit(total, available) - 1);
            let live = self.build(id);
            self.overlay.add_overlay(&live.view);
            if let Some(tab) = self.tabs.last_mut() {
                let item = tab.saved.take().and_then(|saved| {
                    live.view.restore_session_state(&saved);
                    live.view.back_forward_list()?.current_item()
                });
                match item.filter(|i| i.uri().as_deref() == Some(tab.url.as_str())) {
                    // Volta também a rolagem da página
                    Some(item) => live.view.go_to_back_forward_list_item(&item),
                    None => live.view.load_uri(&tab.url),
                }
                tab.live = Some(live);
            }
        } else if load {
            if let Some(view) = self.active() {
                view.load_uri(url);
            }
        }
        self.place();
        match self.active() {
            Some(view) if self.bounds.visible => {
                view.grab_focus();
                emit_state(&self.app, id, view);
            }
            _ => self.main.grab_focus(),
        }
    }
}

pub fn show(app: &tauri::AppHandle, main: &Main, tab: u32, url: &str, load: bool, bounds: Bounds, labels: &Labels) -> Result<(), String> {
    BROWSER.with(|b| {
        let mut slot = b.borrow_mut();
        if slot.is_none() {
            *slot = Some(Browser::new(app, main, bounds, labels)?);
            watch_memory();
        }
        if let Some(browser) = slot.as_mut() {
            browser.bounds = bounds;
            browser.show(tab, url, load);
        }
        Ok(())
    })
}

/// Se a memória acabar (ex.: outro programa pesado), só a aba atual fica carregada.
fn watch_memory() {
    gtk::glib::timeout_add_seconds_local(10, || {
        BROWSER.with(|b| {
            let Ok(mut slot) = b.try_borrow_mut() else { return gtk::glib::ControlFlow::Continue };
            let Some(browser) = slot.as_mut() else { return gtk::glib::ControlFlow::Break };
            if memory().1 < 1_000_000 {
                browser.trim(1);
            }
            gtk::glib::ControlFlow::Continue
        })
    });
}

pub fn set_bounds(bounds: Bounds) {
    BROWSER.with(|b| {
        let mut slot = b.borrow_mut();
        let Some(browser) = slot.as_mut() else { return };
        let had_focus = browser.active().is_some_and(|v| v.has_focus());
        browser.bounds = bounds;
        browser.place();
        if had_focus && !bounds.visible {
            browser.main.grab_focus();
        }
    });
}

pub fn close_tab(id: u32) {
    BROWSER.with(|b| {
        if let Some(browser) = b.borrow_mut().as_mut() {
            browser.sleep(|t| t.id == id);
            browser.tabs.retain(|t| t.id != id);
        }
    });
}

pub fn action(name: &str) {
    let Some(view) = BROWSER.with(|b| b.borrow().as_ref()?.active().cloned()) else { return };
    match name {
        "back" => view.go_back(),
        "forward" => view.go_forward(),
        "reload" => view.reload(),
        _ => {}
    }
}

pub fn close(main: Option<&Main>) {
    if let Some(mut browser) = BROWSER.with(|b| b.borrow_mut().take()) {
        browser.sleep(|_| true);
    }
    if let Some(main) = main {
        main.grab_focus();
    }
}

/// O GTK já reposiciona a página junto com a janela.
pub fn moved() {}

/// Baixa com o próprio navegador (mesmos cookies e identificação da página), para os
/// sites que recusam qualquer outro programa.
pub fn download(url: &str, to: &std::path::Path, limit: u64, done: impl FnOnce(bool) + 'static) {
    let download = BROWSER.with(|b| {
        let slot = b.borrow();
        let browser = slot.as_ref()?;
        let view = browser.active().or_else(|| browser.tabs.iter().find_map(|t| Some(&t.live.as_ref()?.view)))?;
        view.download_uri(url)
    });
    let Some(download) = download else { return done(false) };
    download.set_allow_overwrite(true);
    download.set_destination(&to.to_string_lossy());
    let failed = Rc::new(Cell::new(false));
    let f = failed.clone();
    download.connect_failed(move |_, _| f.set(true));
    download.connect_received_data(move |d, _| {
        if d.received_data_length() > limit {
            d.cancel();
        }
    });
    let slow = download.clone();
    let finished = Rc::new(Cell::new(false));
    let ended = finished.clone();
    gtk::glib::timeout_add_seconds_local_once(30, move || {
        if !ended.get() {
            slow.cancel();
        }
    });
    let done = Cell::new(Some(done));
    download.connect_finished(move |d| {
        finished.set(true);
        if let Some(done) = done.take() {
            let ok = d.response().is_none_or(|r| webkit2gtk::URIResponseExt::status_code(&r) < 400);
            done(ok && !failed.get());
        }
    });
}

/// Executa na thread do GTK, com o WebKit da interface, e espera a resposta.
pub async fn on_main<T: Send + 'static>(
    app: &tauri::AppHandle,
    task: impl FnOnce(&Main) -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let window = app.get_webview_window("main").ok_or("no window")?;
    window
        .with_webview(move |webview| {
            let _ = tx.send(task(&webview.inner()));
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}
