import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { LockKeyhole } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { getAppLock, subscribeAppLock, unlockApp } from '@/lib/app-lock';
import { appLockError, makeOthersInert } from '@/lib/app-lock-ui';

export function AppLockScreen() {
  const lock = useSyncExternalStore(subscribeAppLock, getAppLock, getAppLock);
  // Mounted afresh each time, so nothing typed survives an unlock.
  return lock.enabled && lock.locked ? <LockForm /> : null;
}

function LockForm() {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // Whatever had focus (a terminal, a remote desktop) loses it, and with it
    // any keyboard capture.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    inputRef.current?.focus();
    return makeOthersInert(root);
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password || checking) return;
    setChecking(true); setError(null);
    try {
      await unlockApp(password);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setPassword('');
      // The field was disabled while checking; focus it once it is enabled again.
      setTimeout(() => inputRef.current?.focus(), 0);
    } finally { setChecking(false); }
  };

  return createPortal(
    // role="dialog" with data-state="open" also hides native web views, which
    // the OS draws above the page (use-native-overlay-guard.ts).
    <div ref={rootRef} data-app-lock role="dialog" aria-modal="true" data-state="open" aria-labelledby="app-lock-title"
      className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-background text-foreground"
      onMouseDown={event => {
        // Clicking the background keeps the password field focused.
        if (!(event.target instanceof Element) || !event.target.closest('input, button')) event.preventDefault();
      }}>
      <form onSubmit={event => { void submit(event); }} className="w-full max-w-xs space-y-4 p-6 text-center">
        <LockKeyhole className="size-10 mx-auto text-muted-foreground" aria-hidden="true" />
        <h1 id="app-lock-title" className="text-lg font-semibold">{t('appLock.screen.title')}</h1>
        <div className="space-y-1.5 text-left">
          <Label htmlFor="app-lock-password">{t('appLock.screen.password')}</Label>
          <Input ref={inputRef} id="app-lock-password" type="password" autoComplete="current-password"
            value={password} disabled={checking} onChange={event => setPassword(event.target.value)}
            aria-invalid={!!error} aria-describedby={error ? 'app-lock-error' : undefined} />
        </div>
        {error && <p id="app-lock-error" role="alert" className="text-sm text-destructive">{appLockError(t, error)}</p>}
        <Button type="submit" className="w-full" disabled={!password || checking}>
          {checking ? t('appLock.screen.checking') : t('appLock.screen.unlock')}
        </Button>
      </form>
    </div>,
    document.body,
  );
}
