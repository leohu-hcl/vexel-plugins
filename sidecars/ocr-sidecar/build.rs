fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // ort-sys prebuilt CoreML static libs reference `___isPlatformVersionAtLeast`
        // from Apple clang's runtime library, which LTO can strip unless explicitly linked.
        println!("cargo:rustc-link-arg=-fapple-link-rtlib");
    }
}
