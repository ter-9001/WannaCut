// Navegador embutido: divide a janela com o editor para buscar imagens e vídeos.
//
// É um motor de páginas próprio, desenhado por cima da área que o frontend reserva para
// ele. Ele não é uma janela do Tauri: as páginas não têm acesso aos comandos do app, e a
// única mensagem que chega delas é a escolha feita no menu do browser_inject.js.
//
// Aqui fica o que é comum. Cada sistema tem o seu arquivo, com as mesmas funções, e só um
// deles entra na compilação: browser_linux.rs (WebKitGTK), browser_windows.rs (WebView2) e
// browser_none.rs (os demais, onde o frontend não mostra a opção).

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
#[path = "browser_linux.rs"]
mod platform;
#[cfg(windows)]
#[path = "browser_windows.rs"]
mod platform;
#[cfg(not(any(target_os = "linux", windows)))]
#[path = "browser_none.rs"]
mod platform;

/// O browser_inject.js pronto para rodar. `send` é a função (em JS) que entrega um texto ao app.
fn inject_script(labels: &str, send: &str) -> String {
    include_str!("browser_inject.js").replace("__LABELS__", labels).replace("__SEND__", send)
}

/// Endereços que o navegador pode abrir. file:// e afins ficam de fora.
fn allowed(uri: &str) -> bool {
    let uri = uri.to_ascii_lowercase();
    ["https://", "http://", "about:", "blob:", "data:"].iter().any(|s| uri.starts_with(s))
}

/// O mesmo que o `live_limit` do Linux. No Windows as abas dividem o motor, e cada uma pesa menos.
#[cfg(any(windows, test))]
fn live_limit_windows(total: u64, available: u64) -> usize {
    if total >= 15_000_000 && available >= 4_000_000 {
        5
    } else if total >= 7_300_000 && available >= 1_500_000 {
        2
    } else {
        1
    }
}

/// Como uma aba está; vai para o BrowserPanel no evento `browser-state`.
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct State {
    tab: u32,
    url: String,
    title: String,
    loading: bool,
    can_back: bool,
    can_forward: bool,
}

/// Encerra o navegador, se estiver aberto. Chamar na thread principal.
pub fn end() {
    platform::close(None);
}

/// A janela do app mudou de lugar. Chamar na thread principal.
pub fn moved() {
    platform::moved();
}

/// Mostra uma aba (a primeira chamada abre o navegador). Com `load`, abre `url` nela;
/// sem `load`, `url` só é usado se a aba ainda não existir aqui.
#[tauri::command]
pub async fn browser_show(app: tauri::AppHandle, tab: u32, url: String, load: bool, bounds: Bounds, labels: Labels) -> Result<(), String> {
    if !url.is_empty() && !allowed(&url) {
        return Err("invalid address".into());
    }
    let handle = app.clone();
    platform::on_main(&app, move |main| platform::show(&handle, main, tab, &url, load, bounds, &labels)).await?
}

#[tauri::command]
pub async fn browser_bounds(app: tauri::AppHandle, bounds: Bounds) -> Result<(), String> {
    platform::on_main(&app, move |_| platform::set_bounds(bounds)).await
}

#[tauri::command]
pub async fn browser_close_tab(app: tauri::AppHandle, tab: u32) -> Result<(), String> {
    platform::on_main(&app, move |_| platform::close_tab(tab)).await
}

/// "back" | "forward" | "reload" na aba atual; "close" fecha o navegador
#[tauri::command]
pub async fn browser_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    platform::on_main(&app, move |main| match action.as_str() {
        "close" => platform::close(Some(main)),
        name => platform::action(name),
    })
    .await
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

#[derive(serde::Serialize)]
pub struct Saved {
    name: String,
    /// Só a miniatura pôde ser baixada
    reduced: bool,
}

/// Miniaturas que as buscas mostram no lugar da imagem.
fn is_thumbnail(url: &str) -> bool {
    url.starts_with("data:") || url.contains("://encrypted-tbn") || url.contains(".mm.bing.net/th")
}

/// Baixa com o próprio navegador: mesmos cookies e identificação da página.
async fn fetch_in_browser(app: &tauri::AppHandle, url: &str) -> Result<Vec<u8>, String> {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    if !url.starts_with("http") {
        return Err("unsupported address".into());
    }
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!("wannacut-{}-{n}.download", std::process::id()));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let (address, target) = (url.to_string(), path.clone());
    platform::on_main(app, move |_| {
        platform::download(&address, &target, MAX_IMAGE as u64, move |ok| {
            let _ = tx.send(ok);
        })
    })
    .await?;
    let ok = match tokio::time::timeout(std::time::Duration::from_secs(40), rx).await {
        Ok(Ok(ok)) => ok,
        _ => false,
    };
    let bytes = std::fs::read(&path);
    let _ = std::fs::remove_file(&path);
    match bytes {
        Ok(bytes) if ok && !bytes.is_empty() => Ok(bytes),
        _ => Err("download failed".into()),
    }
}

/// Baixa a imagem escolhida no navegador para o projeto e devolve o nome do arquivo.
/// `page` é a página de origem dela. `fallback` é a versão que estava na tela, para
/// quando a original não abre.
#[tauri::command]
pub async fn browser_save_image(
    app: tauri::AppHandle,
    project_path: String,
    url: String,
    fallback: Option<String>,
    page: String,
    title: String,
) -> Result<Saved, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent(platform::USER_AGENT)
        .build()
        .map_err(|e| e.to_string())?;
    let videos = Path::new(&project_path).join("videos");
    let store = |bytes: Vec<u8>| store_image(&bytes, &title, &videos);
    let mut error = String::from("no image");
    for (n, candidate) in [Some(url), fallback].into_iter().flatten().enumerate() {
        let reduced = n > 0 || is_thumbnail(&candidate);
        match fetch_image(&client, &candidate, &page).await.and_then(store) {
            Ok(name) => return Ok(Saved { name, reduced }),
            Err(e) => error = e,
        }
        if let Ok(name) = fetch_in_browser(&app, &candidate).await.and_then(store) {
            return Ok(Saved { name, reduced });
        }
    }
    Err(error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "linux")]
    fn loaded_tabs() {
        assert_eq!(platform::live_limit(3_900_000, 2_000_000), 1);
        assert_eq!(platform::live_limit(6_947_000, 5_000_000), 1);
        assert_eq!(platform::live_limit(7_900_000, 4_000_000), 2);
        assert_eq!(platform::live_limit(16_000_000, 900_000), 1);
    }

    #[test]
    fn loaded_tabs_windows() {
        assert_eq!(live_limit_windows(3_900_000, 2_000_000), 1);
        assert_eq!(live_limit_windows(7_900_000, 4_000_000), 2);
        assert_eq!(live_limit_windows(16_000_000, 8_000_000), 5);
        assert_eq!(live_limit_windows(16_000_000, 900_000), 1);
    }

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
