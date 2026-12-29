#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(desktop)]
    if let Some(result) = astelume_lib::handle_tool_request() {
        std::process::exit(if result.is_ok() { 0 } else { 1 })
    }
    astelume_lib::run();
}
