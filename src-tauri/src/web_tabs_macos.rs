//! macOS hooks for Web tabs: certificate decisions and load errors.
//!
//! wry's `WKNavigationDelegate` implements neither
//! `webView:didReceiveAuthenticationChallenge:completionHandler:` (so WebKit
//! rejects any certificate the system does not trust) nor
//! `webView:didFailProvisionalNavigation:withError:` (so a failed load leaves
//! a blank page with no error). For Web tab web views only, a proxy delegate
//! is put in front of wry's: it answers those two callbacks and forwards every
//! other message to wry's delegate unchanged.

use std::ffi::c_void;
use std::ptr::null_mut;

use block2::DynBlock;
use core_foundation::base::TCFType;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{define_class, msg_send, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{
    NSError, NSURLAuthenticationChallenge, NSURLAuthenticationMethodServerTrust, NSURLCredential,
    NSURLErrorCancelled, NSURLErrorFailingURLErrorKey, NSURLSessionAuthChallengeDisposition, NSURL,
};
use objc2_web_kit::{WKNavigation, WKNavigationDelegate, WKWebView};
use security_framework::trust::SecTrust;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::web_certs;

/// Event emitted when a page fails to load (other than a refused certificate).
pub const LOAD_ERROR_EVENT: &str = "web-tab-load-error";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LoadError {
    tab_id: String,
    code: isize,
    message: String,
    url: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CertPinned {
    tab_id: String,
    host: String,
    port: u16,
    fingerprint: String,
}

pub struct ProxyIvars {
    /// wry's delegate; every message the proxy does not handle goes here.
    inner: Option<Retained<ProtocolObject<dyn WKNavigationDelegate>>>,
    tab_id: String,
    app: AppHandle,
}

type ChallengeHandler =
    DynBlock<dyn Fn(NSURLSessionAuthChallengeDisposition, *mut NSURLCredential)>;

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "RShellWebTabNavigationProxy"]
    #[ivars = ProxyIvars]
    struct NavigationProxy;

    impl NavigationProxy {
        #[unsafe(method(respondsToSelector:))]
        fn responds_to_selector(&self, selector: Sel) -> bool {
            let own: bool = unsafe { msg_send![super(self), respondsToSelector: selector] };
            own || self
                .ivars()
                .inner
                .as_ref()
                .is_some_and(|inner| inner.respondsToSelector(selector))
        }

        #[unsafe(method(forwardingTargetForSelector:))]
        fn forwarding_target(&self, _selector: Sel) -> *mut AnyObject {
            self.ivars()
                .inner
                .as_ref()
                .map_or(null_mut(), |inner| Retained::as_ptr(inner) as *mut AnyObject)
        }
    }

    unsafe impl NSObjectProtocol for NavigationProxy {}

    unsafe impl WKNavigationDelegate for NavigationProxy {
        #[unsafe(method(webView:didReceiveAuthenticationChallenge:completionHandler:))]
        fn did_receive_challenge(
            &self,
            _web_view: &WKWebView,
            challenge: &NSURLAuthenticationChallenge,
            handler: &ChallengeHandler,
        ) {
            handle_challenge(self.ivars(), challenge, handler);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(
            &self,
            _web_view: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            report_load_error(self.ivars(), error);
        }
    }
);

impl NavigationProxy {
    fn new(mtm: MainThreadMarker, ivars: ProxyIvars) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ivars);
        unsafe { msg_send![super(this), init] }
    }
}

fn handle_challenge(
    ivars: &ProxyIvars,
    challenge: &NSURLAuthenticationChallenge,
    handler: &ChallengeHandler,
) {
    let default = || {
        handler.call((
            NSURLSessionAuthChallengeDisposition::PerformDefaultHandling,
            null_mut(),
        ))
    };
    let space = challenge.protectionSpace();
    let method = space.authenticationMethod();
    tracing::debug!(
        tab = %ivars.tab_id,
        host = %space.host(),
        port = space.port(),
        method = %method,
        "web tab: authentication challenge"
    );
    if !method.isEqualToString(unsafe { NSURLAuthenticationMethodServerTrust }) {
        return default();
    }
    // `serverTrust` is not generated in objc2-foundation; it is a SecTrustRef.
    let trust_ref: *mut c_void = unsafe { msg_send![&*space, serverTrust] };
    if trust_ref.is_null() {
        return default();
    }
    let trust = unsafe { SecTrust::wrap_under_get_rule(trust_ref.cast()) };
    // `chain()` needs macOS 12; the leaf-at-index API works on every version.
    #[allow(deprecated)]
    let Some(leaf) = trust.certificate_at_index(0) else {
        return default();
    };
    let der = leaf.to_der();
    let host = space.host().to_string();
    let port = u16::try_from(space.port()).unwrap_or(0);

    let use_credential = || {
        let credential: Retained<NSURLCredential> =
            unsafe { msg_send![NSURLCredential::class(), credentialForTrust: trust_ref] };
        handler.call((
            NSURLSessionAuthChallengeDisposition::UseCredential,
            Retained::as_ptr(&credential) as *mut NSURLCredential,
        ));
    };

    // A certificate the user trusted is accepted without asking the system.
    let fingerprint = web_certs::fingerprint(&der);
    if web_certs::pinned(&host, port).as_deref() == Some(fingerprint.as_str()) {
        let _ = ivars.app.emit_to(
            "main",
            web_certs::CERT_PINNED_EVENT,
            CertPinned {
                tab_id: ivars.tab_id.clone(),
                host,
                port,
                fingerprint,
            },
        );
        return use_credential();
    }
    if trust.evaluate_with_error().is_ok() {
        return default();
    }
    match web_certs::check_refused(&ivars.tab_id, &host, port, &der) {
        None => use_credential(),
        Some(info) => {
            tracing::info!(tab = %ivars.tab_id, %host, port, "web tab: certificate refused, asking the user");
            let _ = ivars.app.emit_to("main", web_certs::CERT_ERROR_EVENT, info);
            handler.call((
                NSURLSessionAuthChallengeDisposition::CancelAuthenticationChallenge,
                null_mut(),
            ));
        }
    }
}

fn report_load_error(ivars: &ProxyIvars, error: &NSError) {
    let code = error.code();
    tracing::info!(tab = %ivars.tab_id, code, "web tab: page failed to load");
    // Cancelled loads (including a refused certificate, already reported
    // as a certificate error) are not failures to show.
    if code == NSURLErrorCancelled {
        return;
    }
    let url = error
        .userInfo()
        .objectForKey(unsafe { NSURLErrorFailingURLErrorKey })
        .and_then(|value| {
            value
                .downcast_ref::<NSURL>()
                .and_then(|url| url.absoluteString())
                .map(|s| s.to_string())
        });
    let _ = ivars.app.emit_to(
        "main",
        LOAD_ERROR_EVENT,
        LoadError {
            tab_id: ivars.tab_id.clone(),
            code,
            message: error.localizedDescription().to_string(),
            url,
        },
    );
}

/// Key for the associated object that keeps the proxy alive.
static PROXY_KEY: u8 = 0;

/// Put the proxy delegate in front of wry's on a Web tab's web view. Runs on
/// the main thread, queued ahead of any navigation the caller requests next.
pub fn install(webview: &tauri::Webview, tab_id: String, app: AppHandle) -> tauri::Result<()> {
    webview.with_webview(move |platform| {
        let Some(mtm) = MainThreadMarker::new() else {
            tracing::warn!("web tab hooks: not on the main thread");
            return;
        };
        let web_view = platform.inner() as *mut WKWebView;
        if web_view.is_null() {
            return;
        }
        let web_view: &WKWebView = unsafe { &*web_view };
        let inner = unsafe { web_view.navigationDelegate() };
        tracing::debug!(tab = %tab_id, has_inner = inner.is_some(), "web tab: navigation proxy installed");
        let proxy = NavigationProxy::new(mtm, ProxyIvars { inner, tab_id, app });
        unsafe {
            web_view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*proxy)));
            // The delegate property is weak: tie the proxy's lifetime to the view.
            objc2::ffi::objc_setAssociatedObject(
                web_view as *const WKWebView as *mut AnyObject,
                &PROXY_KEY as *const u8 as *const c_void,
                Retained::as_ptr(&proxy) as *mut AnyObject,
                objc2::ffi::OBJC_ASSOCIATION_RETAIN_NONATOMIC,
            );
        }
    })
}
