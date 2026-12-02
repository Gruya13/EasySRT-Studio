fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        // `tauri_build` embeds the Common Controls v6 manifest only for `[[bin]]` targets
        // (`rustc-link-arg-bins`), leaving `cargo test --lib` without `TaskDialogIndirect`
        // (`comctl32.dll` v6) and causing `0xc0000139` (`STATUS_ENTRYPOINT_NOT_FOUND`).
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
    tauri_build::build()
}
