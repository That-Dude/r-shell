import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { notify } from '@/lib/notifications';
import { normalizeWebUrl, webUrlErrorKey } from '@/lib/web-url';
import { useNativeOverlayGuard } from '@/lib/use-native-overlay-guard';
import { ConnectionStorageManager } from '@/lib/connection-storage';
import { openConnectionSecrets } from '@/lib/credential-crypto';
import { WebCertPanel } from './web-cert-panel';
import { formatFingerprint, type WebCertInfo } from '@/lib/web-cert';

interface WebViewerProps {
  tabId: string;
  connectionName: string;
  /** The page to load when the tab's web view is created. */
  url: string;
  /** Saved connection id: keys the connection's own cookie store. Null for
   *  unsaved connections, which get an in-memory store. */
  profileId: string | null;
  /** The tab is the shown tab of a visible group. */
  isVisible: boolean;
  onUrlChange: (url: string) => void;
}

interface WebTabStateEvent {
  tabId: string;
  url?: string;
  title?: string;
  loading?: boolean;
}

interface WebLoadErrorEvent {
  tabId: string;
  code: number;
  message: string;
  url?: string | null;
}

interface WebCertPinnedEvent {
  tabId: string;
  host: string;
  port: number;
  fingerprint: string;
}

/** `host:port` of a URL, with the scheme's default port filled in. */
function origin(url: string): string | null {
  try {
    const parsed = new URL(url);
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
    return `${parsed.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

interface WebAutofill { url: string; username: string; password: string }

/**
 * The saved login for a Web connection, decrypted for `web_open`, which fills
 * it into the login form on the connection's own origin only. Null when
 * nothing is saved (or the connection is not saved at all).
 */
async function loadAutofill(profileId: string | null): Promise<WebAutofill | null> {
  const profile = profileId ? ConnectionStorageManager.getConnection(profileId) : null;
  if (!profile?.url || (!profile.username && !profile.password)) return null;
  const secrets: Record<string, unknown> = { password: profile.password };
  try {
    await openConnectionSecrets(secrets);
  } catch {
    // Keychain unavailable: open the page without filling the password.
    secrets.password = '';
  }
  return {
    url: profile.url,
    username: profile.username ?? '',
    password: typeof secrets.password === 'string' ? secrets.password : '',
  };
}

interface Bounds { x: number; y: number; width: number; height: number }

function hostBounds(el: HTMLElement): Bounds {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function sameBounds(a: Bounds | null, b: Bounds): boolean {
  return !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** How often to re-check the tab's position while it is shown. Layout moves
 *  (sidebars, splits) can shift the tab without resizing it. */
const POSITION_POLL_MS = 250;

/**
 * A Web connection tab. The page itself is a native child web view that the
 * backend (`web_tabs.rs`) positions over the host element below the toolbar.
 */
export function WebViewer({ tabId, connectionName, url, profileId, isVisible, onUrlChange }: WebViewerProps) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const boundsRef = useRef<Bounds | null>(null);
  const [opened, setOpened] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [persistentCookies, setPersistentCookies] = useState(true);
  const [currentUrl, setCurrentUrl] = useState(url);
  const [address, setAddress] = useState(url);
  const [editingAddress, setEditingAddress] = useState(false);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** The page's certificate was refused: the native view is hidden and the
   *  certificate panel asks whether to trust it. */
  const [certError, setCertError] = useState<WebCertInfo | null>(null);
  const [trusting, setTrusting] = useState(false);
  const [loadError, setLoadError] = useState<WebLoadErrorEvent | null>(null);
  /** The current site loaded over a certificate the user trusted. */
  const [pinnedCert, setPinnedCert] = useState<WebCertPinnedEvent | null>(null);

  const blocked = useNativeOverlayGuard(hostRef, isVisible);
  const shown = isVisible && !blocked && !certError && !loadError;

  // The URL to open with is fixed at creation; later navigation is the page's.
  const initialUrlRef = useRef(url);
  const onUrlChangeRef = useRef(onUrlChange);
  useEffect(() => { onUrlChangeRef.current = onUrlChange; }, [onUrlChange]);

  // Create the web view the first time the tab is shown (restored background
  // tabs cost nothing until then), or re-attach after a remount.
  useEffect(() => {
    if (!isVisible || opened || !hostRef.current) return;
    let cancelled = false;
    const bounds = hostBounds(hostRef.current);
    boundsRef.current = bounds;
    loadAutofill(profileId)
      .then(autofill => invoke<{ persistentCookies: boolean }>('web_open', {
        tabId,
        url: initialUrlRef.current,
        profileId,
        bounds,
        visible: shown,
        autofill,
      }))
      .then(result => {
        if (cancelled) return;
        setPersistentCookies(result.persistentCookies);
        setOpenError(null);
        setOpened(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) setOpenError(String(error));
      });
    return () => { cancelled = true; };
    // `shown` is read once for the initial state; the effect below keeps it in sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, opened, tabId, profileId, attempt]);

  // Keep the native view's visibility in step with the tab and overlays.
  useEffect(() => {
    if (!opened) return;
    void invoke('web_set_visible', { tabId, visible: shown }).catch(() => {});
  }, [opened, shown, tabId]);

  // Hide (not close) on unmount: a remount re-attaches to the same page. The
  // view is closed when the tab closes (App.tsx `disconnectTabBackend`).
  useEffect(() => () => {
    void invoke('web_set_visible', { tabId, visible: false }).catch(() => {});
  }, [tabId]);

  // Follow the host element's position and size while shown.
  useEffect(() => {
    const host = hostRef.current;
    if (!opened || !shown || !host) return;
    let frame = 0;
    const sync = () => {
      frame = 0;
      const next = hostBounds(host);
      if (sameBounds(boundsRef.current, next)) return;
      boundsRef.current = next;
      void invoke('web_set_bounds', { tabId, bounds: next }).catch(() => {});
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    window.addEventListener('resize', schedule);
    const poll = window.setInterval(schedule, POSITION_POLL_MS);
    sync();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.clearInterval(poll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [opened, shown, tabId]);

  // Page state from the backend: address, title, loading.
  useEffect(() => {
    const unlistenState = listen<WebTabStateEvent>('web-tab-state', ({ payload }) => {
      if (payload.tabId !== tabId) return;
      if (payload.url !== undefined) {
        const url = payload.url;
        setCurrentUrl(url);
        onUrlChangeRef.current(url);
        // The trusted-certificate badge belongs to the site it was shown for.
        setPinnedCert(pin => (pin && origin(url) === `${pin.host.toLowerCase()}:${pin.port}` ? pin : null));
      }
      if (payload.title !== undefined) setTitle(payload.title);
      if (payload.loading !== undefined) setLoading(payload.loading);
      // A page started rendering: any earlier failure is over.
      if (payload.loading === true) {
        setCertError(null);
        setLoadError(null);
      }
    });
    const unlistenCert = listen<WebCertInfo>('web-tab-cert-error', ({ payload }) => {
      if (payload.tabId !== tabId) return;
      setLoading(false);
      setCertError(payload);
    });
    const unlistenPinned = listen<WebCertPinnedEvent>('web-tab-cert-pinned', ({ payload }) => {
      if (payload.tabId === tabId) setPinnedCert(payload);
    });
    const unlistenLoad = listen<WebLoadErrorEvent>('web-tab-load-error', ({ payload }) => {
      if (payload.tabId !== tabId) return;
      setLoading(false);
      setLoadError(payload);
    });
    return () => {
      for (const unlisten of [unlistenState, unlistenCert, unlistenPinned, unlistenLoad]) {
        void unlisten.then(off => off());
      }
    };
  }, [tabId]);

  const shownAddress = editingAddress ? address : currentUrl;

  const history = useCallback((action: 'back' | 'forward' | 'reload' | 'stop') => {
    void invoke('web_history', { tabId, action }).catch((error: unknown) => {
      notify.error(t('webViewer.actionFailed'), { description: String(error) });
    });
  }, [tabId, t]);

  const navigateTo = useCallback((target: string) => {
    setCurrentUrl(target);
    setCertError(null);
    setLoadError(null);
    void invoke('web_navigate', { tabId, url: target }).catch((error: unknown) => {
      notify.error(t('webViewer.actionFailed'), { description: String(error) });
    });
  }, [tabId, t]);

  const trustCertificate = async () => {
    if (!certError) return;
    setTrusting(true);
    try {
      await invoke('web_trust_certificate', {
        tabId,
        host: certError.host,
        port: certError.port,
        fingerprint: certError.fingerprint,
      });
      navigateTo(currentUrl);
    } catch (error) {
      notify.error(t('webViewer.cert.trustFailed'), { description: String(error) });
    } finally {
      setTrusting(false);
    }
  };

  const forgetCertificate = async () => {
    if (!pinnedCert) return;
    try {
      await invoke('web_forget_certificate', { host: pinnedCert.host, port: pinnedCert.port });
      setPinnedCert(null);
      notify.success(t('webViewer.cert.forgotten', { host: pinnedCert.host }));
      navigateTo(currentUrl);
    } catch (error) {
      notify.error(t('webViewer.actionFailed'), { description: String(error) });
    }
  };

  const submitAddress = (event: FormEvent) => {
    event.preventDefault();
    const result = normalizeWebUrl(address);
    if (!result.ok) {
      notify.error(t(webUrlErrorKey(result.error)));
      return;
    }
    setEditingAddress(false);
    navigateTo(result.url);
  };

  const openInBrowser = () => {
    void openUrl(currentUrl).catch((error: unknown) => {
      notify.error(t('webViewer.actionFailed'), { description: String(error) });
    });
  };

  return (
    <div className="flex h-full w-full flex-col bg-background">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <Button variant="ghost" size="icon" className="h-7 w-7" disabled={!opened}
          title={t('webViewer.back')} aria-label={t('webViewer.back')} onClick={() => history('back')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" disabled={!opened}
          title={t('webViewer.forward')} aria-label={t('webViewer.forward')} onClick={() => history('forward')}>
          <ArrowRight className="h-4 w-4" />
        </Button>
        {loading ? (
          <Button variant="ghost" size="icon" className="h-7 w-7" disabled={!opened}
            title={t('webViewer.stop')} aria-label={t('webViewer.stop')} onClick={() => history('stop')}>
            <X className="h-4 w-4" />
          </Button>
        ) : (
          <Button variant="ghost" size="icon" className="h-7 w-7" disabled={!opened}
            title={t('webViewer.reload')} aria-label={t('webViewer.reload')} onClick={() => history('reload')}>
            <RotateCw className="h-4 w-4" />
          </Button>
        )}
        <form className="min-w-0 flex-1" onSubmit={submitAddress}>
          <Input
            value={shownAddress}
            onChange={(e) => { setAddress(e.target.value); setEditingAddress(true); }}
            onFocus={(e) => { setAddress(currentUrl); setEditingAddress(true); e.currentTarget.select(); }}
            onBlur={() => setEditingAddress(false)}
            onKeyDown={(e) => { if (e.key === 'Escape') { setEditingAddress(false); e.currentTarget.blur(); } }}
            disabled={!opened}
            spellCheck={false}
            aria-label={t('webViewer.address')}
            className="h-7 font-mono text-xs"
          />
        </form>
        {pinnedCert && (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-amber-600 dark:text-amber-400"
            title={t('webViewer.cert.trustedDesc', { fingerprint: formatFingerprint(pinnedCert.fingerprint) })}
            onClick={() => { void forgetCertificate(); }}>
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('webViewer.cert.trusted')}
          </Button>
        )}
        {!persistentCookies && (
          <span className="flex items-center gap-1 px-1 text-xs text-muted-foreground" title={t('webViewer.cookiesNotSavedDesc')}>
            <ShieldAlert className="h-3.5 w-3.5" />
            {t('webViewer.cookiesNotSaved')}
          </span>
        )}
        <Button variant="ghost" size="icon" className="h-7 w-7"
          title={t('webViewer.openInBrowser')} aria-label={t('webViewer.openInBrowser')} onClick={openInBrowser}>
          <ExternalLink className="h-4 w-4" />
        </Button>
      </div>
      {loading && <div className="h-0.5 shrink-0 animate-pulse bg-primary" />}

      {/* The native web view covers this element. What is drawn here shows
          only while the view is hidden (overlays, errors, not yet created). */}
      <div ref={hostRef} className="relative min-h-0 flex-1">
        {certError ? (
          <WebCertPanel cert={certError} busy={trusting} onTrust={() => { void trustCertificate(); }} onOpenInBrowser={openInBrowser} />
        ) : loadError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <ShieldAlert className="h-10 w-10 text-muted-foreground opacity-60" />
            <p className="font-medium">{t('webViewer.loadFailed')}</p>
            <p className="max-w-md text-sm text-muted-foreground">{loadError.message}</p>
            <p className="break-all font-mono text-xs text-muted-foreground">{loadError.url ?? currentUrl}</p>
            <Button size="sm" variant="outline" onClick={() => navigateTo(loadError.url ?? currentUrl)}>
              {t('webViewer.retry')}
            </Button>
          </div>
        ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground">
          <Globe className="h-10 w-10 opacity-40" />
          <div className="max-w-md space-y-1">
            <p className="font-medium text-foreground">{title || connectionName}</p>
            <p className="break-all font-mono text-xs">{currentUrl}</p>
          </div>
          {openError ? (
            <>
              <p className="max-w-md text-sm text-destructive">{t('webViewer.openFailed', { error: openError })}</p>
              <Button size="sm" variant="outline" onClick={() => { setOpenError(null); setAttempt(n => n + 1); }}>
                {t('webViewer.retry')}
              </Button>
            </>
          ) : (
            <p className="text-sm">{opened ? t('webViewer.paused') : t('webViewer.loading')}</p>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
