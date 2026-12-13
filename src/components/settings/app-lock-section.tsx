import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { isTauri } from '@tauri-apps/api/core';
import { LockKeyhole } from 'lucide-react';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import {
  APP_LOCK_TIMEOUTS, disableAppLock, getAppLock, lockApp, setAppLockOptions, setAppLockPassword, subscribeAppLock,
} from '@/lib/app-lock';
import { settingMatchesQuery } from './shared';
import { appLockError } from '@/lib/app-lock-ui';

function timeoutLabel(t: TFunction, minutes: number): string {
  if (minutes === 0) return t('appLock.settings.never');
  return minutes < 60 ? t('appLock.settings.minutes', { count: minutes }) : t('appLock.settings.hours', { count: minutes / 60 });
}

type Form = 'enable' | 'change' | 'disable' | null;

export function AppLockSection({ query }: { query: string }) {
  const { t } = useTranslation();
  const lock = useSyncExternalStore(subscribeAppLock, getAppLock, getAppLock);
  const [form, setForm] = useState<Form>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [timeout, setTimeoutMinutes] = useState(lock.timeoutMinutes);
  const [onScreenLock, setOnScreenLock] = useState(lock.lockOnScreenLock);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);

  if (!settingMatchesQuery(query, [t('appLock.settings.title'), t('appLock.settings.description'), 'lock password idle timeout screen'])) return null;

  const open = (next: Form) => {
    setForm(next); setCurrent(''); setNext(''); setRepeat(''); setError(null); setMessage('');
    setTimeoutMinutes(lock.timeoutMinutes); setOnScreenLock(lock.lockOnScreenLock);
  };
  const run = async (action: () => Promise<void>, done: string) => {
    setWorking(true); setError(null); setMessage('');
    try {
      await action();
      setForm(null); setCurrent(''); setNext(''); setRepeat('');
      setMessage(done);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setWorking(false); }
  };
  const mismatch = repeat !== '' && next !== repeat;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (form === 'disable') { void run(() => disableAppLock(current), t('appLock.settings.turnedOff')); return; }
    if (next !== repeat) { setError('APP_LOCK_MISMATCH'); return; }
    if (form === 'enable') void run(() => setAppLockPassword(null, next, timeout, onScreenLock), t('appLock.settings.turnedOn'));
    else void run(() => setAppLockPassword(current, next, lock.timeoutMinutes, lock.lockOnScreenLock), t('appLock.settings.changed'));
  };
  const changeOptions = (minutes: number, screen: boolean) => {
    void run(() => setAppLockOptions(minutes, screen), t('appLock.settings.saved'));
  };
  const disabled = working || !isTauri();

  const timeoutSelect = (value: number, onChange: (minutes: number) => void) => (
    <div className="space-y-1.5">
      <Label htmlFor="app-lock-timeout">{t('appLock.settings.timeout')}</Label>
      <select id="app-lock-timeout" value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))}
        className="w-full min-w-0 rounded-md border border-input bg-input-background px-2 py-1.5 text-sm focus-visible:outline-ring">
        {APP_LOCK_TIMEOUTS.map(minutes => <option key={minutes} value={minutes}>{timeoutLabel(t, minutes)}</option>)}
      </select>
    </div>
  );
  const screenCheckbox = (checked: boolean, onChange: (value: boolean) => void) => (
    <div className="flex gap-3 items-center">
      <Checkbox id="app-lock-screen" checked={checked} disabled={disabled} onCheckedChange={value => onChange(value === true)} />
      <Label htmlFor="app-lock-screen">{t('appLock.settings.onScreenLock')}</Label>
    </div>
  );
  const passwordField = (id: string, label: string, value: string, onChange: (value: string) => void, autoComplete: string, invalid = false) => (
    <div className="space-y-1.5"><Label htmlFor={id}>{label}</Label>
      <Input id={id} type="password" required autoComplete={autoComplete} value={value} aria-invalid={invalid}
        onChange={event => onChange(event.target.value)} /></div>
  );

  return (
    <section aria-labelledby="app-lock-heading" className="space-y-4 min-w-0">
      <div className="flex items-start gap-3">
        <LockKeyhole className="size-5 shrink-0 mt-1" aria-hidden="true" />
        <div><h2 id="app-lock-heading" className="text-lg font-semibold">{t('appLock.settings.title')}</h2>
          <p className="text-sm text-muted-foreground mt-1">{t('appLock.settings.description')}</p></div>
      </div>
      <p className="text-xs text-muted-foreground">{t('appLock.settings.limits')}</p>

      {lock.enabled && form === null && (
        <div className="space-y-4">
          {timeoutSelect(lock.timeoutMinutes, minutes => changeOptions(minutes, lock.lockOnScreenLock))}
          {screenCheckbox(lock.lockOnScreenLock, value => changeOptions(lock.timeoutMinutes, value))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled} onClick={() => { void lockApp(); }}>{t('appLock.settings.lockNow')}</Button>
            <Button type="button" variant="outline" disabled={disabled} onClick={() => open('change')}>{t('appLock.settings.change')}</Button>
            <Button type="button" variant="outline" disabled={disabled} onClick={() => open('disable')}>{t('appLock.settings.turnOff')}</Button>
          </div>
        </div>
      )}
      {!lock.enabled && form === null && (
        <Button type="button" disabled={disabled} onClick={() => open('enable')}>{t('appLock.settings.turnOn')}</Button>
      )}

      {form && (
        <form onSubmit={submit} aria-label={t(`appLock.settings.${form === 'enable' ? 'turnOn' : form === 'change' ? 'change' : 'turnOff'}`)}
          className="rounded-lg border p-4 space-y-3">
          <fieldset disabled={disabled} className="space-y-3 min-w-0">
            {form !== 'enable' && passwordField('app-lock-current', t('appLock.settings.current'), current, setCurrent, 'current-password')}
            {form !== 'disable' && passwordField('app-lock-new', t('appLock.settings.password'), next, setNext, 'new-password')}
            {form !== 'disable' && passwordField('app-lock-repeat', t('appLock.settings.repeat'), repeat, setRepeat, 'new-password', mismatch)}
            {form === 'enable' && timeoutSelect(timeout, setTimeoutMinutes)}
            {form === 'enable' && screenCheckbox(onScreenLock, setOnScreenLock)}
            {form === 'enable' && <p className="text-xs text-muted-foreground">{t('appLock.settings.forgotten')}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant={form === 'disable' ? 'destructive' : 'default'}>
                {t(`appLock.settings.${form === 'enable' ? 'turnOn' : form === 'change' ? 'change' : 'turnOff'}`)}
              </Button>
              <Button type="button" variant="outline" onClick={() => open(null)}>{t('common.cancel')}</Button>
            </div>
          </fieldset>
        </form>
      )}
      {(error || mismatch) && <p role="alert" className="text-sm text-destructive">{appLockError(t, error ?? 'APP_LOCK_MISMATCH')}</p>}
      <p role="status" className="text-sm">{working ? t('appLock.settings.working') : message}</p>
    </section>
  );
}
