/**
 * Certificates refused by Web tabs (see `web_certs.rs`).
 */

/** A certificate a Web tab was refused for (`web_certs.rs` `CertInfo`). */
export interface WebCertInfo {
  tabId: string;
  host: string;
  port: number;
  fingerprint: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  names: string[];
  nameMismatch: boolean;
  changed: boolean;
}

/** `aa:bb:cc…` in groups, so the fingerprint can be compared by eye. */
export function formatFingerprint(hex: string): string {
  return (hex.match(/.{1,2}/g) ?? []).join(':').toUpperCase();
}
