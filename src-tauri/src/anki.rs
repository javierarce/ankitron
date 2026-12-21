use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

const ANKICONNECT_URL: &str = "http://127.0.0.1:8765";

#[derive(Default)]
struct Lifecycle {
    owned: Option<OwnedAnki>,
    shutdown: Option<Shutdown>,
    active: usize,
}

#[derive(Default)]
pub struct AnkiState {
    launch: tokio::sync::Mutex<()>,
    lifecycle: Mutex<Lifecycle>,
    drained: Condvar,
}

pub struct Request<'a>(&'a AnkiState);

impl Drop for Request<'_> {
    fn drop(&mut self) {
        let mut state = self.0.lifecycle.lock().unwrap();
        state.active -= 1;
        if state.active == 0 {
            self.0.drained.notify_all();
        }
    }
}

impl AnkiState {
    pub fn request(&self) -> Result<Request<'_>, String> {
        let mut state = self.lifecycle.lock().unwrap();
        if state.shutdown.is_some() {
            return Err("Anki is shutting down".into());
        }
        state.active += 1;
        Ok(Request(self))
    }

    pub fn owns_listener(&self, listener: &str) -> bool {
        let mut state = self.lifecycle.lock().unwrap();
        state.shutdown.is_none()
            && state.owned.as_mut().is_some_and(|owned| {
                listener.trim() == owned.pid.to_string()
                    && matches!(owned.watchdog.try_wait(), Ok(None))
            })
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Shutdown {
    Exit,
    Update,
}

// The watchdog is Anki's actual parent. Closing its stdin (including when
// Ankitron crashes) requests shutdown. Only the parent ever signals Anki,
// while holding its unreaped Child. A stale PID can never confer ownership.
struct OwnedAnki {
    watchdog: Child,
    pid: u32,
}

impl OwnedAnki {
    fn start() -> std::io::Result<Self> {
        let mut watchdog = Command::new(std::env::current_exe()?)
            .arg("--anki-watchdog")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let mut line = String::new();
        let mut reader = BufReader::new(watchdog.stdout.take().unwrap());
        if reader.read_line(&mut line).is_ok() {
            if let Ok(pid) = line.trim().parse() {
                return Ok(Self { watchdog, pid });
            }
        }
        let _ = watchdog.wait();
        Err(std::io::Error::other("Could not launch Anki"))
    }
}

fn stop_child(child: &mut Child) {
    if !matches!(child.try_wait(), Ok(None)) {
        return;
    }
    let _ = Command::new("/bin/kill")
        .arg(child.id().to_string())
        .status();
    for _ in 0..40 {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn port_in_use() -> bool {
    // Even an unresponsive listener is borrowed. Never launch over it.
    !matches!(std::net::TcpStream::connect_timeout(
        &([127, 0, 0, 1], 8765).into(), Duration::from_millis(250)
    ), Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused)
}

pub fn watchdog() -> std::io::Result<()> {
    let dir = dirs::cache_dir()
        .ok_or_else(|| std::io::Error::other("No cache directory"))?
        .join("Ankitron");
    std::fs::create_dir_all(&dir)?;
    let lock = std::fs::File::create(dir.join("launch.lock"))?;
    lock.try_lock()?;
    if port_in_use() {
        return Ok(());
    }
    let exe = find_anki_executable().ok_or_else(|| std::io::Error::other("Missing Anki"))?;
    let mut child = Command::new(exe)
        .env("QT_QPA_PLATFORM", "offscreen")
        .env(
            "QTWEBENGINE_CHROMIUM_FLAGS",
            "--disable-gpu --disable-gpu-compositing --disable-software-rasterizer",
        )
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .stdin(Stdio::null())
        .spawn()?;
    if writeln!(std::io::stdout(), "{}", child.id()).is_ok() {
        supervise(&mut child, std::io::stdin());
    } else {
        stop_child(&mut child);
    }
    Ok(())
}

fn supervise(child: &mut Child, mut parent: impl Read + Send + 'static) {
    let (closed, rx) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        let _ = parent.read(&mut [0]);
        drop(closed);
    });
    while matches!(
        rx.recv_timeout(Duration::from_millis(250)),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout)
    ) {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
    }
    stop_child(child);
}

pub fn client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("local HTTP client")
    })
}

/// Whether the Anki desktop app is installed where we can launch it. Lets the
/// startup check tell "Anki isn't installed" apart from "Anki is installed but
/// AnkiConnect (the add-on we talk to) isn't" — two failures that both look
/// like a dead port 8765 but need very different guidance.
pub fn is_anki_installed() -> bool {
    find_anki_executable().is_some()
}

/// Check if AnkiConnect is responding on port 8765.
pub async fn is_ankiconnect_up() -> bool {
    let body = serde_json::json!({
        "action": "version",
        "version": 6
    });

    match client()
        .post(ANKICONNECT_URL)
        .timeout(Duration::from_millis(500))
        .json(&body)
        .send()
        .await
    {
        Ok(resp) => {
            if !resp.status().is_success() {
                return false;
            }
            match resp.json::<serde_json::Value>().await {
                Ok(data) => data["result"].is_number(),
                Err(_) => false,
            }
        }
        Err(_) => false,
    }
}

// Anki 26.11 bundles its Python packages again. The 25.09 launcher can
// leave a working but stale venv behind when the .app is replaced. Prefer
// the self-contained app, but keep using the venv for launcher installs.
#[cfg(target_os = "macos")]
fn mac_anki_executable(contents: &std::path::Path, venv: PathBuf) -> Option<PathBuf> {
    let bundled = contents.join("MacOS/Anki");
    let legacy = contents.join("MacOS/anki");
    if bundled.is_file() && contents.join("Resources/app_packages/aqt").is_dir() {
        return Some(bundled);
    }
    [venv, bundled, legacy].into_iter().find(|p| p.is_file())
}

fn find_anki_executable() -> Option<String> {
    let home = dirs::home_dir()?;

    #[cfg(target_os = "macos")]
    {
        if let Some(path) = mac_anki_executable(
            std::path::Path::new("/Applications/Anki.app/Contents"),
            home.join("Library/Application Support/AnkiProgramFiles/.venv/bin/anki"),
        ) {
            return Some(path.to_string_lossy().into_owned());
        }
    }

    #[cfg(target_os = "linux")]
    {
        let venv = home.join(".local/share/AnkiProgramFiles/.venv/bin/anki");
        if venv.exists() {
            return Some(venv.to_string_lossy().into_owned());
        }
        // Fallback: resolve `anki` on PATH. This must reflect a *real* install:
        // a bare Some("anki") would make is_anki_installed() always true on
        // Linux, so a user with no Anki would skip the "install Anki" screen and
        // be shown the "install the add-on" one instead.
        return resolve_on_path("anki");
    }

    None
}

/// Find an executable by name on `$PATH`, returning its full path if one exists.
/// Used on Linux, where Anki has no fixed install location outside the managed
/// venv, so a real install is detected by its presence on PATH.
#[cfg(target_os = "linux")]
fn resolve_on_path(name: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    None
}

// Called only on a blocking worker. Normal exit and update share the same
// shutdown gate. A failed relaunch can reopen it only for an update.
pub fn stop_spawned_anki(state: &AnkiState, reason: Shutdown) -> Result<(), String> {
    let mut life = state.lifecycle.lock().unwrap();
    if life.shutdown == Some(Shutdown::Exit) {
        return Ok(());
    }
    life.shutdown = Some(reason);
    if life.owned.is_none() {
        return Ok(()); // A borrowed Anki will keep serving its own requests.
    }

    let (mut life, timeout) = state
        .drained
        .wait_timeout_while(life, Duration::from_secs(5), |life| life.active > 0)
        .unwrap();
    if timeout.timed_out() && life.shutdown == Some(Shutdown::Update) {
        life.shutdown = None;
        return Err("Anki is still busy. Restart Ankitron after it finishes.".into());
    }
    if let Some(mut owned) = life.owned.take() {
        // EOF asks the supervisor to terminate and reap its actual child.
        // Never block the event loop or wait indefinitely for the supervisor.
        drop(owned.watchdog.stdin.take());
        for _ in 0..55 {
            if matches!(owned.watchdog.try_wait(), Ok(Some(_))) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        // Keep ownership if a slow watchdog is still running. A retry must
        // never launch a second instance over it.
        life.owned = Some(owned);
        return Err("Anki is still shutting down. Restart Ankitron manually.".into());
    }
    Ok(())
}

pub fn resume_after_update(state: &AnkiState) -> bool {
    let mut life = state.lifecycle.lock().unwrap();
    if life.shutdown == Some(Shutdown::Update) {
        life.shutdown = None;
    }
    life.shutdown.is_none()
}

impl Lifecycle {
    fn ensure_child(&mut self, start: impl FnOnce() -> std::io::Result<OwnedAnki>) {
        if self.shutdown.is_some() {
            return;
        }
        if let Some(owned) = &mut self.owned {
            if !matches!(owned.watchdog.try_wait(), Ok(Some(_))) {
                return;
            }
        }
        self.owned = start().ok();
    }
}

pub async fn ensure_anki_running(state: &std::sync::Arc<AnkiState>) -> bool {
    let _launch = state.launch.lock().await;
    if state.lifecycle.lock().unwrap().shutdown.is_some() {
        return false;
    }
    if is_ankiconnect_up().await {
        return true;
    }
    if !is_anki_installed() {
        return false;
    }
    let shared = state.clone();
    if tokio::task::spawn_blocking(move || {
        shared
            .lifecycle
            .lock()
            .unwrap()
            .ensure_child(OwnedAnki::start);
    })
    .await
    .is_err()
    {
        return false;
    }

    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if state.lifecycle.lock().unwrap().shutdown.is_some() {
            return false;
        }
        if is_ankiconnect_up().await {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_prefers_self_contained_anki_but_skips_the_launcher() {
        let root = std::env::temp_dir().join(format!("ankitron-test-{}", std::process::id()));
        let bundled = root.join("MacOS/Anki");
        let venv = root.join("venv");
        std::fs::create_dir_all(root.join("MacOS")).unwrap();
        std::fs::write(&bundled, "").unwrap();
        std::fs::write(&venv, "").unwrap();
        assert_eq!(mac_anki_executable(&root, venv.clone()), Some(venv.clone()));

        std::fs::create_dir_all(root.join("Resources/app_packages/aqt")).unwrap();
        assert_eq!(mac_anki_executable(&root, venv), Some(bundled));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn eof_reaps_only_the_supervised_child() {
        let mut child = Command::new("sleep").arg("30").spawn().unwrap();
        supervise(&mut child, std::io::empty());
        assert!(child.try_wait().unwrap().is_some());
        stop_child(&mut child);
    }

    #[test]
    fn slow_child_is_retained_and_shutdown_is_final() {
        let state = AnkiState::default();
        let watchdog = Command::new("cat").stdin(Stdio::piped()).spawn().unwrap();
        state.lifecycle.lock().unwrap().owned = Some(OwnedAnki { watchdog, pid: 123 });
        state
            .lifecycle
            .lock()
            .unwrap()
            .ensure_child(|| panic!("duplicate launch"));
        assert!(!state.owns_listener("123\n456"));
        assert!(state.owns_listener("123"));
        stop_spawned_anki(&state, Shutdown::Exit).unwrap();
        state
            .lifecycle
            .lock()
            .unwrap()
            .ensure_child(|| panic!("launch during exit"));
        assert!(state.request().is_err());
        assert!(!state.owns_listener("123"));
    }

    #[test]
    fn borrowed_anki_skips_drain_and_failed_update_can_recover() {
        let state = AnkiState::default();
        let _still_active = state.request().unwrap();
        stop_spawned_anki(&state, Shutdown::Update).unwrap();
        assert!(state.request().is_err());
        assert!(resume_after_update(&state));
        assert!(state.request().is_ok());
        stop_spawned_anki(&state, Shutdown::Exit).unwrap();
        assert!(!resume_after_update(&state));
        assert!(state.request().is_err());
    }

    #[test]
    fn shutdown_waits_for_active_requests() {
        let state = AnkiState::default();
        let watchdog = Command::new("cat").stdin(Stdio::piped()).spawn().unwrap();
        state.lifecycle.lock().unwrap().owned = Some(OwnedAnki { watchdog, pid: 123 });
        let request = state.request().unwrap();
        std::thread::scope(|scope| {
            let stop = scope.spawn(|| stop_spawned_anki(&state, Shutdown::Exit).unwrap());
            while state.lifecycle.lock().unwrap().shutdown.is_none() {
                std::thread::yield_now();
            }
            assert!(!stop.is_finished());
            drop(request);
            stop.join().unwrap();
        });
    }
}
