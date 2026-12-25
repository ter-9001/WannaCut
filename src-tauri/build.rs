fn main() {
    // cfg!() aqui seria o sistema que compila, e não o de destino.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/WannaCut/lib/wannacut/libs");
    }
    tauri_build::build()
}
