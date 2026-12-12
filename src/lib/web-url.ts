/**
 * URL handling for Web connections.
 *
 * The backend (`web_tabs.rs`) validates every URL again before a web view
 * loads it; this copy exists so the dialog and address bar can show errors
 * as the user types.
 */

export type WebUrlError = 'empty' | 'scheme' | 'invalid' | 'appOrigin';

export type WebUrlResult =
  | { ok: true; url: string; host: string; port: number }
  | { ok: false; error: WebUrlError };

/** `scheme://…` — an explicit hierarchical scheme. */
const EXPLICIT_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/**
 * Non-hierarchical schemes that must be refused rather than read as a host.
 * Anything else without `://` (e.g. `localhost:8080`, `example.com/x`) is a
 * bare address and gets `https://`.
 */
const OPAQUE_SCHEME = /^(javascript|data|file|mailto|about|blob|vbscript|tauri|ipc|tel):/i;

/**
 * Turn what the user typed into a loadable http(s) URL.
 * Adds `https://` to bare addresses and rejects other schemes and the app's
 * own origin (pages there would get r-shell's IPC permissions).
 */
export function normalizeWebUrl(input: string): WebUrlResult {
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'empty' };
  if (!EXPLICIT_SCHEME.test(raw) && OPAQUE_SCHEME.test(raw)) {
    return { ok: false, error: 'scheme' };
  }
  const candidate = EXPLICIT_SCHEME.test(raw) ? raw : `https://${raw}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'scheme' };
  }
  if (!url.hostname) return { ok: false, error: 'invalid' };
  if (url.hostname.toLowerCase() === 'tauri.localhost') {
    return { ok: false, error: 'appOrigin' };
  }

  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  return { ok: true, url: url.href, host: url.hostname, port };
}

/** i18n key for a URL error. */
export function webUrlErrorKey(error: WebUrlError): `webViewer.urlError.${WebUrlError}` {
  return `webViewer.urlError.${error}`;
}
