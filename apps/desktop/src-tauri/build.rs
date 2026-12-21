fn main() {
    println!("cargo:rustc-check-cfg=cfg(has_payload)");
    let payload = std::path::Path::new("sidecar_payload.tar.gz");
    if payload.exists() {
        println!("cargo:rustc-cfg=has_payload");
        if let Ok(abs) = payload.canonicalize() {
            println!("cargo:rustc-env=SIDECAR_PAYLOAD_PATH={}", abs.display());
        } else {
            println!("cargo:rustc-env=SIDECAR_PAYLOAD_PATH={}", payload.display());
        }
        println!("cargo:rerun-if-changed=sidecar_payload.tar.gz");
    }

    // Tauri's bundle.externalBin configuration expects the sidecar binary to exist
    // at build/check time. When running cargo check, clippy, or CI without a full
    // sidecar build (via scripts/build-sidecar.mjs), provide a placeholder so
    // tauri-build does not fail.
    if let Ok(target_triple) = std::env::var("TARGET") {
        let ext = if target_triple.contains("windows") {
            ".exe"
        } else {
            ""
        };
        let binary_path = format!("binaries/glassbeetle-api-{target_triple}{ext}");
        let binary = std::path::Path::new(&binary_path);
        if !binary.exists() {
            if let Some(parent) = binary.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(binary, b"");
        }
    }

    // On Windows MSVC, tauri-build embeds the Common-Controls v6 manifest into
    // `resource.rc` via `embed-resource`, which only links `.res` files to
    // `[[bin]]` targets (`cargo:rustc-link-arg-bins`). The library unit-test
    // harness (`glassbeetle_lib-*.exe`) therefore lacks the v6 manifest and
    // aborts at startup with `0xc0000139` (`STATUS_ENTRYPOINT_NOT_FOUND`) when
    // loading `comctl32.dll`.
    //
    // Disable tauri-build's `.rc` manifest on Windows MSVC (keeping its icon
    // and VERSIONINFO resources) and let `link.exe` embed the same manifest
    // across all linked targets — including `cargo test` harnesses — without
    // triggering a duplicate `RT_MANIFEST` (`CVT1100`) collision.
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        let out_dir =
            std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR is set by Cargo"));
        let manifest_path = out_dir.join("windows-app.manifest");
        std::fs::write(
            &manifest_path,
            r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
"#,
        )
        .expect("failed to write Windows application manifest");

        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
            manifest_path.display()
        );

        let attrs = tauri_build::Attributes::new()
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
        tauri_build::try_build(attrs).expect("failed to run tauri-build");
    } else {
        tauri_build::build();
    }
}
