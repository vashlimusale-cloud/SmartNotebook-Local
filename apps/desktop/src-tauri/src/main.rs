#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{Manager, RunEvent, State};

const DEFAULT_PORT: u16 = 4321;

struct HostSupervisor {
    child: Mutex<Option<Child>>,
    port: u16,
    server_script: Mutex<Option<PathBuf>>,
    data_dir: Mutex<Option<PathBuf>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostInfo {
    pub port: u16,
    pub running: bool,
    pub health_url: String,
    pub data_dir: String,
}

fn is_port_listening(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn resolve_server_script() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    // Workspace dev path (when launched from apps/desktop or repo root)
    candidates.push(PathBuf::from("dist-server/index.js"));
    candidates.push(PathBuf::from("apps/desktop/dist-server/index.js"));
    candidates.push(PathBuf::from("../dist-server/index.js"));

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("dist-server").join("index.js"));
            candidates.push(dir.join("resources").join("dist-server").join("index.js"));
            if let Some(parent) = dir.parent() {
                candidates.push(parent.join("dist-server").join("index.js"));
            }
        }
    }

    candidates.into_iter().find(|p| p.exists())
}

fn spawn_host_process(server_script: &PathBuf, data_dir: &PathBuf, port: u16) -> Result<Child, String> {
    let mut cmd = Command::new("node");
    cmd.arg(server_script)
        .env("PORT", port.to_string())
        .env("SMARTNOTEBOOK_DATA_DIR", data_dir)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to spawn SmartNotebook host server via node: {e}"))
}

fn stop_child(supervisor: &HostSupervisor) {
    if let Ok(mut guard) = supervisor.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
fn get_host_info(supervisor: State<'_, HostSupervisor>) -> HostInfo {
    let running = is_port_listening(supervisor.port);
    let data_dir = supervisor
        .data_dir
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|p| p.display().to_string()))
        .unwrap_or_default();
    HostInfo {
        port: supervisor.port,
        running,
        health_url: format!("http://127.0.0.1:{}/api/health", supervisor.port),
        data_dir,
    }
}

#[tauri::command]
fn restart_host(supervisor: State<'_, HostSupervisor>) -> Result<HostInfo, String> {
    stop_child(&supervisor);
    let script = supervisor
        .server_script
        .lock()
        .map_err(|_| "Mutex poisoned")?
        .clone()
        .ok_or_else(|| "dist-server/index.js not found. Run `pnpm build` first.".to_string())?;
    let data_dir = supervisor
        .data_dir
        .lock()
        .map_err(|_| "Mutex poisoned")?
        .clone()
        .ok_or_else(|| "Data directory not configured".to_string())?;

    let child = spawn_host_process(&script, &data_dir, supervisor.port)?;
    *supervisor.child.lock().map_err(|_| "Mutex poisoned")? = Some(child);
    Ok(get_host_info(supervisor))
}

fn main() {
    let data_dir_override = std::env::var("SMARTNOTEBOOK_DATA_DIR").ok().map(PathBuf::from);
    let supervisor = HostSupervisor {
        child: Mutex::new(None),
        port: DEFAULT_PORT,
        server_script: Mutex::new(resolve_server_script()),
        data_dir: Mutex::new(data_dir_override),
    };

    tauri::Builder::default()
        .manage(supervisor)
        .setup(|app| {
            let state = app.state::<HostSupervisor>();
            let resolved_data_dir = state
                .data_dir
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .or_else(|| app.path().app_data_dir().ok())
                .unwrap_or_else(|| PathBuf::from(".smartnotebook-data"));

            let _ = std::fs::create_dir_all(&resolved_data_dir);
            if let Ok(mut g) = state.data_dir.lock() {
                *g = Some(resolved_data_dir.clone());
            }

            // Only spawn a supervised host if port 4321 isn't already running
            if !is_port_listening(state.port) {
                if let Some(script) = state.server_script.lock().ok().and_then(|g| g.clone()) {
                    match spawn_host_process(&script, &resolved_data_dir, state.port) {
                        Ok(child) => {
                            if let Ok(mut g) = state.child.lock() {
                                *g = Some(child);
                            }
                            for _ in 0..20 {
                                if is_port_listening(state.port) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(150));
                            }
                        }
                        Err(err) => {
                            eprintln!("[tauri] {err}");
                        }
                    }
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_host_info, restart_host])
        .build(tauri::generate_context!())
        .expect("error while building SmartNotebook Tauri application")
        .run(|app_handle, event| {
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                let state = app_handle.state::<HostSupervisor>();
                stop_child(&state);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_unreachable_ephemeral_port() {
        // Port 1 is closed for normal local listeners
        assert!(!is_port_listening(1));
    }

    #[test]
    fn formats_host_info_deterministically() {
        let info = HostInfo {
            port: DEFAULT_PORT,
            running: true,
            health_url: format!("http://127.0.0.1:{}/api/health", DEFAULT_PORT),
            data_dir: "C:\\data".to_string(),
        };
        assert_eq!(info.port, 4321);
        assert!(info.running);
        assert!(info.health_url.ends_with("/api/health"));
    }
}
