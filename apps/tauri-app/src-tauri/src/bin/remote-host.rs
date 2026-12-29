//! Standalone agent host. No WebView, tray, GUI state or Tauri IPC.
#[cfg(desktop)]
#[path = "../host/mod.rs"]
mod host;
#[cfg(desktop)]
#[path = "../job.rs"]
mod job;
#[cfg(desktop)]
#[path = "../remote_wire.rs"]
#[allow(dead_code)] // Shared device-side protocol helpers are compiled in the GUI.
mod wire;

#[cfg(desktop)]
#[tokio::main]
async fn main() {
    if let Err(reason) = host::serve().await {
        eprintln!("Astelume Host · {reason}");
        std::process::exit(1)
    }
}
#[cfg(not(desktop))]
fn main() {}
