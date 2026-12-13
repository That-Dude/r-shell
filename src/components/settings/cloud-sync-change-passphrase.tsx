import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { changeSyncPassphrase } from '@/lib/config-sync/controller';

/** Re-encrypts the shared sync file under a new passphrase. */
export function CloudSyncChangePassphrase({ disabled, errorMessage }: {
  disabled: boolean;
  errorMessage: (code: string) => string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const close = () => { setOpen(false); setCurrent(''); setNext(''); setRepeat(''); setError(null); };
  const mismatch = repeat !== '' && next !== repeat;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (next !== repeat) { setError('SYNC_PASSPHRASE_MISMATCH'); return; }
    setWorking(true); setError(null); setMessage('');
    try {
      await changeSyncPassphrase(current, next);
      close();
      setMessage(t('cloudSync.changePassphrase.done'));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setWorking(false); }
  };

  if (!open) {
    return (
      <div className="space-y-2">
        <Button type="button" variant="outline" disabled={disabled} onClick={() => { setMessage(''); setOpen(true); }}>
          <KeyRound className="size-4 mr-2" aria-hidden="true" />{t('cloudSync.changePassphrase.open')}
        </Button>
        {message && <p role="status" className="text-sm">{message}</p>}
      </div>
    );
  }
  const busy = disabled || working;
  return (
    <form onSubmit={event => { void submit(event); }} aria-labelledby="cloud-sync-change-heading" className="rounded-lg border p-4 space-y-4">
      <div>
        <h3 id="cloud-sync-change-heading" className="text-sm font-medium">{t('cloudSync.changePassphrase.title')}</h3>
        <p className="text-xs text-muted-foreground mt-1">{t('cloudSync.changePassphrase.hint')}</p>
      </div>
      <fieldset disabled={busy} className="space-y-3 min-w-0">
        <legend className="sr-only">{t('cloudSync.changePassphrase.title')}</legend>
        <div className="space-y-1.5"><Label htmlFor="cloud-sync-current-passphrase">{t('cloudSync.changePassphrase.current')}</Label>
          <Input id="cloud-sync-current-passphrase" type="password" required autoComplete="section-sync current-password"
            value={current} onChange={event => setCurrent(event.target.value)} /></div>
        <div className="space-y-1.5"><Label htmlFor="cloud-sync-new-passphrase">{t('cloudSync.changePassphrase.next')}</Label>
          <Input id="cloud-sync-new-passphrase" type="password" required autoComplete="section-sync new-password"
            value={next} onChange={event => setNext(event.target.value)} /></div>
        <div className="space-y-1.5"><Label htmlFor="cloud-sync-repeat-passphrase">{t('cloudSync.changePassphrase.repeat')}</Label>
          <Input id="cloud-sync-repeat-passphrase" type="password" required autoComplete="section-sync new-password"
            aria-invalid={mismatch} value={repeat} onChange={event => setRepeat(event.target.value)} /></div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{t('cloudSync.changePassphrase.submit')}</Button>
          <Button type="button" variant="outline" onClick={close}>{t('common.cancel')}</Button>
        </div>
      </fieldset>
      {(error || mismatch) && <p role="alert" className="text-sm text-destructive">{errorMessage(error ?? 'SYNC_PASSPHRASE_MISMATCH')}</p>}
      {working && <p role="status" className="text-sm">{t('cloudSync.busy')}</p>}
    </form>
  );
}
