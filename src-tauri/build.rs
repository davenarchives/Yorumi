fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        println!("cargo:rerun-if-changed=mobile/LegacyImport.m");
        println!("cargo:rustc-link-lib=framework=WebKit");
        cc::Build::new()
            .file("mobile/LegacyImport.m")
            .flag("-fobjc-arc")
            .compile("yorumi_legacy");
    }
    tauri_build::build()
}
