import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/**
 * The app lock: an optional password that covers every window at startup,
 * after a period without input, and when the screen locks. The backend keeps
 * the password hash and whether the app is locked, so all windows agree and a
 * reloaded window stays locked. It covers the window only; it encrypts nothing.
 */
export interface AppLockStatus {
  enabled: boolean;
  locked: boolean;
  /** 0 turns the idle timeout off. */
  timeoutMinutes: number;
  lockOnScreenLock: boolean;
}

interface Activity {
  /** Seconds since the last input anywhere on the desktop, when known. */
  idleSeconds: number | null;
  screenLocked: boolean;
}

export const APP_LOCK_TIMEOUTS = [0, 1, 5, 10, 15, 30, 60, 120, 240] as const;
export const APP_LOCK_CHECK_MS = 5_000;
const DISABLED: AppLockStatus = { enabled: false, locked: false, timeoutMinutes: 15, lockOnScreenLock: true };

let status: AppLockStatus = DISABLED;
const listeners = new Set<() => void>();
let lastInput = Date.now();

function update(next: AppLockStatus) {
  status = next;
  for (const listener of listeners) listener();
}

export const getAppLock = (): AppLockStatus => status;
export const isAppLocked = (): boolean => status.enabled && status.locked;
export function subscribeAppLock(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Before the first paint, so a locked app never shows its contents. */
export async function loadAppLock(): Promise<void> {
  if (!isTauri()) return;
  try {
    update(await invoke<AppLockStatus>('app_lock_status'));
  } catch {
    // Unreadable lock settings keep the app locked; unlocking then explains why.
    update({ ...DISABLED, enabled: true, locked: true });
  }
  // Another window locked, unlocked or changed the settings. Without this
  // the window still locks on its own; it just won't follow the others.
  await listen<AppLockStatus>('app-lock-changed', event => update(event.payload)).catch(() => {});
}

export async function lockApp(): Promise<void> {
  if (!status.enabled || status.locked) return;
  update({ ...status, locked: true });
  update(await invoke<AppLockStatus>('app_lock_lock'));
}

/** Rejects with APP_LOCK_WRONG_PASSWORD. */
export async function unlockApp(password: string): Promise<void> {
  update(await invoke<AppLockStatus>('app_lock_unlock', { password }));
  lastInput = Date.now();
}

export async function setAppLockPassword(current: string | null, next: string, timeoutMinutes: number, lockOnScreenLock: boolean): Promise<void> {
  update(await invoke<AppLockStatus>('app_lock_set_password', { current, next, timeoutMinutes, lockOnScreenLock }));
}

export async function setAppLockOptions(timeoutMinutes: number, lockOnScreenLock: boolean): Promise<void> {
  update(await invoke<AppLockStatus>('app_lock_set_options', { timeoutMinutes, lockOnScreenLock }));
}

export async function disableAppLock(current: string): Promise<void> {
  update(await invoke<AppLockStatus>('app_lock_disable', { current }));
}

/** Whether, given how long the user has been away, the app should lock now. */
export function shouldLock(lock: AppLockStatus, activity: Activity, idleInWindow: number): boolean {
  if (!lock.enabled || lock.locked) return false;
  if (lock.lockOnScreenLock && activity.screenLocked) return true;
  if (lock.timeoutMinutes <= 0) return false;
  // Input inside web pages and remote desktops never reaches this window,
  // so the desktop's own idle time is preferred when the system reports it.
  const idle = activity.idleSeconds ?? idleInWindow;
  return idle >= lock.timeoutMinutes * 60;
}

/** Watch for inactivity and a locked screen. Run in the main window only. */
export function startAppLockMonitor(): () => void {
  if (!isTauri()) return () => {};
  const input = () => { lastInput = Date.now(); };
  const events = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const;
  for (const name of events) window.addEventListener(name, input, { capture: true, passive: true });
  let checking = false;
  const timer = setInterval(() => {
    if (checking || !status.enabled || status.locked) return;
    checking = true;
    invoke<Activity>('app_lock_activity')
      .then(activity => {
        if (shouldLock(status, activity, (Date.now() - lastInput) / 1000)) return lockApp();
      })
      .catch(() => {})
      .finally(() => { checking = false; });
  }, APP_LOCK_CHECK_MS);
  return () => {
    clearInterval(timer);
    for (const name of events) window.removeEventListener(name, input, { capture: true });
  };
}
