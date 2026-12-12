//! Certificates the user chose to trust for Web tabs.
//!
//! Web pages normally use the system trust store. A server with a private or
//! self-signed certificate (a Proxmox node, a router, a NAS) fails that check
//! and the page does not load. The user can then trust that one certificate:
//! the leaf certificate's SHA-256 fingerprint is pinned to `host:port`, the
//! same contract as the RDP certificate store and SSH `known_hosts`.
//!
//! - Nothing is trusted without the user confirming the exact certificate the
//!   tab was refused for (`confirm_pending`).
//! - A pin covers one certificate on one `host:port`. A different certificate
//!   there later is refused again and reported as changed.
//! - Certificates the system already trusts never reach this module.

// The web view hooks (web_tabs_macos.rs, web_tabs_linux.rs) refuse
// certificates; until Windows has one, the refusal side is unused there.
#![cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static STORE_PATH: OnceLock<PathBuf> = OnceLock::new();
static STORE_LOCK: Mutex<()> = Mutex::new(());

/// The last certificate each tab was refused for, keyed by tab id. Trusting
/// is only possible for exactly this certificate.
static PENDING: OnceLock<Mutex<HashMap<String, CertInfo>>> = OnceLock::new();

/// Event emitted to the main window when a tab is refused a certificate.
pub const CERT_ERROR_EVENT: &str = "web-tab-cert-error";
/// Event emitted when a tab loads over a certificate the user trusted.
pub const CERT_PINNED_EVENT: &str = "web-tab-cert-pinned";

/// Where pins are stored (app data dir). Set once from `lib.rs`.
/// Event emitted when a page fails to load (other than a refused certificate).
pub const LOAD_ERROR_EVENT: &str = "web-tab-load-error";

/// Payload of `LOAD_ERROR_EVENT`.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LoadError {
    pub tab_id: String,
    pub code: isize,
    pub message: String,
    pub url: Option<String>,
}

/// Payload of `CERT_PINNED_EVENT`: a page was accepted by its pinned certificate.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CertPinned {
    pub tab_id: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
}

pub fn set_store_path(path: PathBuf) {
    let _ = STORE_PATH.set(path);
}

fn pending() -> &'static Mutex<HashMap<String, CertInfo>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// What the user is shown before deciding to trust a certificate.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CertInfo {
    pub tab_id: String,
    pub host: String,
    pub port: u16,
    /// SHA-256 of the DER certificate, lowercase hex.
    pub fingerprint: String,
    pub subject: String,
    pub issuer: String,
    pub not_before: String,
    pub not_after: String,
    /// DNS names and IP addresses the certificate is valid for.
    pub names: Vec<String>,
    /// True when the host's name or address is not among `names`.
    pub name_mismatch: bool,
    /// True when a different certificate was trusted for this host before.
    pub changed: bool,
}

pub fn fingerprint(cert_der: &[u8]) -> String {
    Sha256::digest(cert_der)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn key(host: &str, port: u16) -> String {
    format!("{}:{port}", host.to_ascii_lowercase())
}

fn read_pins() -> HashMap<String, String> {
    STORE_PATH
        .get()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

fn write_pins(pins: &HashMap<String, String>) -> Result<(), String> {
    let path = STORE_PATH
        .get()
        .ok_or_else(|| "The certificate store is not available".to_string())?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let data = serde_json::to_vec_pretty(pins).map_err(|e| e.to_string())?;
    std::fs::write(path, data).map_err(|e| format!("Cannot save the certificate store: {e}"))
}

/// The fingerprint pinned for `host:port`, if any.
pub fn pinned(host: &str, port: u16) -> Option<String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_pins().remove(&key(host, port))
}

/// Readable details of a DER certificate.
fn describe(tab_id: &str, host: &str, port: u16, cert_der: &[u8]) -> CertInfo {
    let fingerprint = fingerprint(cert_der);
    let changed = pinned(host, port).is_some_and(|pin| pin != fingerprint);
    let mut info = CertInfo {
        tab_id: tab_id.to_string(),
        host: host.to_string(),
        port,
        fingerprint,
        subject: String::new(),
        issuer: String::new(),
        not_before: String::new(),
        not_after: String::new(),
        names: Vec::new(),
        name_mismatch: false,
        changed,
    };
    let Ok(cert) = openssl::x509::X509::from_der(cert_der) else {
        return info;
    };
    let name = |n: &openssl::x509::X509NameRef| {
        n.entries()
            .filter_map(|e| {
                let field = e.object().nid().short_name().ok()?;
                let value = e.data().to_string().ok()?;
                Some(format!("{field}={value}"))
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    info.subject = name(cert.subject_name());
    info.issuer = name(cert.issuer_name());
    info.not_before = cert.not_before().to_string();
    info.not_after = cert.not_after().to_string();
    if let Some(sans) = cert.subject_alt_names() {
        for san in sans.iter() {
            if let Some(dns) = san.dnsname() {
                info.names.push(dns.to_string());
            } else if let Some(ip) = san.ipaddress() {
                let addr = match ip.len() {
                    4 => <[u8; 4]>::try_from(ip)
                        .ok()
                        .map(|b| std::net::IpAddr::from(b).to_string()),
                    16 => <[u8; 16]>::try_from(ip)
                        .ok()
                        .map(|b| std::net::IpAddr::from(b).to_string()),
                    _ => None,
                };
                info.names.extend(addr);
            }
        }
    }
    info.name_mismatch = !names_cover(&info.names, host);
    info
}

/// Whether `host` is one of `names` (with a single-label `*.` wildcard).
fn names_cover(names: &[String], host: &str) -> bool {
    let host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    names.iter().any(|name| {
        let name = name.to_ascii_lowercase();
        if let Some(suffix) = name.strip_prefix("*.") {
            host.split_once('.')
                .is_some_and(|(label, rest)| !label.is_empty() && rest == suffix)
        } else {
            name == host
        }
    })
}

/// Decide a certificate the system refused. Returns the details when the user
/// has to be asked (and records them as the tab's pending certificate), or
/// `None` when this exact certificate is pinned for `host:port`.
pub fn check_refused(tab_id: &str, host: &str, port: u16, cert_der: &[u8]) -> Option<CertInfo> {
    if pinned(host, port).as_deref() == Some(fingerprint(cert_der).as_str()) {
        return None;
    }
    let info = describe(tab_id, host, port, cert_der);
    pending()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(tab_id.to_string(), info.clone());
    Some(info)
}

/// Pin the certificate `tab_id` was refused for. The caller passes what the
/// user saw; anything other than the tab's pending certificate is refused.
pub fn confirm_pending(
    tab_id: &str,
    host: &str,
    port: u16,
    fingerprint: &str,
) -> Result<(), String> {
    let mut pending = pending().lock().unwrap_or_else(|e| e.into_inner());
    let matches = pending.get(tab_id).is_some_and(|info| {
        info.host.eq_ignore_ascii_case(host) && info.port == port && info.fingerprint == fingerprint
    });
    if !matches {
        return Err(
            "This certificate is no longer waiting for a decision; reload the page and try again"
                .into(),
        );
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut pins = read_pins();
    pins.insert(key(host, port), fingerprint.to_string());
    write_pins(&pins)?;
    pending.remove(tab_id);
    tracing::info!("Web certificate for {host}:{port} trusted by the user");
    Ok(())
}

/// Stop trusting the certificate pinned for `host:port`.
pub fn forget(host: &str, port: u16) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut pins = read_pins();
    if pins.remove(&key(host, port)).is_some() {
        write_pins(&pins)?;
    }
    Ok(())
}

/// Forget a closed tab's pending certificate.
pub fn clear_pending(tab_id: &str) {
    pending()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(tab_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprint_is_sha256_hex() {
        assert_eq!(
            fingerprint(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    /// A self-signed certificate shaped like a Proxmox node's.
    fn proxmox_like_cert() -> Vec<u8> {
        use openssl::asn1::Asn1Time;
        use openssl::hash::MessageDigest;
        use openssl::pkey::PKey;
        use openssl::rsa::Rsa;
        use openssl::x509::extension::SubjectAlternativeName;
        use openssl::x509::{X509Builder, X509NameBuilder};

        let key = PKey::from_rsa(Rsa::generate(2048).unwrap()).unwrap();
        let mut subject = X509NameBuilder::new().unwrap();
        subject
            .append_entry_by_text("O", "Proxmox Virtual Environment")
            .unwrap();
        subject
            .append_entry_by_text("CN", "pve1.example.lan")
            .unwrap();
        let subject = subject.build();
        let mut issuer = X509NameBuilder::new().unwrap();
        issuer
            .append_entry_by_text("CN", "Proxmox Virtual Environment")
            .unwrap();
        let issuer = issuer.build();

        let mut builder = X509Builder::new().unwrap();
        builder.set_version(2).unwrap();
        builder.set_subject_name(&subject).unwrap();
        builder.set_issuer_name(&issuer).unwrap();
        builder.set_pubkey(&key).unwrap();
        builder
            .set_not_before(&Asn1Time::days_from_now(0).unwrap())
            .unwrap();
        builder
            .set_not_after(&Asn1Time::days_from_now(365).unwrap())
            .unwrap();
        let san = SubjectAlternativeName::new()
            .ip("192.168.10.10")
            .ip("::1")
            .dns("pve1.example.lan")
            .build(&builder.x509v3_context(None, None))
            .unwrap();
        builder.append_extension(san).unwrap();
        builder.sign(&key, MessageDigest::sha256()).unwrap();
        builder.build().to_der().unwrap()
    }

    #[test]
    fn describes_a_self_signed_certificate() {
        let der = proxmox_like_cert();
        let info = describe("tab", "192.168.10.10", 8006, &der);
        assert_eq!(info.fingerprint, fingerprint(&der));
        assert_eq!(
            info.subject,
            "O=Proxmox Virtual Environment, CN=pve1.example.lan"
        );
        assert_eq!(info.issuer, "CN=Proxmox Virtual Environment");
        assert_eq!(info.names, vec!["192.168.10.10", "::1", "pve1.example.lan"]);
        assert!(!info.name_mismatch);
        assert!(!info.not_before.is_empty() && !info.not_after.is_empty());
        assert!(describe("tab", "10.0.0.1", 8006, &der).name_mismatch);
    }

    #[test]
    fn names_cover_exact_ip_and_wildcard() {
        let names = vec![
            "192.168.10.10".to_string(),
            "*.example.com".to_string(),
            "pve".to_string(),
        ];
        assert!(names_cover(&names, "192.168.10.10"));
        assert!(names_cover(&names, "PVE"));
        assert!(names_cover(&names, "node.example.com"));
        assert!(!names_cover(&names, "a.b.example.com"));
        assert!(!names_cover(&names, "example.com"));
        assert!(!names_cover(&names, "192.168.10.11"));
    }

    #[test]
    fn trusting_requires_the_pending_certificate() {
        let dir = std::env::temp_dir().join(format!("r-shell-web-certs-{}", std::process::id()));
        set_store_path(dir.join("web-trusted-certs.json"));
        let der = b"not really a certificate";

        let info =
            check_refused("tab-1", "pve.lan", 8006, der).expect("unpinned cert needs a decision");
        assert_eq!(info.fingerprint, fingerprint(der));
        assert!(!info.changed);

        // Wrong tab, port or fingerprint: refused.
        assert!(confirm_pending("tab-2", "pve.lan", 8006, &info.fingerprint).is_err());
        assert!(confirm_pending("tab-1", "pve.lan", 8007, &info.fingerprint).is_err());
        assert!(confirm_pending("tab-1", "pve.lan", 8006, "00").is_err());

        confirm_pending("tab-1", "PVE.lan", 8006, &info.fingerprint).unwrap();
        // Pinned now: no decision needed, and the pending entry is consumed.
        assert!(check_refused("tab-1", "pve.lan", 8006, der).is_none());
        assert!(confirm_pending("tab-1", "pve.lan", 8006, &info.fingerprint).is_err());

        // A different certificate on the same host is reported as changed.
        let other = check_refused("tab-1", "pve.lan", 8006, b"another cert").unwrap();
        assert!(other.changed);

        forget("pve.lan", 8006).unwrap();
        assert!(pinned("pve.lan", 8006).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }
}
