fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/report.m");
        println!("cargo:rerun-if-changed=src/notifications.m");
        println!("cargo:rerun-if-changed=src/about.m");
        cc::Build::new()
            .file("src/report.m")
            .file("src/notifications.m")
            .file("src/about.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("ga_report");
        for framework in [
            "AppKit",
            "UserNotifications",
            "CoreText",
            "CoreGraphics",
            "UniformTypeIdentifiers",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
