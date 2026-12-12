//! Linux hooks for Web tabs: certificate decisions and load errors.
//!
//! WebKitGTK refuses a certificate the system does not trust, and with wry's
//! setup a refused or failed load leaves an error page the app knows nothing
//! about. For Web tab web views only, this connects to
//! `load-failed-with-tls-errors` (a refused certificate) and `load-failed`
//! (any other failed load) and reports them the way the macOS hooks do.
//!
//! Tauri packs a child webview into the window's vertical box on Linux, so
//! it is stacked under the app's own web view instead of over it, and
//! `set_bounds` does nothing there. `install` moves the view into a
//! `gtk::Overlay` laid over the app's web view, and `set_bounds` positions it
//! with margins.
//!
//! A certificate the user trusted (pinned in `web_certs`) is allowed for its
//! host on the view's web context, then the page is loaded again. WebKitGTK
//! allows a certificate per host, not per port; the pin still names the port.

use std::cell::RefCell;
use std::rc::Rc;

use gtk::prelude::*;
use tauri::{AppHandle, Emitter, Url};
use webkit2gtk::gio::prelude::TlsCertificateExt;
use webkit2gtk::{NetworkError, PolicyError, WebContextExt, WebViewExt};

use crate::web_certs::{self, CertPinned, LoadError, LOAD_ERROR_EVENT};
use crate::web_tabs::WebBounds;

/// Move a Web tab's view out of the window's box, where Tauri put it, into
/// the overlay over the app's own web view (created on first use).
fn move_into_overlay(view: &webkit2gtk::WebView) {
    let Some(vbox) = view
        .parent()
        .and_then(|parent| parent.downcast::<gtk::Box>().ok())
    else {
        return;
    };
    let children = vbox.children();
    let overlay = match children
        .iter()
        .find_map(|child| child.clone().downcast::<gtk::Overlay>().ok())
    {
        Some(overlay) => overlay,
        None => {
            // The app's own web view: the other web view in the box.
            let view_widget = view.upcast_ref::<gtk::Widget>();
            let Some((index, app_view)) = children
                .iter()
                .enumerate()
                .find(|(_, child)| *child != view_widget && child.is::<webkit2gtk::WebView>())
            else {
                tracing::warn!("web tab: app web view not found; page stays below the app");
                return;
            };
            let app_view = app_view.clone();
            let overlay = gtk::Overlay::new();
            vbox.remove(&app_view);
            overlay.add(&app_view);
            vbox.pack_start(&overlay, true, true, 0);
            vbox.reorder_child(&overlay, index as i32);
            overlay.show_all();
            overlay
        }
    };
    vbox.remove(view);
    overlay.add_overlay(view);
    view.set_halign(gtk::Align::Start);
    view.set_valign(gtk::Align::Start);
}

/// Position a Web tab's view over the app (logical pixels from the top left
/// of the app's web view, which the overlay lines up with).
pub fn set_bounds(webview: &tauri::Webview, bounds: WebBounds) -> tauri::Result<()> {
    webview.with_webview(move |platform| {
        let view = platform.inner();
        view.set_margin_start(bounds.x.max(0.0).round() as i32);
        view.set_margin_top(bounds.y.max(0.0).round() as i32);
        view.set_size_request(
            bounds.width.max(1.0).round() as i32,
            bounds.height.max(1.0).round() as i32,
        );
    })
}

/// Host (without IPv6 brackets) and port of a page URL.
fn host_port(uri: &str) -> Option<(String, u16)> {
    let url = Url::parse(uri).ok()?;
    let host = url
        .host_str()?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    Some((host, url.port_or_known_default()?))
}

fn emit_load_error(app: &AppHandle, tab_id: &str, code: isize, message: String, uri: &str) {
    let _ = app.emit_to(
        "main",
        LOAD_ERROR_EVENT,
        LoadError {
            tab_id: tab_id.to_string(),
            code,
            message,
            url: Some(uri.to_string()),
        },
    );
}

/// Connect the certificate and load-error handlers to a Web tab's web view.
/// Runs on the GTK main thread, queued ahead of any navigation the caller
/// requests next.
pub fn install(webview: &tauri::Webview, tab_id: String, app: AppHandle) -> tauri::Result<()> {
    webview.with_webview(move |platform| {
        let view = platform.inner();
        move_into_overlay(&view);
        // The certificate this view was last allowed for: refused again after
        // that means allowing did not help, so report it instead of looping.
        let allowed: Rc<RefCell<Option<String>>> = Rc::default();

        let tls_tab = tab_id.clone();
        let tls_app = app.clone();
        view.connect_load_failed_with_tls_errors(move |view, uri, certificate, _errors| {
            let (Some(der), Some((host, port))) = (certificate.certificate(), host_port(uri))
            else {
                return false;
            };
            let fingerprint = web_certs::fingerprint(&der);
            tracing::debug!(tab = %tls_tab, %host, port, "web tab: certificate refused by WebKit");

            if web_certs::pinned(&host, port).as_deref() == Some(fingerprint.as_str()) {
                if allowed.borrow().as_deref() == Some(fingerprint.as_str()) {
                    tracing::warn!(%host, port, "web tab: trusted certificate still refused");
                    emit_load_error(
                        &tls_app,
                        &tls_tab,
                        0,
                        "The trusted certificate was refused by the web engine.".into(),
                        uri,
                    );
                    return true;
                }
                *allowed.borrow_mut() = Some(fingerprint.clone());
                if let Some(context) = view.web_context() {
                    context.allow_tls_certificate_for_host(certificate, &host);
                }
                let _ = tls_app.emit_to(
                    "main",
                    web_certs::CERT_PINNED_EVENT,
                    CertPinned {
                        tab_id: tls_tab.clone(),
                        host,
                        port,
                        fingerprint,
                    },
                );
                view.load_uri(uri);
                return true;
            }
            match web_certs::check_refused(&tls_tab, &host, port, &der) {
                Some(info) => {
                    tracing::info!(tab = %tls_tab, %host, port, "web tab: certificate refused, asking the user");
                    let _ = tls_app.emit_to("main", web_certs::CERT_ERROR_EVENT, info);
                    true
                }
                // Pinned in the meantime: let the normal error path run.
                None => false,
            }
        });

        view.connect_load_failed(move |_view, _event, uri, error| {
            // Stopped, replaced by another load, or turned into a download.
            if error.matches(NetworkError::Cancelled)
                || error.matches(PolicyError::FrameLoadInterruptedByPolicyChange)
            {
                return false;
            }
            tracing::info!(tab = %tab_id, error = %error, "web tab: page failed to load");
            emit_load_error(&app, &tab_id, 0, error.message().to_string(), uri);
            true
        });
    })
}

#[cfg(test)]
mod tests {
    use super::host_port;

    #[test]
    fn host_and_port_of_page_urls() {
        assert_eq!(
            host_port("https://192.168.10.10:8006/#v1"),
            Some(("192.168.10.10".into(), 8006))
        );
        assert_eq!(
            host_port("https://pve.example/"),
            Some(("pve.example".into(), 443))
        );
        assert_eq!(
            host_port("https://[fd00::1]:8006/"),
            Some(("fd00::1".into(), 8006))
        );
        assert_eq!(host_port("about:blank"), None);
    }
}
