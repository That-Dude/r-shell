import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react';
import { Button } from './ui/button';
import { formatFingerprint, type WebCertInfo } from '@/lib/web-cert';

interface WebCertPanelProps {
  cert: WebCertInfo;
  busy: boolean;
  onTrust: () => void;
  onOpenInBrowser: () => void;
}

/**
 * Shown in place of the page when its certificate is not trusted by the
 * system. Trusting pins this exact certificate to `host:port`.
 */
export function WebCertPanel({ cert, busy, onTrust, onOpenInBrowser }: WebCertPanelProps) {
  const { t } = useTranslation();
  const rows: [string, string][] = [
    [t('webViewer.cert.host'), `${cert.host}:${cert.port}`],
    [t('webViewer.cert.subject'), cert.subject],
    [t('webViewer.cert.issuer'), cert.issuer],
    [t('webViewer.cert.validFrom'), cert.notBefore],
    [t('webViewer.cert.validUntil'), cert.notAfter],
    [t('webViewer.cert.names'), cert.names.join(', ')],
  ];

  return (
    <div className="absolute inset-0 overflow-y-auto bg-background p-6">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex items-start gap-3">
          <ShieldAlert className={`mt-0.5 h-6 w-6 shrink-0 ${cert.changed ? 'text-destructive' : 'text-amber-500'}`} />
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">
              {cert.changed ? t('webViewer.cert.titleChanged') : t('webViewer.cert.title')}
            </h2>
            <p className="text-sm text-muted-foreground">
              {cert.changed
                ? t('webViewer.cert.explainChanged', { host: cert.host })
                : t('webViewer.cert.explain', { host: cert.host })}
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 rounded-lg border border-border p-4 text-sm">
          {rows.filter(([, value]) => value).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-all">{value}</dd>
            </div>
          ))}
          <dt className="text-muted-foreground">{t('webViewer.cert.fingerprint')}</dt>
          <dd className="break-all font-mono text-xs">{formatFingerprint(cert.fingerprint)}</dd>
        </dl>

        {cert.nameMismatch && (
          <p className="text-sm text-destructive">{t('webViewer.cert.nameMismatch', { host: cert.host })}</p>
        )}
        <p className="text-sm text-muted-foreground">{t('webViewer.cert.advice')}</p>

        <div className="flex flex-wrap gap-2">
          <Button variant={cert.changed ? 'destructive' : 'default'} disabled={busy} onClick={onTrust}>
            {t('webViewer.cert.trust')}
          </Button>
          <Button variant="outline" onClick={onOpenInBrowser}>
            {t('webViewer.openInBrowser')}
          </Button>
        </div>
      </div>
    </div>
  );
}
