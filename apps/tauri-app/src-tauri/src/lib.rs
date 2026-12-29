mod backups;
mod companion;
mod db;
mod desktop;
mod folders;
mod hub_sync;
mod integrators;
mod webpage;
mod workspace_edit;
#[cfg(desktop)]
pub use integrators::handle_tool_request;
mod job;
mod keyring;
mod mcp;
mod network;
mod probe;
mod quick;
#[cfg(desktop)]
mod quick_ask;
mod remote;
// Shared protocol types. Host-only transport helpers are exercised by remote-host.
#[path = "remote_wire.rs"]
#[allow(dead_code)]
mod wire;
mod xboard;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    builder
        .manage(quick::QuickState::default())
        .manage(xboard::sync::SyncState::launch())
        .manage(folders::Folders::default())
        .manage(desktop::UpdateState::default())
        .manage(remote::RemoteState::default())
        .on_window_event(|window, event| {
            if window.label() == "quick-ask" && matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                window.state::<quick::QuickState>().cancel(None);
            }
        })
        .setup(|app| {
            use tauri::Manager;
            keyring::init()?;
            app.manage(network::Network::open(
                app.path().app_local_data_dir()?.join("network"),
            ));
            app.manage(workspace_edit::Workspace::new(
                app.path().app_local_data_dir()?.join("workspace_snapshots"),
            ));
            app.manage(db::Database::open(&app.path().app_data_dir()?)?);
            #[cfg(desktop)]
            let home = app.path().home_dir()?;
            #[cfg(mobile)]
            let home = app.path().app_local_data_dir()?;
            app.manage(mcp::McpStore::new(
                home.clone(),
                app.path().app_local_data_dir()?.join("mcp-backups"),
            ));
            app.manage(integrators::ToolStore::new(
                home,
                app.path().app_local_data_dir()?.join("backups"),
            ));
            #[cfg(desktop)]
            quick_ask::setup(app)?;
            #[cfg(windows)]
            companion::setup(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            keyring::astelume_primary_profile,
            workspace_edit::astelume_workspace_search,
            workspace_edit::astelume_workspace_apply_patch,
            workspace_edit::astelume_workspace_rollback,
            workspace_edit::astelume_workspace_snapshots,
            workspace_edit::astelume_workspace_run_check,
            workspace_edit::astelume_workspace_cancel_check,
            desktop::astelume_download_update,
            desktop::astelume_launch_installer,
            hub_sync::astelume_sync_token,
            hub_sync::astelume_sync_vault,
            webpage::astelume_webpage,
            folders::astelume_folder_mount,
            folders::astelume_folder_read,
            folders::astelume_folder_release,
            mcp::astelume_mcp_tools,
            mcp::astelume_mcp_allow,
            mcp::astelume_mcp_call,
            mcp::astelume_mcp_decide,
            companion::astelume_companion_settings,
            keyring::astelume_extra_profile,
            db::astelume_kb_list,
            db::astelume_kb_save,
            db::astelume_kb_delete,
            db::astelume_db_scopes,
            keyring::astelume_secret_get,
            keyring::astelume_secret_set,
            keyring::astelume_secret_delete,
            db::astelume_db_list_conversations,
            db::astelume_db_summaries,
            db::astelume_db_count,
            db::astelume_db_get,
            db::astelume_db_apply,
            db::astelume_db_jobs,
            db::astelume_db_save_job,
            db::astelume_db_remove_job,
            db::astelume_db_delete_conversation,
            integrators::astelume_tools_scan,
            integrators::astelume_tools_apply,
            integrators::astelume_tools_list_backups,
            integrators::astelume_tools_rollback,
            probe::astelume_probe_gateway,
            xboard::astelume_xboard_plan,
            xboard::astelume_xboard_forget,
            xboard::astelume_xboard_sync_status,
            xboard::astelume_xboard_sync_with_code,
            network::astelume_network_status,
            network::astelume_network_capabilities,
            network::astelume_network_sync,
            network::astelume_network_landing,
            network::astelume_network_install,
            network::astelume_network_apply,
            network::astelume_network_manage,
            network::astelume_network_route,
            network::astelume_network_diagnose,
            remote::astelume_remote_hosts,
            remote::astelume_remote_pair,
            remote::astelume_remote_forget,
            remote::astelume_remote_overview,
            remote::astelume_remote_submit,
            remote::astelume_remote_cancel,
            remote::astelume_remote_reconcile,
            remote::astelume_remote_decide,
            remote::astelume_remote_revoke,
            remote::astelume_remote_watch,
            remote::astelume_remote_unwatch,
            mcp::astelume_mcp_scan,
            mcp::astelume_mcp_apply,
            mcp::astelume_mcp_probe,
            mcp::astelume_mcp_rollback,
            mcp::astelume_mcp_snapshot,
            desktop::astelume_tray_settings,
            desktop::astelume_check_update,
            desktop::astelume_open_citation,
            quick::astelume_quick_status,
            quick::astelume_quick_stream,
            quick::astelume_quick_cancel,
            quick::astelume_quick_transfer,
        ])
        .build(tauri::generate_context!())
        .expect("Failed to start Astelume")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                use tauri::{Emitter, Manager};
                let state = app.state::<xboard::sync::SyncState>();
                if state.accept(urls.iter().map(|url| url.as_str().into())) {
                    let _ = app.emit_to("main", "astelume://sync-ready", ());
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                let _ = app.state::<network::Network>().shutdown();
            }
        });
}

#[cfg(test)]
mod acl_tests {
    #[test]
    fn generated_acl_matches_each_main_and_quick_command() {
        for name in ["main", "quick-ask"] {
            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
            let path = root.join("capabilities").join(format!("{name}.json"));
            let acl: serde_json::Value =
                serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            for id in acl["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|p| p.as_str())
                .filter(|p| p.starts_with("allow-astelume-"))
            {
                let command = id.trim_start_matches("allow-").replace('-', "_");
                let path = root
                    .join("permissions/autogenerated")
                    .join(format!("{command}.toml"));
                let rules = std::fs::read_to_string(path).unwrap();
                assert!(rules.contains(&format!("identifier = \"{id}\"")));
                assert!(rules.contains(&format!("commands.allow = [\"{command}\"]")));
                assert!(rules.contains(&format!("commands.deny = [\"{command}\"]")));
                assert_eq!(command.starts_with("astelume_quick_"), name == "quick-ask");
            }
        }
    }
    #[test]
    fn quick_window_is_local_and_has_only_four_scoped_commands() {
        use serde_json::{json, Value};
        let quick: Value =
            serde_json::from_str(include_str!("../capabilities/quick-ask.json")).unwrap();
        let main: Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        assert_eq!(quick["windows"], json!(["quick-ask"]));
        assert_eq!(main["windows"], json!(["main"]));
        for acl in [&quick, &main] {
            assert!(acl.get("remote").is_none());
            assert!(acl.get("webviews").is_none());
        }
        assert_eq!(
            quick["permissions"],
            json!([
                "allow-astelume-quick-status",
                "allow-astelume-quick-stream",
                "allow-astelume-quick-cancel",
                "allow-astelume-quick-transfer"
            ])
        );
        assert!(include_str!("../build.rs").contains("AppManifest::new()"));
        assert!(!main["permissions"].to_string().contains("quick-"));
    }
}
