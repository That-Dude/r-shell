//! Web connection tabs.
//!
//! Each Web tab is a native child webview placed inside the main window over
//! the tab's content area (not an iframe: many sites refuse to be framed).
//! The frontend owns the layout — `WebViewer` reports the tab's rectangle and
//! visibility, and these commands move, show and hide the native view to
//! match. Pages loaded here are remote origins, so the main window's
//! capability (which has no `remote` block) grants them no IPC access.
//!
//! Cookie storage is separate per saved connection, so logins on one Web
//! connection never leak into another:
//! - macOS 14+: a `WKWebsiteDataStore` keyed by a hash of the connection id.
//! - Windows / Linux: a data directory per connection under the app data dir.
//! - Older macOS (no custom data stores) and unsaved connections: an
//!   in-memory (incognito) store, so separation still holds; the frontend is
//!   told that logins will not be remembered.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
#[cfg(not(target_os = "macos"))]
use std::path::PathBuf;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, State, Url, WebviewUrl,
};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

const LABEL_PREFIX: &str = "web-";
/// Event emitted to the main window when a web tab's page changes.
pub const STATE_EVENT: &str = "web-tab-state";

struct WebTabEntry {
    label: String,
    profile_id: Option<String>,
    persistent_cookies: bool,
}

/// Open web tabs, keyed by tab id.
#[derive(Default)]
pub struct WebTabs {
    tabs: Mutex<HashMap<String, WebTabEntry>>,
}

/// A rectangle in logical (CSS) pixels relative to the window's client area.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct WebBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl WebBounds {
    fn rect(self) -> Rect {
        Rect {
            position: LogicalPosition::new(self.x.max(0.0), self.y.max(0.0)).into(),
            size: LogicalSize::new(self.width.max(1.0), self.height.max(1.0)).into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebOpenResult {
    /// False when the tab uses an in-memory cookie store (logins are lost
    /// when the tab closes).
    pub persistent_cookies: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WebTabState {
    tab_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loading: Option<bool>,
}

// ===== Login autofill =====

/// Saved login for a Web connection. Never logged or sent back to the frontend.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAutofill {
    /// The saved connection's URL: credentials are only filled on its origin.
    pub url: String,
    pub username: String,
    pub password: String,
}

/// The origin credentials may be filled on, and the script that fills them.
/// Values are JSON-encoded, so nothing in them can escape the string literals.
fn autofill_script(autofill: &WebAutofill) -> Result<(String, String), String> {
    let origin = check_user_url(&autofill.url)?
        .origin()
        .ascii_serialization();
    let config = serde_json::json!({
        "origin": origin,
        "username": autofill.username,
        "password": autofill.password,
    });
    let script = format!(
        "(function (config) {{\n{}\n}})({});",
        include_str!("web_autofill.js"),
        config
    );
    Ok((origin, script))
}

// ===== URL policy =====

/// Origins that belong to r-shell itself. A page served from one of them
/// would count as the local app and get the main window's IPC permissions.
fn is_app_origin(url: &Url) -> bool {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if url.scheme() == "tauri" || host == "tauri.localhost" {
        return true;
    }
    // The dev server (tauri.conf.json `devUrl`) is the app origin in dev builds.
    cfg!(debug_assertions)
        && matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]")
        && url.port_or_known_default() == Some(1420)
}

/// Validate a URL the user asked to open: http(s) with a host, not the app.
pub fn check_user_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|e| format!("Invalid URL: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(format!(
            "Only http and https URLs can be opened (got \"{}:\")",
            url.scheme()
        ));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("The URL has no host".to_string());
    }
    if is_app_origin(&url) {
        return Err("This URL belongs to r-shell itself and cannot be opened in a web tab".into());
    }
    Ok(url)
}

/// Whether the page may navigate (itself or a frame) to `url`. Page-internal
/// schemes are allowed; anything that reaches the app or the file system is not.
fn navigation_allowed(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => !is_app_origin(url),
        "about" | "data" | "blob" => true,
        _ => false,
    }
}

// ===== Cookie storage =====

fn profile_hash(profile_id: &str) -> [u8; 16] {
    let digest = Sha256::digest(format!("r-shell-web-profile:{profile_id}").as_bytes());
    let mut out = [0u8; 16];
    out.copy_from_slice(&digest[..16]);
    out
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(not(target_os = "macos"))]
fn profile_dir(app: &AppHandle, profile_id: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No app data directory: {e}"))?;
    Ok(base
        .join("web-profiles")
        .join(hex(&profile_hash(profile_id))))
}

/// True when this platform can keep a separate persistent cookie store per
/// connection.
fn persistent_stores_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        // WKWebsiteDataStore(forIdentifier:) needs macOS 14. On older systems
        // wry silently falls back to the shared default store, which would
        // mix logins between connections — use an in-memory store instead.
        crate::commands::macos_major_version().is_some_and(|major| major >= 14)
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// Apply the connection's cookie store to the builder. Returns whether the
/// store persists across tab closes and restarts.
fn apply_cookie_store(
    app: &AppHandle,
    builder: WebviewBuilder<tauri::Wry>,
    profile_id: Option<&str>,
) -> Result<(WebviewBuilder<tauri::Wry>, bool), String> {
    let Some(profile_id) = profile_id.filter(|_| persistent_stores_supported()) else {
        return Ok((builder.incognito(true), false));
    };
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        Ok((
            builder.data_store_identifier(profile_hash(profile_id)),
            true,
        ))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let dir = profile_dir(app, profile_id)?;
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Cannot create the cookie store {}: {e}", dir.display()))?;
        Ok((builder.data_directory(dir), true))
    }
}

// ===== Labels and events =====

/// Webview labels allow only `[a-zA-Z0-9-/:_]`; tab ids are app-generated but
/// may contain anything. A hash suffix keeps sanitized ids from colliding.
fn label_for(tab_id: &str) -> String {
    let safe: String = tab_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    let digest = Sha256::digest(tab_id.as_bytes());
    format!("{LABEL_PREFIX}{safe}-{}", hex(&digest[..4]))
}

fn emit_state(app: &AppHandle, state: WebTabState) {
    if let Err(e) = app.emit_to("main", STATE_EVENT, state) {
        tracing::debug!("emit {STATE_EVENT}: {e}");
    }
}

async fn webview_for(
    app: &AppHandle,
    tabs: &WebTabs,
    tab_id: &str,
) -> Result<tauri::Webview, String> {
    let label = tabs
        .tabs
        .lock()
        .await
        .get(tab_id)
        .map(|entry| entry.label.clone())
        .ok_or_else(|| format!("Web tab not open: {tab_id}"))?;
    app.get_webview(&label)
        .ok_or_else(|| format!("Web view missing for tab {tab_id}"))
}

/// Move and resize a tab's webview. Tauri's `set_bounds` does nothing for a
/// child webview on Linux (see `web_tabs_linux`).
fn place(webview: &tauri::Webview, bounds: WebBounds) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    return crate::web_tabs_linux::set_bounds(webview, bounds).map_err(|e| e.to_string());
    #[cfg(not(target_os = "linux"))]
    webview.set_bounds(bounds.rect()).map_err(|e| e.to_string())
}

// ===== Commands =====
// All async: on Windows, creating a child webview from a synchronous command
// deadlocks (see `Window::add_child`).

/// Create the tab's webview, or move and show it if it already exists.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri command arguments, plus injected state
pub async fn web_open(
    tab_id: String,
    url: String,
    profile_id: Option<String>,
    bounds: WebBounds,
    visible: bool,
    autofill: Option<WebAutofill>,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<WebOpenResult, String> {
    let mut open = tabs.tabs.lock().await;
    if let Some(entry) = open.get(&tab_id) {
        if let Some(webview) = app.get_webview(&entry.label) {
            place(&webview, bounds)?;
            if visible {
                webview.show().map_err(|e| e.to_string())?;
            } else {
                webview.hide().map_err(|e| e.to_string())?;
            }
            return Ok(WebOpenResult {
                persistent_cookies: entry.persistent_cookies,
            });
        }
        // The webview died with its window; drop the stale entry and recreate.
        open.remove(&tab_id);
    }

    let url = check_user_url(&url)?;
    let window = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let label = label_for(&tab_id);

    let page_app = app.clone();
    let page_tab = tab_id.clone();
    let title_app = app.clone();
    let title_tab = tab_id.clone();
    let popup_app = app.clone();
    // On macOS and Linux the view starts blank so the certificate and
    // load-error hooks are in place before the first request (see
    // `web_tabs_macos`, `web_tabs_linux`).
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let (first_url, deferred_url) = (
        Url::parse("about:blank").expect("about:blank parses"),
        Some(url),
    );
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let (first_url, deferred_url): (Url, Option<Url>) = (url, None);
    // Only a login with something to fill, for an origin that validates.
    let autofill = autofill
        .filter(|a| !a.username.is_empty() || !a.password.is_empty())
        .map(|a| autofill_script(&a))
        .transpose()?;
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(first_url))
        .on_navigation(|url| {
            let allowed = navigation_allowed(url);
            if !allowed {
                tracing::warn!("Blocked web tab navigation to {}", url.scheme());
            }
            allowed
        })
        .on_page_load(move |webview, payload| {
            // The blank start page (and about: frames) are not the user's page.
            if payload.url().scheme() == "about" {
                return;
            }
            // Fill the saved login on the connection's own origin only; the
            // script checks the origin again in the page before filling.
            if let Some((origin, script)) = &autofill {
                if matches!(payload.event(), PageLoadEvent::Finished)
                    && payload.url().origin().ascii_serialization() == *origin
                {
                    if let Err(e) = webview.eval(script.as_str()) {
                        tracing::debug!("web autofill: {e}");
                    }
                }
            }
            emit_state(
                &page_app,
                WebTabState {
                    tab_id: page_tab.clone(),
                    url: Some(payload.url().to_string()),
                    title: None,
                    loading: Some(matches!(payload.event(), PageLoadEvent::Started)),
                },
            );
        })
        .on_document_title_changed(move |webview, title| {
            // Single-page apps change the URL without a page load; the title
            // usually changes with the route, so report the URL here too.
            emit_state(
                &title_app,
                WebTabState {
                    tab_id: title_tab.clone(),
                    url: webview.url().ok().map(|u| u.to_string()),
                    title: Some(title),
                    loading: None,
                },
            );
        })
        .on_new_window(move |url, _features| {
            // Popups (target=_blank, window.open) open in the system browser.
            if matches!(url.scheme(), "http" | "https") && !is_app_origin(&url) {
                if let Err(e) = popup_app.opener().open_url(url.as_str(), None::<&str>) {
                    tracing::warn!("Failed to open popup in browser: {e}");
                }
            }
            NewWindowResponse::Deny
        })
        .zoom_hotkeys_enabled(true)
        .devtools(cfg!(debug_assertions));
    let (builder, persistent_cookies) = apply_cookie_store(&app, builder, profile_id.as_deref())?;

    let rect = bounds.rect();
    let webview = window
        .add_child(builder, rect.position, rect.size)
        .map_err(|e| format!("Failed to create the web view: {e}"))?;
    if !visible {
        let _ = webview.hide();
    }
    #[cfg(target_os = "macos")]
    crate::web_tabs_macos::install(&webview, tab_id.clone(), app.clone())
        .map_err(|e| format!("Failed to prepare the web view: {e}"))?;
    #[cfg(target_os = "linux")]
    {
        crate::web_tabs_linux::install(&webview, tab_id.clone(), app.clone())
            .map_err(|e| format!("Failed to prepare the web view: {e}"))?;
        // Tauri stacks the view under the app on Linux; `install` moved it
        // over the app, where it is placed explicitly.
        place(&webview, bounds)?;
    }
    if let Some(url) = deferred_url {
        webview.navigate(url).map_err(|e| e.to_string())?;
    }
    open.insert(
        tab_id,
        WebTabEntry {
            label,
            profile_id,
            persistent_cookies,
        },
    );
    Ok(WebOpenResult { persistent_cookies })
}

/// Move and resize the tab's webview (logical pixels, window client area).
#[tauri::command]
pub async fn web_set_bounds(
    tab_id: String,
    bounds: WebBounds,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<(), String> {
    let webview = webview_for(&app, &tabs, &tab_id).await?;
    place(&webview, bounds)
}

/// Show or hide the tab's webview. Hiding a tab that is not open is a no-op.
#[tauri::command]
pub async fn web_set_visible(
    tab_id: String,
    visible: bool,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<(), String> {
    let Ok(webview) = webview_for(&app, &tabs, &tab_id).await else {
        return if visible {
            Err(format!("Web tab not open: {tab_id}"))
        } else {
            Ok(())
        };
    };
    if visible {
        webview.show().map_err(|e| e.to_string())
    } else {
        webview.hide().map_err(|e| e.to_string())
    }
}

/// Navigate the tab to a URL typed in the address bar.
#[tauri::command]
pub async fn web_navigate(
    tab_id: String,
    url: String,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<(), String> {
    let url = check_user_url(&url)?;
    let webview = webview_for(&app, &tabs, &tab_id).await?;
    webview.navigate(url).map_err(|e| e.to_string())
}

/// Back, forward, reload or stop. Tauri has no native history API, so back,
/// forward and stop run the page's own `history`/`window.stop`.
#[tauri::command]
pub async fn web_history(
    tab_id: String,
    action: String,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<(), String> {
    let webview = webview_for(&app, &tabs, &tab_id).await?;
    let result = match action.as_str() {
        "back" => webview.eval("history.back()"),
        "forward" => webview.eval("history.forward()"),
        "stop" => webview.eval("window.stop()"),
        "reload" => webview.reload(),
        other => return Err(format!("Unknown web history action: {other}")),
    };
    result.map_err(|e| e.to_string())
}

/// Close the tab's webview. Closing a tab that is not open is a no-op.
#[tauri::command]
pub async fn web_close(
    tab_id: String,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<(), String> {
    let entry = tabs.tabs.lock().await.remove(&tab_id);
    crate::web_certs::clear_pending(&tab_id);
    if let Some(webview) = entry.and_then(|entry| app.get_webview(&entry.label)) {
        webview.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Trust the certificate the tab was just refused for (pinned to its
/// `host:port`). Only the exact certificate shown to the user is accepted.
#[tauri::command]
pub async fn web_trust_certificate(
    tab_id: String,
    host: String,
    port: u16,
    fingerprint: String,
) -> Result<(), String> {
    crate::web_certs::confirm_pending(&tab_id, &host, port, &fingerprint)
}

/// Stop trusting the certificate pinned for `host:port`.
#[tauri::command]
pub async fn web_forget_certificate(host: String, port: u16) -> Result<(), String> {
    crate::web_certs::forget(&host, port)
}

/// Delete a saved connection's cookie store (called when the connection is
/// deleted). Open tabs using it are closed first.
#[tauri::command]
pub async fn web_clear_profile(
    profile_id: String,
    app: AppHandle,
    tabs: State<'_, WebTabs>,
) -> Result<(), String> {
    {
        let mut open = tabs.tabs.lock().await;
        let users: Vec<String> = open
            .iter()
            .filter(|(_, entry)| entry.profile_id.as_deref() == Some(profile_id.as_str()))
            .map(|(tab_id, _)| tab_id.clone())
            .collect();
        for tab_id in users {
            if let Some(webview) = open
                .remove(&tab_id)
                .and_then(|entry| app.get_webview(&entry.label))
            {
                let _ = webview.close();
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if !persistent_stores_supported() {
            return Ok(());
        }
        // Fails harmlessly when the store was never created.
        if let Err(e) = app.remove_data_store(profile_hash(&profile_id)).await {
            tracing::debug!("remove_data_store: {e}");
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let dir = profile_dir(&app, &profile_id)?;
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Cannot delete the cookie store: {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_http_and_https() {
        assert!(check_user_url("https://example.com/path?q=1").is_ok());
        assert!(check_user_url("http://10.0.0.5:8080").is_ok());
        assert!(check_user_url("  https://example.com  ").is_ok());
    }

    #[test]
    fn rejects_other_schemes_and_hostless_urls() {
        for url in [
            "file:///etc/passwd",
            "tauri://localhost/index.html",
            "javascript:alert(1)",
            "ipc://localhost/x",
            "ftp://example.com",
            "data:text/html,hi",
            "not a url",
        ] {
            assert!(check_user_url(url).is_err(), "{url} should be rejected");
        }
    }

    #[test]
    fn rejects_app_origins() {
        assert!(check_user_url("http://tauri.localhost/").is_err());
        assert!(check_user_url("https://TAURI.localhost/x").is_err());
        if cfg!(debug_assertions) {
            assert!(check_user_url("http://localhost:1420/").is_err());
        }
        assert!(check_user_url("http://localhost:3000/").is_ok());
    }

    #[test]
    fn navigation_policy() {
        let ok = |s: &str| navigation_allowed(&Url::parse(s).unwrap());
        assert!(ok("https://example.com"));
        assert!(ok("about:blank"));
        assert!(ok("data:text/html,x"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("tauri://localhost"));
        assert!(!ok("http://tauri.localhost/"));
        assert!(!ok("mailto:someone@example.com"));
    }

    #[test]
    fn profile_hash_is_stable_and_distinct() {
        // The hash names on-disk cookie stores: it must never change.
        assert_eq!(hex(&profile_hash("abc")), hex(&profile_hash("abc")));
        assert_ne!(profile_hash("abc"), profile_hash("abd"));
        assert_eq!(
            hex(&profile_hash("abc")),
            "8a1f5c4d261c8178daee61868351bc2a"
        );
    }

    #[test]
    fn autofill_is_bound_to_the_connection_origin() {
        let (origin, script) = autofill_script(&WebAutofill {
            url: "https://192.168.10.10:8006/#v1:0:18".into(),
            username: "root".into(),
            password: "p\"w'</script>\u{2028}".into(),
        })
        .unwrap();
        assert_eq!(origin, "https://192.168.10.10:8006");
        // The values appear once, as one JSON argument after the code.
        let config = serde_json::json!({
            "origin": "https://192.168.10.10:8006",
            "username": "root",
            "password": "p\"w'</script>\u{2028}",
        });
        assert!(script.ends_with(&format!("}})({config});")));
        assert_eq!(script.matches("</script>").count(), 1);
        assert!(script.contains("location.origin !== config.origin"));
        // Default ports are dropped, as in the page's `location.origin`.
        let (origin, _) = autofill_script(&WebAutofill {
            url: "https://example.com:443/login".into(),
            username: "u".into(),
            password: String::new(),
        })
        .unwrap();
        assert_eq!(origin, "https://example.com");
        assert!(autofill_script(&WebAutofill {
            url: "file:///etc/passwd".into(),
            username: "u".into(),
            password: "p".into(),
        })
        .is_err());
    }

    #[test]
    fn labels_are_valid_and_unique() {
        let a = label_for("conn-1-dup-1700000000000");
        let b = label_for("conn/1-dup-1700000000000");
        assert!(a.starts_with(LABEL_PREFIX));
        assert!(a
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(a, b);
    }
}
