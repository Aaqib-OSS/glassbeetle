//! Management and lifecycle of the `@glassbeetle/api` Tauri sidecar.
//!
//! Spawns the self-contained API binary on application launch, monitors its
//! health on port 3000, detects port conflicts, and cleanly stops the child
//! process when the window or application closes.

use std::env;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
// Only the unix arm of `SidecarManager::stop` waits on a clock.
#[cfg(unix)]
use std::time::Instant;

#[cfg(unix)]
extern "C" {
    fn kill(pid: i32, sig: i32) -> i32;
}

/// The default port the NestJS API listens on.
pub const DEFAULT_PORT: u16 = 3000;

/// Checks whether a TCP port is currently in use on loopback.
pub fn is_port_in_use(port: u16) -> bool {
    match TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => {
            drop(listener);
            false
        }
        Err(err) => err.kind() == std::io::ErrorKind::AddrInUse,
    }
}

/// What is listening on the API port before the shell starts its sidecar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortState {
    /// Nothing is listening; the sidecar can be started.
    Free,
    /// A Glassbeetle API already answers the health check on the port.
    GlassbeetleApi,
    /// Something else holds the port.
    OtherProcess,
}

/// Checks the API port and, when it is taken, whether a Glassbeetle API holds it.
pub fn port_state(port: u16) -> PortState {
    if !is_port_in_use(port) {
        PortState::Free
    } else if probe_health(port) {
        PortState::GlassbeetleApi
    } else {
        PortState::OtherProcess
    }
}

/// Sends a minimal HTTP probe to the API health endpoint.
///
/// Returns `true` if the server responds with HTTP 200 OK.
pub fn probe_health(port: u16) -> bool {
    let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) else {
        return false;
    };

    stream
        .set_read_timeout(Some(Duration::from_millis(600)))
        .ok();
    stream
        .set_write_timeout(Some(Duration::from_millis(600)))
        .ok();

    let req = format!(
        "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut buf = [0u8; 256];
    if let Ok(n) = stream.read(&mut buf) {
        let resp = String::from_utf8_lossy(&buf[..n]);
        resp.contains("200 OK") || resp.contains("\"status\":\"ok\"")
    } else {
        false
    }
}

/// Resolves the target triple for the current host platform.
fn current_target_triple() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "aarch64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(not(any(
        all(
            target_os = "macos",
            any(target_arch = "aarch64", target_arch = "x86_64")
        ),
        all(
            target_os = "linux",
            any(target_arch = "aarch64", target_arch = "x86_64")
        ),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    {
        "unknown"
    }
}

/// Locates the `glassbeetle-api` binary on disk.
///
/// Checks:
/// 1. Alongside the current executable (packaged application layout).
/// 2. In `apps/desktop/src-tauri/binaries/` with the target-triple suffix (dev / build layout).
/// 3. Relative to the current working directory.
pub fn find_sidecar_binary() -> Result<PathBuf, String> {
    let binary_name = if cfg!(windows) {
        "glassbeetle-api.exe"
    } else {
        "glassbeetle-api"
    };

    let triple_binary_name = if cfg!(windows) {
        format!("glassbeetle-api-{}.exe", current_target_triple())
    } else {
        format!("glassbeetle-api-{}", current_target_triple())
    };

    // 1. Packaged location: next to the main executable
    if let Ok(current_exe) = env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            let candidate = parent.join(binary_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
            let candidate_triple = parent.join(&triple_binary_name);
            if candidate_triple.is_file() {
                return Ok(candidate_triple);
            }
        }
    }

    // 2. Relative to working directory or repository roots
    let candidates = [
        PathBuf::from("binaries").join(&triple_binary_name),
        PathBuf::from("apps/desktop/src-tauri/binaries").join(&triple_binary_name),
        PathBuf::from("../binaries").join(&triple_binary_name),
        PathBuf::from("../../desktop/src-tauri/binaries").join(&triple_binary_name),
        PathBuf::from(binary_name),
    ];

    for candidate in &candidates {
        if candidate.is_file() {
            if let Ok(abs) = candidate.canonicalize() {
                return Ok(abs);
            }
            return Ok(candidate.clone());
        }
    }

    // The person running a packaged app cannot build anything, so the message
    // they see talks about the installation. The build steps stay in the log.
    log::error!(
        "Sidecar binary '{triple_binary_name}' was not found. \
         Run `npm run build:sidecar` or `npm run build:desktop` to compile it."
    );
    Err(
        "A part of Glassbeetle is missing, so the installation looks damaged. \
         Reinstall Glassbeetle and try again."
            .to_string(),
    )
}

/// Manages the running sidecar process and guarantees cleanup on shutdown.
pub struct SidecarManager {
    child: Mutex<Option<Child>>,
    stopped: AtomicBool,
}

impl SidecarManager {
    /// Launches the sidecar binary and forwards logs.
    pub fn start(port: u16) -> Result<Self, String> {
        let binary_path = find_sidecar_binary()?;
        log::info!("Launching API sidecar from: {:?}", binary_path);

        let mut cmd = Command::new(&binary_path);
        cmd.env("PORT", port.to_string());
        cmd.env("NODE_ENV", "production");
        cmd.env("GLASSBEETLE_SIDECAR", "1");
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Failed to execute sidecar binary at {binary_path:?}: {err}"))?;

        // Forward stdout to logs
        if let Some(stdout) = child.stdout.take() {
            thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    log::info!("[API] {line}");
                }
            });
        }

        // Forward stderr to logs
        if let Some(stderr) = child.stderr.take() {
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    log::warn!("[API] {line}");
                }
            });
        }

        Ok(Self {
            child: Mutex::new(Some(child)),
            stopped: AtomicBool::new(false),
        })
    }

    /// Stops the sidecar child process cleanly.
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }

        let mut lock = match self.child.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };

        let Some(mut child) = lock.take() else {
            return;
        };

        log::info!("Terminating API sidecar process (pid: {})...", child.id());

        #[cfg(unix)]
        {
            let pid = child.id() as i32;
            unsafe {
                kill(pid, 15); // SIGTERM
            }

            // Wait up to 3 seconds for graceful shutdown
            let start = Instant::now();
            let mut exited = false;
            while start.elapsed() < Duration::from_secs(3) {
                if let Ok(Some(_)) = child.try_wait() {
                    exited = true;
                    break;
                }
                thread::sleep(Duration::from_millis(100));
            }

            if !exited {
                log::warn!("Sidecar did not exit after 3s; killing with SIGKILL");
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        #[cfg(not(unix))]
        {
            let _ = child.kill();
            let _ = child.wait();
        }

        log::info!("API sidecar stopped.");
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_port_and_target_triple_are_configured() {
        assert_eq!(DEFAULT_PORT, 3000);
        let triple = current_target_triple();
        assert!(!triple.is_empty());
        assert_ne!(triple, "unknown");
    }

    #[test]
    fn stop_is_idempotent_without_a_child_process() {
        let manager = SidecarManager {
            child: Mutex::new(None),
            stopped: AtomicBool::new(false),
        };
        manager.stop();
        assert!(manager.stopped.load(Ordering::SeqCst));
        manager.stop();
        assert!(manager.stopped.load(Ordering::SeqCst));
    }

    #[test]
    fn port_and_health_probe_behave_correctly_on_loopback() {
        let listener = match TcpListener::bind(("127.0.0.1", 0)) {
            Ok(listener) => listener,
            // Restricted sandboxes may forbid loopback binds.
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => return,
            Err(err) => panic!("unexpected bind error: {err}"),
        };
        let port = listener.local_addr().unwrap().port();
        assert!(is_port_in_use(port));

        // Verify loopback connect is permitted in this environment before running
        // the TCP health probe test (restricted sandboxes forbid outbound connect).
        let can_connect = match TcpStream::connect(("127.0.0.1", port)) {
            Ok(stream) => {
                drop(stream);
                if let Ok((s, _)) = listener.accept() {
                    drop(s);
                }
                true
            }
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => false,
            Err(err) => panic!("unexpected connect error: {err}"),
        };

        if can_connect {
            let server = thread::spawn(move || {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut req = [0u8; 256];
                    let _ = stream.read(&mut req);
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"status\":\"ok\"}",
                    );
                }
            });

            assert!(probe_health(port));
            let _ = server.join();
        } else {
            drop(listener);
        }

        assert!(!is_port_in_use(port));
        assert!(!probe_health(port));
        assert_eq!(port_state(port), PortState::Free);
    }

    #[test]
    fn port_state_tells_a_running_glassbeetle_api_from_another_program() {
        let listener = match TcpListener::bind(("127.0.0.1", 0)) {
            Ok(listener) => listener,
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => return,
            Err(err) => panic!("unexpected bind error: {err}"),
        };
        let port = listener.local_addr().unwrap().port();

        // A program that holds the port but never answers the health request.
        match TcpStream::connect(("127.0.0.1", port)) {
            Ok(stream) => {
                drop(stream);
                // Take that connection off the queue so the next accept is the probe's.
                listener.set_nonblocking(true).unwrap();
                if let Ok((queued, _)) = listener.accept() {
                    drop(queued);
                }
                listener.set_nonblocking(false).unwrap();
            }
            // Restricted sandboxes may forbid loopback connects.
            Err(_) => return,
        }
        assert_eq!(port_state(port), PortState::OtherProcess);

        // The probe above left its connection in the queue; drop it so the
        // server below answers the next probe and not this stale connection.
        listener.set_nonblocking(true).unwrap();
        while let Ok((queued, _)) = listener.accept() {
            drop(queued);
        }
        listener.set_nonblocking(false).unwrap();

        // A Glassbeetle API answering its health check.
        let server = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 256];
                let _ = stream.read(&mut req);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"status\":\"ok\",\"service\":\"glassbeetle-api\"}",
                );
            }
        });
        assert_eq!(port_state(port), PortState::GlassbeetleApi);
        let _ = server.join();
    }

    #[test]
    fn missing_sidecar_message_does_not_mention_npm() {
        // Only meaningful when no sidecar binary is present next to the test binary.
        if let Err(message) = find_sidecar_binary() {
            assert!(!message.contains("npm"), "{message}");
            assert!(message.contains("Reinstall"), "{message}");
        }
    }
}
