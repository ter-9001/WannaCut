// Sistemas sem navegador embutido. O frontend não mostra a opção neles.

use super::{Bounds, Labels};

pub type Main = ();
pub const USER_AGENT: &str = "Mozilla/5.0";

const UNAVAILABLE: &str = "not available on this system";

pub async fn on_main<T: Send + 'static>(_: &tauri::AppHandle, _: impl FnOnce(&Main) -> T + Send + 'static) -> Result<T, String> {
    Err(UNAVAILABLE.into())
}

pub fn show(_: &tauri::AppHandle, _: &Main, _: u32, _: &str, _: bool, _: Bounds, _: &Labels) -> Result<(), String> {
    Err(UNAVAILABLE.into())
}

pub fn set_bounds(_: Bounds) {}
pub fn close_tab(_: u32) {}
pub fn action(_: &str) {}
pub fn close(_: Option<&Main>) {}
pub fn moved() {}

pub fn download(_: &str, _: &std::path::Path, _: u64, done: impl FnOnce(bool) + 'static) {
    done(false)
}
