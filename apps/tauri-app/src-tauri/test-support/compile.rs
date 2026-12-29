// Compile the small, source-controlled test peer into a private temporary directory.
pub fn offline_peer(dir: &std::path::Path) -> std::path::PathBuf {
    let target = dir.join(format!("test peer{}", std::env::consts::EXE_SUFFIX));
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("test-support/offline.rs");
    let mut rustc =
        std::process::Command::new(std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into()));
    assert!(rustc
        .arg("--edition=2021")
        .arg(source)
        .arg("-o")
        .arg(&target)
        .status()
        .unwrap()
        .success());
    target
}
