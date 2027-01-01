// Navegador embutido no Windows, sobre o WebView2 (o motor do Edge). O que é comum fica no
// browser.rs; as funções públicas são as mesmas do browser_linux.rs.
//
// As abas ficam em uma janela-filha própria (`host`), por cima da interface do app. O
// WebView2 é usado direto, e não pelo wry: ao fechar um WebView filho, o wry desliga o
// redimensionamento do WebView principal da mesma janela.
//
// Nada aqui espera parado: criar o WebView2 é demorado, e a resposta chega depois, pela
// fila de mensagens da janela. Por isso uma aba pode estar "começando".

use super::{allowed, Bounds, Labels, State, BASE64};
use base64::Engine as _;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{Emitter, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
    ContextMenuRequestedEventHandler, CoreWebView2EnvironmentOptions, CreateCoreWebView2ControllerCompletedHandler,
    CreateCoreWebView2EnvironmentCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
    DocumentTitleChangedEventHandler, DownloadStartingEventHandler, FaviconChangedEventHandler,
    FocusChangedEventHandler, GetFaviconCompletedHandler, HistoryChangedEventHandler,
    LaunchingExternalUriSchemeEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
    SourceChangedEventHandler,
};
use windows::core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::Com::IStream;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_MENU, VK_SHIFT, VK_TAB};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE,
    SW_HIDE, SW_SHOWNA, WINDOW_EX_STYLE, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
};

/// Para os sites que só entregam a imagem a um navegador conhecido.
pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0";

/// Mundo isolado onde o nosso código roda, e a função que só existe nele.
const WORLD: &str = "wannacut";
const SEND: &str = "wannacutSend";
/// Maior mensagem aceita de uma página (imagens embutidas em data: vêm inteiras).
const MAX_MESSAGE: usize = 60 * 1024 * 1024;
const MAX_ICON: usize = 512 * 1024;

/// O que as funções daqui recebem de `on_main`: o WebView2 da interface e a janela do app.
pub struct Main {
    controller: ICoreWebView2Controller,
    window: isize,
}

/// O que os avisos de uma página precisam. `quiet` cala os que chegam enquanto ela fecha.
struct Page {
    app: tauri::AppHandle,
    tab: u32,
    view: ICoreWebView2,
    quiet: Cell<bool>,
    loading: Cell<bool>,
    focused: Cell<bool>,
    /// Para onde está indo: até a página responder, o WebView2 ainda informa a anterior
    target: RefCell<Option<String>>,
}

struct Live {
    controller: ICoreWebView2Controller,
    page: Rc<Page>,
    /// Nosso código já está instalado, e a aba pode navegar
    ready: bool,
}

enum Stage {
    /// Dormindo, a aba guarda só o endereço
    Asleep,
    /// O WebView2 dela foi pedido e ainda não chegou
    Starting,
    Live(Live),
}

struct Tab {
    id: u32,
    url: String,
    stage: Stage,
}

enum Environment {
    None,
    Requested,
    Ready(ICoreWebView2Environment),
}

struct Browser {
    /// Diferencia este navegador de um anterior, para as respostas que chegam tarde
    serial: u32,
    app: tauri::AppHandle,
    main: ICoreWebView2Controller,
    host: HWND,
    window: HWND,
    environment: Environment,
    script: String,
    /// Da usada há mais tempo para a mais recente
    tabs: Vec<Tab>,
    active: u32,
    bounds: Bounds,
}

thread_local! {
    // Só existe na thread da janela
    static BROWSER: RefCell<Option<Browser>> = const { RefCell::new(None) };
}

/// O navegador aberto agora; 0 = nenhum.
static CURRENT: AtomicU32 = AtomicU32::new(0);

/// Executa com o navegador `serial`, se ele ainda estiver aberto.
fn with_browser<T>(serial: u32, task: impl FnOnce(&mut Browser) -> T) -> Option<T> {
    BROWSER.with(|b| b.try_borrow_mut().ok()?.as_mut().filter(|b| b.serial == serial).map(task))
}

/// (total, disponível) em kB
fn memory() -> (u64, u64) {
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    (system.total_memory() / 1024, system.available_memory() / 1024)
}

/// Lê um texto que o WebView2 devolve por ponteiro.
fn text(read: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut value = PWSTR::null();
    match read(&mut value) {
        Ok(()) => take_pwstr(value),
        Err(_) => String::new(),
    }
}

fn flag(read: impl FnOnce(*mut BOOL) -> windows::core::Result<()>) -> bool {
    let mut value = BOOL::default();
    read(&mut value).is_ok() && value.as_bool()
}

/// Um comando do protocolo de desenvolvedor, o mesmo do Chrome. `then` recebe a resposta.
fn devtools(view: &ICoreWebView2, method: &str, params: Value, then: impl FnOnce(Option<Value>) + 'static) {
    devtools_in(view, "", method, params, then)
}

/// O mesmo, para um quadro de outro site (`session`); vazio é a própria página.
fn devtools_in(view: &ICoreWebView2, session: &str, method: &str, params: Value, then: impl FnOnce(Option<Value>) + 'static) {
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, answer| {
        then(result.ok().and_then(|_| serde_json::from_str(&answer).ok()));
        Ok(())
    }));
    // Se falhar já aqui, o `then` é descartado junto com o handler
    let (method, params) = (HSTRING::from(method), HSTRING::from(params.to_string()));
    let _ = unsafe {
        if session.is_empty() {
            view.CallDevToolsProtocolMethod(&method, &params, &handler)
        } else {
            view.cast::<ICoreWebView2_11>()
                .and_then(|view| view.CallDevToolsProtocolMethodForSession(&HSTRING::from(session), &method, &params, &handler))
        }
    };
}

impl Page {
    fn source(&self) -> String {
        text(|p| unsafe { self.view.Source(p) })
    }

    fn emit_state(&self) {
        if self.quiet.get() {
            return;
        }
        let target = self.target.borrow().clone();
        let title = if target.is_some() { String::new() } else { text(|p| unsafe { self.view.DocumentTitle(p) }) };
        let _ = self.app.emit(
            "browser-state",
            State {
                tab: self.tab,
                url: target.unwrap_or_else(|| self.source()),
                title: title.chars().take(200).collect(),
                loading: self.loading.get(),
                can_back: flag(|p| unsafe { self.view.CanGoBack(p) }),
                can_forward: flag(|p| unsafe { self.view.CanGoForward(p) }),
            },
        );
    }

    /// O que o nosso código mandou de dentro da página.
    fn receive(&self, event: &str) {
        if self.quiet.get() || event.len() > MAX_MESSAGE {
            return;
        }
        let Ok(event) = serde_json::from_str::<Value>(event) else { return };
        if event["name"] != SEND {
            return;
        }
        let Some(item) = event["payload"].as_str().and_then(|p| serde_json::from_str::<Value>(p).ok()) else { return };
        if let Some(url) = item["open"].as_str() {
            self.open_tab(url, true);
        } else {
            let _ = self.app.emit("browser-add", item);
        }
    }

    fn open_tab(&self, url: &str, background: bool) {
        if !self.quiet.get() && (url.starts_with("https://") || url.starts_with("http://")) {
            let _ = self.app.emit("browser-tab", json!({ "url": url, "background": background }));
        }
    }
}

/// Lê o ícone do site até o fim, como imagem embutida.
fn icon(stream: &IStream) -> Option<String> {
    let mut png = Vec::new();
    let mut part = [0u8; 8192];
    loop {
        let mut read = 0u32;
        let result = unsafe { stream.Read(part.as_mut_ptr().cast(), part.len() as u32, Some(&mut read)) };
        if result.is_err() || png.len() > MAX_ICON {
            return None;
        }
        if read == 0 {
            break;
        }
        png.extend_from_slice(&part[..read as usize]);
    }
    (!png.is_empty()).then(|| format!("data:image/png;base64,{}", BASE64.encode(png)))
}

/// Ajustes e avisos de um WebView2 recém-criado.
unsafe fn setup(serial: u32, app: &tauri::AppHandle, main: &ICoreWebView2Controller, tab: u32, controller: &ICoreWebView2Controller) -> windows::core::Result<Rc<Page>> {
    let view = controller.CoreWebView2()?;
    let page = Rc::new(Page {
        app: app.clone(),
        tab,
        view: view.clone(),
        quiet: Cell::new(false),
        loading: Cell::new(false),
        focused: Cell::new(false),
        target: RefCell::new(None),
    });
    let mut token = 0;

    let settings = view.Settings()?;
    settings.SetAreDevToolsEnabled(false)?;
    settings.SetIsStatusBarEnabled(false)?;
    settings.SetAreHostObjectsAllowed(false)?;
    settings.SetIsWebMessageEnabled(false)?;
    if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
        // Ctrl+P, Ctrl+J, F5...: aqui valem só os atalhos do painel
        settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
    }

    // ── Navegação ──────────────────────────────────────────────────────────
    let p = page.clone();
    view.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let uri = text(|v| args.Uri(v));
            if !allowed(&uri) {
                return args.SetCancel(true);
            }
            p.loading.set(true);
            p.target.replace(Some(uri));
            p.emit_state();
            Ok(())
        })),
        &mut token,
    )?;
    let p = page.clone();
    view.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_, _| {
            p.loading.set(false);
            p.target.replace(None);
            p.emit_state();
            Ok(())
        })),
        &mut token,
    )?;
    // Também avisa quando o site troca de página sem recarregar (YouTube)
    let p = page.clone();
    view.add_SourceChanged(
        &SourceChangedEventHandler::create(Box::new(move |_, _| {
            p.target.replace(None);
            p.emit_state();
            Ok(())
        })),
        &mut token,
    )?;
    let p = page.clone();
    view.add_HistoryChanged(
        &HistoryChangedEventHandler::create(Box::new(move |_, _| {
            p.emit_state();
            Ok(())
        })),
        &mut token,
    )?;
    let p = page.clone();
    view.add_DocumentTitleChanged(
        &DocumentTitleChangedEventHandler::create(Box::new(move |_, _| {
            p.emit_state();
            Ok(())
        })),
        &mut token,
    )?;
    // Links que pedem outra janela viram abas; pop-ups que ninguém clicou, nada
    let p = page.clone();
    view.add_NewWindowRequested(
        &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            args.SetHandled(true)?;
            if flag(|v| args.IsUserInitiated(v)) {
                p.open_tab(&text(|v| args.Uri(v)), false);
            }
            Ok(())
        })),
        &mut token,
    )?;

    // ── O que as páginas não podem fazer aqui ──────────────────────────────
    view.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(|_, args| match args {
            Some(args) => args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY),
            None => Ok(()),
        })),
        &mut token,
    )?;
    if let Ok(view) = view.cast::<ICoreWebView2_4>() {
        view.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                args.SetCancel(true)?;
                args.SetHandled(true)
            })),
            &mut token,
        )?;
    }
    if let Ok(view) = view.cast::<ICoreWebView2_18>() {
        view.add_LaunchingExternalUriScheme(
            &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| match args {
                Some(args) => args.SetCancel(true),
                None => Ok(()),
            })),
            &mut token,
        )?;
    }
    // O menu padrão tem opções que aqui não funcionam; fica só para copiar e colar texto
    if let Ok(view) = view.cast::<ICoreWebView2_11>() {
        view.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let target = args.ContextMenuTarget()?;
                if !flag(|v| target.IsEditable(v)) && !flag(|v| target.HasSelection(v)) {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
    }

    // ── Ícone do site ──────────────────────────────────────────────────────
    if let Ok(view) = view.cast::<ICoreWebView2_15>() {
        let p = page.clone();
        let source = view.clone();
        view.add_FaviconChanged(
            &FaviconChangedEventHandler::create(Box::new(move |_, _| {
                let p = p.clone();
                let url = p.source();
                source.GetFavicon(
                    COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
                    &GetFaviconCompletedHandler::create(Box::new(move |_, stream| {
                        if let Some(icon) = stream.as_ref().and_then(icon).filter(|_| !p.quiet.get()) {
                            let _ = p.app.emit("browser-icon", json!({ "tab": p.tab, "url": url, "icon": icon }));
                        }
                        Ok(())
                    })),
                )
            })),
            &mut token,
        )?;
    }

    // ── Teclado e foco ─────────────────────────────────────────────────────
    // Com o foco na página, a interface do app não recebe o teclado
    let p = page.clone();
    let interface = main.clone();
    controller.add_AcceleratorKeyPressed(
        &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            args.KeyEventKind(&mut kind)?;
            let held = |key: VIRTUAL_KEY| GetKeyState(key.0 as i32) < 0;
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN || !held(VK_CONTROL) || held(VK_MENU) {
                return Ok(());
            }
            let mut key = 0u32;
            args.VirtualKey(&mut key)?;
            let name = match key {
                0x44 => "star",
                0x54 => "new",
                0x57 => "close",
                0x4C => "address",
                0x52 => "reload",
                k if k == VK_TAB.0 as u32 => if held(VK_SHIFT) { "previous" } else { "next" },
                _ => return Ok(()),
            };
            args.SetHandled(true)?;
            let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
            args.PhysicalKeyStatus(&mut status)?;
            if status.WasKeyDown.as_bool() {
                return Ok(()); // tecla segurada: uma vez basta
            }
            if name == "address" {
                let _ = interface.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            }
            let _ = p.app.emit("browser-key", name);
            Ok(())
        })),
        &mut token,
    )?;
    let p = page.clone();
    controller.add_GotFocus(
        &FocusChangedEventHandler::create(Box::new(move |_, _| {
            p.focused.set(true);
            Ok(())
        })),
        &mut token,
    )?;
    let p = page.clone();
    controller.add_LostFocus(
        &FocusChangedEventHandler::create(Box::new(move |_, _| {
            p.focused.set(false);
            Ok(())
        })),
        &mut token,
    )?;

    // Se o motor inteiro cair, as abas dormem, e recarregar começa outro
    let app = app.clone();
    view.add_ProcessFailed(
        &ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                    with_browser(serial, |b| {
                        b.sleep(|_| true);
                        b.environment = Environment::None;
                        b.place();
                    });
                    let _ = app.emit("browser-failed", "WebView2");
                }
            }
            Ok(())
        })),
        &mut token,
    )?;

    // ── Mensagens do nosso código ──────────────────────────────────────────
    let p = page.clone();
    view.GetDevToolsProtocolEventReceiver(&HSTRING::from("Runtime.bindingCalled"))?.add_DevToolsProtocolEventReceived(
        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                p.receive(&text(|v| args.ParameterObjectAsJson(v)));
            }
            Ok(())
        })),
        &mut token,
    )?;
    Ok(page)
}

/// Põe o nosso código em todas as páginas da aba, em um mundo isolado: o site não o
/// enxerga, nem consegue mandar mensagens para o app no lugar dele. Depois chama `then`.
///
/// Um quadro de outro site (iframe) é um processo à parte: o Chromium avisa quando ele
/// aparece (ver `follow_frames`), e a instalação se repete nele, com a `session` dele.
fn install(view: &ICoreWebView2, session: &str, script: &str, then: impl FnOnce() + 'static) {
    let call = |method: &str, params: Value| devtools_in(view, session, method, params, |_| {});
    call("Page.enable", json!({}));
    call("Runtime.enable", json!({}));
    call("Runtime.addBinding", json!({ "name": SEND, "executionContextName": WORLD }));
    call("Target.setAutoAttach", json!({ "autoAttach": true, "waitForDebuggerOnStart": false, "flatten": true, "filter": [{ "type": "iframe" }] }));
    // `runImmediately`: o quadro pode já ter começado a carregar
    let script = json!({ "source": script, "worldName": WORLD, "runImmediately": !session.is_empty() });
    devtools_in(view, session, "Page.addScriptToEvaluateOnNewDocument", script, move |_| then());
}

fn follow_frames(view: &ICoreWebView2, script: &str) -> windows::core::Result<()> {
    let (frames, script) = (view.clone(), script.to_string());
    let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let event: Value = serde_json::from_str(&text(|v| unsafe { args.ParameterObjectAsJson(v) })).unwrap_or_default();
        if let Some(session) = event["sessionId"].as_str() {
            install(&frames, session, &script, || {});
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe { view.GetDevToolsProtocolEventReceiver(&HSTRING::from("Target.attachedToTarget"))?.add_DevToolsProtocolEventReceived(&handler, &mut token) }
}

unsafe extern "system" fn host_proc(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    DefWindowProcW(window, message, w, l)
}

/// Janela-filha vazia onde as abas são desenhadas, acima da interface do app.
fn create_host(window: HWND) -> windows::core::Result<HWND> {
    unsafe {
        let instance = HINSTANCE(GetModuleHandleW(PCWSTR::null())?.0);
        let class = WNDCLASSW { lpfnWndProc: Some(host_proc), hInstance: instance, lpszClassName: w!("WannaCutBrowser"), ..Default::default() };
        // Da segunda vez em diante a classe já existe, e está tudo bem
        RegisterClassW(&class);
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class.lpszClassName,
            PCWSTR::null(),
            WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            0, 0, 1, 1,
            Some(window),
            None,
            Some(instance),
            None,
        )
    }
}

fn failed(app: &tauri::AppHandle, error: impl std::fmt::Display) {
    let _ = app.emit("browser-failed", error.to_string());
}

/// Pede o motor de páginas. Ele é separado do que desenha o app, com um perfil próprio:
/// os logins dos sites continuam valendo na próxima abertura.
///
/// Chamar com o `BROWSER` livre: a resposta pode chegar antes de a função voltar.
fn request_environment(app: &tauri::AppHandle, serial: u32) -> Result<(), String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("browser");
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let options = CoreWebView2EnvironmentOptions::default();
    // Sem o menu flutuante do Edge sobre o texto selecionado
    unsafe { options.set_additional_browser_arguments("--disable-features=msWebOOUI,msPdfOOUI".into()) };
    let app = app.clone();
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, environment| {
        with_browser(serial, |b| match environment {
            Some(environment) if result.is_ok() => {
                b.environment = Environment::Ready(environment);
                let waiting: Vec<u32> = b.tabs.iter().filter(|t| matches!(t.stage, Stage::Starting)).map(|t| t.id).collect();
                for id in waiting {
                    b.request_page(id);
                }
            }
            _ => {
                b.environment = Environment::None;
                b.sleep(|_| true);
                failed(&app, result.err().map_or("WebView2".into(), |e| e.to_string()));
            }
        });
        Ok(())
    }));
    unsafe {
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            &HSTRING::from(data.as_os_str()),
            &ICoreWebView2EnvironmentOptions::from(options),
            &handler,
        )
    }
    .map_err(|e| e.to_string())
}

/// Depois de acordar uma aba: começa o motor, se ela ficou esperando por ele.
fn start_environment(app: &tauri::AppHandle, serial: u32) -> Result<(), String> {
    let needed = with_browser(serial, |b| {
        let needed = matches!(b.environment, Environment::None) && b.tabs.iter().any(|t| matches!(t.stage, Stage::Starting));
        if needed {
            b.environment = Environment::Requested;
        }
        needed
    });
    if needed != Some(true) {
        return Ok(());
    }
    request_environment(app, serial).inspect_err(|_| {
        with_browser(serial, |b| {
            b.environment = Environment::None;
            b.sleep(|_| true);
        });
    })
}

impl Browser {
    fn new(app: &tauri::AppHandle, main: &Main, bounds: Bounds, labels: &Labels) -> Result<Self, String> {
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let labels = serde_json::to_string(labels).map_err(|e| e.to_string())?;
        let send = format!("(text) => {SEND}(text)");
        let script = format!("{}\n{}", super::inject_script(&labels, &send), include_str!("browser_links.js").replace("__SEND__", &send));
        let window = HWND(main.window as _);
        let serial = NEXT.fetch_add(1, Ordering::Relaxed);
        let host = create_host(window).map_err(|e| e.to_string())?;
        CURRENT.store(serial, Ordering::Relaxed);
        Ok(Browser {
            serial,
            app: app.clone(),
            main: main.controller.clone(),
            host,
            window,
            environment: Environment::None,
            script,
            tabs: Vec::new(),
            active: 0,
            bounds,
        })
    }

    /// Pede o WebView2 de uma aba; a resposta chega em `page_ready`.
    fn request_page(&mut self, id: u32) {
        let Environment::Ready(environment) = &self.environment else { return };
        let (serial, app) = (self.serial, self.app.clone());
        let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, controller| {
            match controller {
                Some(controller) if result.is_ok() => {
                    // A aba pode ter sido fechada enquanto isso
                    if !with_browser(serial, |b| b.page_ready(id, &controller)).unwrap_or(false) {
                        let _ = unsafe { controller.Close() };
                    }
                }
                _ => {
                    with_browser(serial, |b| b.sleep(|t| t.id == id));
                    failed(&app, result.err().map_or("WebView2".into(), |e| e.to_string()));
                }
            }
            Ok(())
        }));
        if let Err(e) = unsafe { environment.CreateCoreWebView2Controller(self.host, &handler) } {
            failed(&self.app, e);
            self.sleep(|t| t.id == id);
        }
    }

    /// `false` se ninguém mais espera por esta página.
    fn page_ready(&mut self, id: u32, controller: &ICoreWebView2Controller) -> bool {
        let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id && matches!(t.stage, Stage::Starting)) else { return false };
        let page = match unsafe { setup(self.serial, &self.app, &self.main, id, controller) } {
            Ok(page) => page,
            Err(e) => {
                tab.stage = Stage::Asleep;
                failed(&self.app, e);
                return false;
            }
        };
        let (serial, view) = (self.serial, page.view.clone());
        tab.stage = Stage::Live(Live { controller: controller.clone(), page, ready: false });
        let _ = follow_frames(&view, &self.script);
        install(&view, "", &self.script, move || {
            with_browser(serial, |b| {
                let Some(tab) = b.tabs.iter_mut().find(|t| t.id == id) else { return };
                if let Stage::Live(live) = &mut tab.stage {
                    live.ready = true;
                    let _ = unsafe { live.page.view.Navigate(&HSTRING::from(tab.url.as_str())) };
                }
            });
        });
        self.place();
        if id == self.active {
            self.focus();
        }
        true
    }

    /// Fecha as páginas indicadas; as abas continuam existindo, dormindo.
    fn sleep(&mut self, which: impl Fn(&Tab) -> bool) {
        for tab in self.tabs.iter_mut().filter(|t| which(t)) {
            let Stage::Live(Live { controller, page, .. }) = std::mem::replace(&mut tab.stage, Stage::Asleep) else { continue };
            page.quiet.set(true);
            let source = page.source();
            if source.starts_with("http") && page.target.borrow().is_none() {
                tab.url = source;
            }
            let _ = unsafe { controller.Close() };
        }
    }

    /// Põe para dormir as páginas usadas há mais tempo, além de `limit`.
    fn trim(&mut self, limit: usize) {
        let awake: Vec<u32> = self.tabs.iter().filter(|t| !matches!(t.stage, Stage::Asleep)).map(|t| t.id).collect();
        let extra = &awake[..awake.len().saturating_sub(limit)];
        let active = self.active;
        self.sleep(|t| extra.contains(&t.id) && t.id != active);
    }

    fn active(&self) -> Option<&Live> {
        match &self.tabs.iter().find(|t| t.id == self.active)?.stage {
            Stage::Live(live) => Some(live),
            _ => None,
        }
    }

    /// Posição em pixels da tela: o frontend mede em pixels de CSS.
    fn place(&self) {
        let b = self.bounds;
        let visible = b.visible && b.width > 1 && b.height > 1 && self.active().is_some();
        unsafe {
            let scale = f64::from(GetDpiForWindow(self.window).max(96)) / 96.0;
            let pixels = |v: i32| (f64::from(v) * scale).round() as i32;
            let (x, y) = (pixels(b.x.max(0)), pixels(b.y.max(0)));
            let (width, height) = (pixels(b.width.max(1)), pixels(b.height.max(1)));
            let _ = SetWindowPos(self.host, Some(HWND_TOP), x, y, width, height, SWP_NOACTIVATE);
            let _ = ShowWindow(self.host, if visible { SW_SHOWNA } else { SW_HIDE });
            for tab in &self.tabs {
                if let Stage::Live(live) = &tab.stage {
                    let _ = live.controller.SetBounds(RECT { left: 0, top: 0, right: width, bottom: height });
                    let _ = live.controller.SetIsVisible(visible && tab.id == self.active);
                }
            }
        }
    }

    /// O teclado vai para a página, se ela estiver à vista, ou para a interface do app.
    fn focus(&self) {
        let target = self.active().filter(|_| self.bounds.visible).map_or(&self.main, |l| &l.controller);
        let _ = unsafe { target.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
    }

    /// Carrega uma aba que dorme. Chamar `start_environment` em seguida.
    fn wake(&mut self, id: u32) {
        // Libera a memória antes de carregar a próxima
        let (total, available) = memory();
        self.trim(super::live_limit_windows(total, available) - 1);
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id) {
            tab.stage = Stage::Starting;
        }
        self.request_page(id); // só se o motor já existir; senão, ele pede ao ficar pronto
    }

    /// Mostra a aba, acordando-a se preciso. Com `load`, abre `url` nela.
    /// Sem endereço é a página inicial, que é desenhada pelo frontend.
    fn show(&mut self, id: u32, url: &str, load: bool) {
        let mut tab = match self.tabs.iter().position(|t| t.id == id) {
            Some(i) => self.tabs.remove(i),
            None => Tab { id, url: url.to_string(), stage: Stage::Asleep },
        };
        if load {
            tab.url = url.to_string();
            // Antes de ficar pronta, ela navega sozinha para `tab.url`
            if let (Stage::Live(live), false) = (&tab.stage, url.is_empty()) {
                if live.ready {
                    let _ = unsafe { live.page.view.Navigate(&HSTRING::from(url)) };
                }
            }
        }
        let wake = matches!(tab.stage, Stage::Asleep) && !tab.url.is_empty();
        self.tabs.push(tab);
        self.active = id;
        if wake {
            self.wake(id);
        }
        self.place();
        self.focus();
        if let Some(live) = self.active().filter(|l| l.ready) {
            live.page.emit_state();
        }
    }
}

pub fn show(app: &tauri::AppHandle, main: &Main, tab: u32, url: &str, load: bool, bounds: Bounds, labels: &Labels) -> Result<(), String> {
    let serial = BROWSER.with(|b| -> Result<u32, String> {
        let mut slot = b.borrow_mut();
        if slot.is_none() {
            let browser = Browser::new(app, main, bounds, labels)?;
            watch_memory(app.clone(), browser.serial);
            *slot = Some(browser);
        }
        let Some(browser) = slot.as_mut() else { return Ok(0) };
        browser.bounds = bounds;
        browser.show(tab, url, load);
        Ok(browser.serial)
    })?;
    start_environment(app, serial)
}

/// Se a memória acabar (ex.: outro programa pesado), só a aba atual fica carregada.
fn watch_memory(app: tauri::AppHandle, serial: u32) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            if CURRENT.load(Ordering::Relaxed) != serial {
                return;
            }
            if memory().1 < 1_000_000 {
                let _ = app.run_on_main_thread(move || {
                    with_browser(serial, |b| b.trim(1));
                });
            }
        }
    });
}

pub fn set_bounds(bounds: Bounds) {
    BROWSER.with(|b| {
        let mut slot = b.borrow_mut();
        let Some(browser) = slot.as_mut() else { return };
        let had_focus = browser.active().is_some_and(|l| l.page.focused.get());
        browser.bounds = bounds;
        browser.place();
        if had_focus && !bounds.visible {
            browser.focus();
        }
    });
}

/// Listas e menus que as páginas abrem são janelas soltas: precisam saber onde estão.
pub fn moved() {
    BROWSER.with(|b| {
        let Ok(slot) = b.try_borrow() else { return };
        if let Some(live) = slot.as_ref().and_then(|b| b.active()) {
            let _ = unsafe { live.controller.NotifyParentWindowPositionChanged() };
        }
    });
}

pub fn close_tab(id: u32) {
    BROWSER.with(|b| {
        if let Some(browser) = b.borrow_mut().as_mut() {
            browser.sleep(|t| t.id == id);
            browser.tabs.retain(|t| t.id != id);
            browser.place();
        }
    });
}

pub fn action(name: &str) {
    let woken = BROWSER.with(|b| {
        let mut slot = b.borrow_mut();
        let browser = slot.as_mut()?;
        if let Some(live) = browser.active() {
            let view = &live.page.view;
            let _ = unsafe {
                match name {
                    "back" => view.GoBack(),
                    "forward" => view.GoForward(),
                    "reload" => view.Reload(),
                    _ => Ok(()),
                }
            };
            return None;
        }
        // O motor caiu: recarregar começa outro
        let id = browser.active;
        if name != "reload" || !browser.tabs.iter().any(|t| t.id == id && matches!(t.stage, Stage::Asleep) && !t.url.is_empty()) {
            return None;
        }
        browser.wake(id);
        Some((browser.app.clone(), browser.serial))
    });
    if let Some((app, serial)) = woken {
        if let Err(e) = start_environment(&app, serial) {
            failed(&app, e);
        }
    }
}

pub fn close(main: Option<&Main>) {
    if let Some(mut browser) = BROWSER.with(|b| b.borrow_mut().take()) {
        CURRENT.store(0, Ordering::Relaxed);
        browser.sleep(|_| true);
        let _ = unsafe { DestroyWindow(browser.host) };
    }
    if let Some(main) = main {
        let _ = unsafe { main.controller.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC) };
    }
}

/// Lê o arquivo que o navegador baixou, em partes, e grava em `to`.
fn read_all(view: ICoreWebView2, handle: String, mut bytes: Vec<u8>, to: std::path::PathBuf, limit: usize, done: impl FnOnce(bool) + 'static) {
    let next = view.clone();
    devtools(&view, "IO.read", json!({ "handle": handle, "size": 1024 * 1024 }), move |part| {
        let data = part.as_ref().and_then(|p| p["data"].as_str());
        let decoded = match (&part, data) {
            (Some(p), Some(data)) if p["base64Encoded"] == true => BASE64.decode(data).ok(),
            (_, Some(data)) => Some(data.as_bytes().to_vec()),
            _ => None,
        };
        let eof = part.as_ref().is_some_and(|p| p["eof"] == true);
        let ok = decoded.is_some_and(|d| {
            bytes.extend_from_slice(&d);
            bytes.len() <= limit
        });
        if ok && !eof {
            return read_all(next, handle, bytes, to, limit, done);
        }
        devtools(&next, "IO.close", json!({ "handle": handle }), |_| {});
        done(ok && std::fs::write(&to, &bytes).is_ok());
    });
}

/// Baixa com o próprio navegador (mesmos cookies e identificação da página), para os
/// sites que recusam qualquer outro programa.
pub fn download(url: &str, to: &std::path::Path, limit: u64, done: impl FnOnce(bool) + 'static) {
    let view = BROWSER.with(|b| b.borrow().as_ref()?.active().map(|l| l.page.view.clone()));
    let Some(view) = view else { return done(false) };
    let (url, to, limit) = (url.to_string(), to.to_path_buf(), limit as usize);
    let v = view.clone();
    devtools(&view, "Page.getFrameTree", json!({}), move |tree| {
        let Some(frame) = tree.as_ref().and_then(|t| t["frameTree"]["frame"]["id"].as_str()) else { return done(false) };
        let params = json!({ "frameId": frame, "url": url, "options": { "disableCache": false, "includeCredentials": true } });
        let reader = v.clone();
        devtools(&v, "Network.loadNetworkResource", params, move |answer| {
            let resource = answer.map(|a| a["resource"].clone()).unwrap_or_default();
            let status = resource["httpStatusCode"].as_u64().unwrap_or(0);
            match resource["stream"].as_str() {
                Some(stream) if resource["success"] == true && status < 400 => read_all(reader, stream.to_string(), Vec::new(), to, limit, done),
                _ => done(false),
            }
        });
    });
}

/// Executa na thread da janela, com o WebView2 da interface, e espera a resposta.
pub async fn on_main<T: Send + 'static>(
    app: &tauri::AppHandle,
    task: impl FnOnce(&Main) -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let window = app.get_webview_window("main").ok_or("no window")?;
    let handle = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    window
        .with_webview(move |webview| {
            let _ = tx.send(task(&Main { controller: webview.controller(), window: handle }));
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}
