//! Optional app password that locks the window: at startup, after a period
//! without input, and when the screen locks. Only an Argon2id hash of the
//! password is kept, in `app-lock.json` in the app data folder. It is local to
//! this device and never synced.
//!
//! The lock covers the window; it does not encrypt anything. Open sessions keep
//! running behind it.

use crate::commands::backup_key;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use tauri::{Emitter, Manager};

const FILE: &str = "app-lock.json";
const DEFAULT_TIMEOUT_MINUTES: u32 = 15;
/// One day; 0 turns the idle timeout off.
const MAX_TIMEOUT_MINUTES: u32 = 24 * 60;
const MAX_PASSWORD_LEN: usize = 1024;
/// Wrong passwords allowed before each further attempt is delayed.
const FREE_ATTEMPTS: u32 = 5;
const MAX_DELAY_SECONDS: u64 = 30;

pub const WRONG_PASSWORD: &str = "APP_LOCK_WRONG_PASSWORD";
const NOT_ENABLED: &str = "APP_LOCK_NOT_ENABLED";
const INVALID: &str = "APP_LOCK_INVALID";
const STORAGE: &str = "APP_LOCK_STORAGE";
/// Sent to every window when the lock or its settings change.
const EVENT: &str = "app-lock-changed";

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stored {
    salt: String,
    hash: String,
    timeout_minutes: u32,
    lock_on_screen_lock: bool,
}

#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LockStatus {
    enabled: bool,
    locked: bool,
    timeout_minutes: u32,
    lock_on_screen_lock: bool,
}

impl LockStatus {
    fn new(stored: Option<&Stored>, locked: bool) -> Self {
        match stored {
            Some(s) => Self {
                enabled: true,
                locked,
                timeout_minutes: s.timeout_minutes,
                lock_on_screen_lock: s.lock_on_screen_lock,
            },
            None => Self {
                enabled: false,
                locked: false,
                timeout_minutes: DEFAULT_TIMEOUT_MINUTES,
                lock_on_screen_lock: true,
            },
        }
    }
}

/// How long the user has been away, as far as this device can tell.
#[derive(Clone, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    /// Seconds since the last keyboard or mouse input anywhere on the
    /// desktop, when the system reports it.
    idle_seconds: Option<f64>,
    screen_locked: bool,
}

/// Shared by every window: whether the app is locked, and the wrong
/// passwords since the last right one, across all lock commands.
#[derive(Default)]
pub struct AppLockState {
    locked: AtomicBool,
    failures: AtomicU32,
}

impl AppLockState {
    fn locked(&self) -> bool {
        self.locked.load(Ordering::SeqCst)
    }
}

/// At startup: with a password set, the app starts locked. A lock file that
/// cannot be read also locks, rather than letting the window open.
pub fn init(app: &tauri::AppHandle) {
    let locked = path(app).map_or(true, |file| !matches!(read(&file), Ok(None)));
    app.state::<AppLockState>()
        .locked
        .store(locked, Ordering::SeqCst);
}

fn announce(app: &tauri::AppHandle, status: &LockStatus) {
    let _ = app.emit(EVENT, status);
}

fn path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join(FILE))
        .map_err(|_| STORAGE.to_string())
}

fn read(path: &Path) -> Result<Option<Stored>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|_| STORAGE.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(STORAGE.into()),
    }
}

fn write(path: &Path, stored: Option<&Stored>) -> Result<(), String> {
    let Some(stored) = stored else {
        return match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(STORAGE.into()),
            _ => Ok(()),
        };
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| STORAGE)?;
    }
    let temp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(stored).map_err(|_| STORAGE)?;
    {
        use std::io::Write;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp).map_err(|_| STORAGE)?;
        file.write_all(text.as_bytes()).map_err(|_| STORAGE)?;
        file.sync_all().map_err(|_| STORAGE)?;
    }
    std::fs::rename(&temp, path).map_err(|_| STORAGE.into())
}

fn check_password(password: &str) -> Result<(), String> {
    if password.is_empty() || password.len() > MAX_PASSWORD_LEN {
        return Err(INVALID.into());
    }
    Ok(())
}

fn check_timeout(minutes: u32) -> Result<(), String> {
    if minutes > MAX_TIMEOUT_MINUTES {
        return Err(INVALID.into());
    }
    Ok(())
}

fn hash(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    backup_key(password, salt)
}

fn seal(password: &str, timeout_minutes: u32, lock_on_screen_lock: bool) -> Result<Stored, String> {
    use rand::Rng;
    let mut salt = [0u8; 16];
    rand::rng().fill_bytes(&mut salt);
    Ok(Stored {
        salt: BASE64.encode(salt),
        hash: BASE64.encode(hash(password, &salt)?),
        timeout_minutes,
        lock_on_screen_lock,
    })
}

fn matches(stored: &Stored, password: &str) -> Result<bool, String> {
    let salt = BASE64.decode(&stored.salt).map_err(|_| STORAGE)?;
    let expected = BASE64.decode(&stored.hash).map_err(|_| STORAGE)?;
    let actual = hash(password, &salt)?;
    // Compare every byte, so the time taken says nothing about the hash.
    let differs = expected.len() != actual.len()
        || expected
            .iter()
            .zip(actual.iter())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            != 0;
    Ok(!differs)
}

/// The delay before the next attempt, after `failures` wrong passwords.
fn delay_after(failures: u32) -> std::time::Duration {
    if failures < FREE_ATTEMPTS {
        return std::time::Duration::ZERO;
    }
    let seconds = 1u64
        .checked_shl(failures - FREE_ATTEMPTS)
        .unwrap_or(u64::MAX)
        .min(MAX_DELAY_SECONDS);
    std::time::Duration::from_secs(seconds)
}

/// Check `password` against the stored hash, slowing down repeated guesses.
async fn verify(state: &AppLockState, stored: &Stored, password: String) -> Result<(), String> {
    let wait = delay_after(state.failures.load(Ordering::SeqCst));
    if !wait.is_zero() {
        tokio::time::sleep(wait).await;
    }
    let stored = stored.clone();
    let ok = tokio::task::spawn_blocking(move || matches(&stored, &password))
        .await
        .map_err(|_| STORAGE)??;
    if ok {
        state.failures.store(0, Ordering::SeqCst);
        Ok(())
    } else {
        state.failures.fetch_add(1, Ordering::SeqCst);
        Err(WRONG_PASSWORD.into())
    }
}

#[tauri::command]
pub async fn app_lock_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppLockState>,
) -> Result<LockStatus, String> {
    Ok(LockStatus::new(
        read(&path(&app)?)?.as_ref(),
        state.locked(),
    ))
}

/// Lock every window now. Does nothing without a password set.
#[tauri::command]
pub async fn app_lock_lock(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppLockState>,
) -> Result<LockStatus, String> {
    let stored = read(&path(&app)?)?;
    if stored.is_some() {
        state.locked.store(true, Ordering::SeqCst);
    }
    let status = LockStatus::new(stored.as_ref(), state.locked());
    announce(&app, &status);
    Ok(status)
}

/// Turn the lock on, or change its password. Changing it needs the current one.
#[tauri::command]
pub async fn app_lock_set_password(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppLockState>,
    current: Option<String>,
    next: String,
    timeout_minutes: u32,
    lock_on_screen_lock: bool,
) -> Result<LockStatus, String> {
    check_password(&next)?;
    check_timeout(timeout_minutes)?;
    let file = path(&app)?;
    if let Some(stored) = read(&file)? {
        verify(&state, &stored, current.unwrap_or_default()).await?;
    }
    let stored =
        tokio::task::spawn_blocking(move || seal(&next, timeout_minutes, lock_on_screen_lock))
            .await
            .map_err(|_| STORAGE)??;
    write(&file, Some(&stored))?;
    let status = LockStatus::new(Some(&stored), state.locked());
    announce(&app, &status);
    Ok(status)
}

/// Change when the window locks. The window is unlocked to get here, so no
/// password is asked for.
#[tauri::command]
pub async fn app_lock_set_options(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppLockState>,
    timeout_minutes: u32,
    lock_on_screen_lock: bool,
) -> Result<LockStatus, String> {
    check_timeout(timeout_minutes)?;
    let file = path(&app)?;
    let mut stored = read(&file)?.ok_or(NOT_ENABLED)?;
    stored.timeout_minutes = timeout_minutes;
    stored.lock_on_screen_lock = lock_on_screen_lock;
    write(&file, Some(&stored))?;
    let status = LockStatus::new(Some(&stored), state.locked());
    announce(&app, &status);
    Ok(status)
}

#[tauri::command]
pub async fn app_lock_disable(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppLockState>,
    current: String,
) -> Result<LockStatus, String> {
    let file = path(&app)?;
    let stored = read(&file)?.ok_or(NOT_ENABLED)?;
    verify(&state, &stored, current).await?;
    write(&file, None)?;
    state.locked.store(false, Ordering::SeqCst);
    let status = LockStatus::new(None, false);
    announce(&app, &status);
    Ok(status)
}

#[tauri::command]
pub async fn app_lock_unlock(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppLockState>,
    password: String,
) -> Result<LockStatus, String> {
    // With no password set there is nothing to unlock.
    let stored = read(&path(&app)?)?;
    if let Some(stored) = &stored {
        verify(&state, stored, password).await?;
    }
    state.locked.store(false, Ordering::SeqCst);
    let status = LockStatus::new(stored.as_ref(), false);
    announce(&app, &status);
    Ok(status)
}

#[tauri::command]
pub async fn app_lock_activity() -> Activity {
    let (idle_seconds, screen_locked) = platform::activity().await;
    Activity {
        idle_seconds,
        screen_locked,
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::string::CFString;

    /// `kCGEventSourceStateCombinedSessionState`
    const COMBINED_SESSION_STATE: i32 = 0;
    /// `kCGAnyInputEventType`
    const ANY_INPUT_EVENT: u32 = u32::MAX;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
        fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    }

    pub async fn activity() -> (Option<f64>, bool) {
        // SAFETY: plain C calls with constant arguments. The dictionary is
        // returned retained ("Copy"), and wrap_under_create_rule releases it.
        let idle = unsafe {
            CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, ANY_INPUT_EVENT)
        };
        let locked = unsafe {
            let raw = CGSessionCopyCurrentDictionary();
            if raw.is_null() {
                false
            } else {
                let session: CFDictionary<CFString, CFType> =
                    CFDictionary::wrap_under_create_rule(raw);
                session
                    .find(CFString::from_static_string("CGSSessionScreenIsLocked"))
                    .and_then(|value| value.downcast::<CFBoolean>())
                    .map(bool::from)
                    .unwrap_or(false)
            }
        };
        (idle.is_finite().then_some(idle.max(0.0)), locked)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use tokio::sync::OnceCell;

    static SESSION: OnceCell<Option<zbus::Connection>> = OnceCell::const_new();

    async fn call<T>(conn: &zbus::Connection, dest: &str, path: &str, method: &str) -> Option<T>
    where
        T: for<'d> serde::Deserialize<'d> + zbus::zvariant::Type,
    {
        let reply = conn
            .call_method(Some(dest), path, Some(dest), method, &())
            .await
            .ok()?;
        reply.body().deserialize::<T>().ok()
    }

    /// GNOME reports both through D-Bus; other desktops may offer only the
    /// freedesktop screen saver, or neither.
    pub async fn activity() -> (Option<f64>, bool) {
        let conn = SESSION
            .get_or_init(|| async { zbus::Connection::session().await.ok() })
            .await;
        let Some(conn) = conn else {
            return (None, false);
        };
        let idle = call::<u64>(
            conn,
            "org.gnome.Mutter.IdleMonitor",
            "/org/gnome/Mutter/IdleMonitor/Core",
            "GetIdletime",
        )
        .await
        .map(|ms| ms as f64 / 1000.0);
        let mut locked = false;
        for (dest, path) in [
            ("org.gnome.ScreenSaver", "/org/gnome/ScreenSaver"),
            (
                "org.freedesktop.ScreenSaver",
                "/org/freedesktop/ScreenSaver",
            ),
        ] {
            if let Some(active) = call::<bool>(conn, dest, path, "GetActive").await {
                locked = active;
                break;
            }
        }
        (idle, locked)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod platform {
    /// No system report: the window falls back to its own input events.
    pub async fn activity() -> (Option<f64>, bool) {
        (None, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_right_password_matches_and_only_a_hash_is_kept() {
        let stored = seal("correct horse", 5, true).unwrap();
        assert!(matches(&stored, "correct horse").unwrap());
        assert!(!matches(&stored, "correct hors").unwrap());
        assert!(!matches(&stored, "").unwrap());
        let text = serde_json::to_string(&stored).unwrap();
        assert!(!text.contains("correct horse"));
        // A fresh salt each time: the same password never stores the same hash.
        assert_ne!(seal("correct horse", 5, true).unwrap().hash, stored.hash);
    }

    #[test]
    fn the_file_round_trips_and_removing_it_turns_the_lock_off() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        assert_eq!(read(&file).unwrap(), None);
        let stored = seal("pw", 30, false).unwrap();
        write(&file, Some(&stored)).unwrap();
        assert_eq!(read(&file).unwrap(), Some(stored.clone()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let status = LockStatus::new(Some(&stored), true);
        assert!(
            status.enabled
                && status.locked
                && status.timeout_minutes == 30
                && !status.lock_on_screen_lock
        );
        write(&file, None).unwrap();
        write(&file, None).unwrap();
        assert_eq!(read(&file).unwrap(), None);
        assert!(
            !LockStatus::new(None, true).locked,
            "no password, nothing to lock"
        );
    }

    #[test]
    fn a_damaged_file_is_an_error_not_an_open_lock() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        std::fs::write(&file, "{not json").unwrap();
        assert_eq!(read(&file), Err(STORAGE.into()));
    }

    #[test]
    fn inputs_are_bounded() {
        assert!(check_password("").is_err());
        assert!(check_password(&"x".repeat(MAX_PASSWORD_LEN + 1)).is_err());
        assert!(check_password("ok").is_ok());
        assert!(check_timeout(0).is_ok());
        assert!(check_timeout(MAX_TIMEOUT_MINUTES).is_ok());
        assert!(check_timeout(MAX_TIMEOUT_MINUTES + 1).is_err());
    }

    #[test]
    fn repeated_wrong_passwords_are_slowed_down() {
        assert!(delay_after(0).is_zero());
        assert!(delay_after(FREE_ATTEMPTS - 1).is_zero());
        assert_eq!(delay_after(FREE_ATTEMPTS).as_secs(), 1);
        assert_eq!(delay_after(FREE_ATTEMPTS + 3).as_secs(), 8);
        assert_eq!(delay_after(FREE_ATTEMPTS + 40).as_secs(), MAX_DELAY_SECONDS);
        assert_eq!(delay_after(u32::MAX).as_secs(), MAX_DELAY_SECONDS);
    }

    #[tokio::test]
    async fn a_right_password_clears_the_count_of_wrong_ones() {
        let state = AppLockState::default();
        let stored = seal("pw", 5, true).unwrap();
        for _ in 0..3 {
            assert_eq!(
                verify(&state, &stored, "nope".into()).await,
                Err(WRONG_PASSWORD.into())
            );
        }
        assert_eq!(state.failures.load(Ordering::SeqCst), 3);
        verify(&state, &stored, "pw".into()).await.unwrap();
        assert_eq!(state.failures.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn the_platform_reports_without_failing() {
        let activity = app_lock_activity().await;
        if let Some(idle) = activity.idle_seconds {
            assert!(idle >= 0.0);
        }
    }
}
