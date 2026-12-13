import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppLockScreen } from '../app-lock-screen';
import { makeOthersInert } from '@/lib/app-lock-ui';
import { AppLockSection } from '../settings/app-lock-section';
import { getAppLock, isAppLocked, loadAppLock, lockApp, shouldLock, type AppLockStatus } from '@/lib/app-lock';
import { dispatchShortcutCommand } from '@/lib/keyboard-shortcuts';

const { ipc, emitted } = vi.hoisted(() => ({ ipc: vi.fn(), emitted: { handler: null as null | ((e: { payload: unknown }) => void) } }));
vi.mock('@tauri-apps/api/core', async importActual => ({
  ...await importActual<typeof import('@tauri-apps/api/core')>(), invoke: ipc, isTauri: () => true,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (_name: string, handler: (e: { payload: unknown }) => void) => { emitted.handler = handler; return () => {}; }),
}));

let backend: AppLockStatus;
const PASSWORD = 'open sesame';
beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  ipc.mockReset();
  backend = { enabled: true, locked: true, timeoutMinutes: 15, lockOnScreenLock: true };
  ipc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case 'app_lock_status': return backend;
      case 'app_lock_lock': backend = { ...backend, locked: backend.enabled }; return backend;
      case 'app_lock_unlock':
        if (args.password !== PASSWORD) throw new Error('APP_LOCK_WRONG_PASSWORD');
        backend = { ...backend, locked: false }; return backend;
      case 'app_lock_set_password':
        if (backend.enabled && args.current !== PASSWORD) throw new Error('APP_LOCK_WRONG_PASSWORD');
        backend = { enabled: true, locked: false, timeoutMinutes: args.timeoutMinutes as number, lockOnScreenLock: args.lockOnScreenLock as boolean };
        return backend;
      case 'app_lock_set_options':
        backend = { ...backend, timeoutMinutes: args.timeoutMinutes as number, lockOnScreenLock: args.lockOnScreenLock as boolean };
        return backend;
      case 'app_lock_disable':
        if (args.current !== PASSWORD) throw new Error('APP_LOCK_WRONG_PASSWORD');
        backend = { ...backend, enabled: false, locked: false }; return backend;
      default: throw new Error(name);
    }
  });
  await loadAppLock();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.querySelectorAll('[inert]').forEach(e => e.removeAttribute('inert')); });

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('when to lock', () => {
  const on: AppLockStatus = { enabled: true, locked: false, timeoutMinutes: 5, lockOnScreenLock: true };
  it('uses the desktop idle time, falling back to input in the window', () => {
    expect(shouldLock(on, { idleSeconds: 299, screenLocked: false }, 9999)).toBe(false);
    expect(shouldLock(on, { idleSeconds: 300, screenLocked: false }, 0)).toBe(true);
    expect(shouldLock(on, { idleSeconds: null, screenLocked: false }, 300)).toBe(true);
    expect(shouldLock(on, { idleSeconds: null, screenLocked: false }, 10)).toBe(false);
  });
  it('locks with the screen only when asked to, and never with the timeout off or no password', () => {
    expect(shouldLock(on, { idleSeconds: 0, screenLocked: true }, 0)).toBe(true);
    expect(shouldLock({ ...on, lockOnScreenLock: false }, { idleSeconds: 0, screenLocked: true }, 0)).toBe(false);
    expect(shouldLock({ ...on, timeoutMinutes: 0 }, { idleSeconds: 1e9, screenLocked: false }, 1e9)).toBe(false);
    expect(shouldLock({ ...on, enabled: false }, { idleSeconds: 1e9, screenLocked: true }, 1e9)).toBe(false);
    expect(shouldLock({ ...on, locked: true }, { idleSeconds: 1e9, screenLocked: true }, 1e9)).toBe(false);
  });
  it('stays locked when the lock settings cannot be read', async () => {
    ipc.mockImplementationOnce(async () => { throw new Error('APP_LOCK_STORAGE'); });
    await loadAppLock();
    expect(isAppLocked()).toBe(true);
  });
});

describe('the lock screen', () => {
  it('covers the page, blocks commands, and opens with the right password only', async () => {
    const app = document.createElement('div'); app.id = 'app-root'; document.body.appendChild(app);
    render(<AppLockScreen />);
    expect(screen.getByRole('dialog', { name: 'r-shell is locked' })).toBeTruthy();
    expect(app.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText('Password'));
    // A toast or dialog that opens while locked is unreachable too.
    const late = document.createElement('div'); document.body.appendChild(late);
    await waitFor(() => expect(late.hasAttribute('inert')).toBe(true));
    expect(dispatchShortcutCommand('openSettings')).toBe(false);

    type('Password', 'guess');
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The password is incorrect.');
    expect(isAppLocked()).toBe(true);

    type('Password', PASSWORD);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(app.hasAttribute('inert')).toBe(false);
    expect(late.hasAttribute('inert')).toBe(false);
    app.remove(); late.remove();
  });

  it('follows a lock or unlock from another window', async () => {
    render(<AppLockScreen />);
    act(() => emitted.handler?.({ payload: { ...backend, locked: false } }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => emitted.handler?.({ payload: { ...backend, locked: true } }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('only removes the inert marks it added', () => {
    const root = document.createElement('div');
    const keep = document.createElement('div');
    const already = document.createElement('div'); already.setAttribute('inert', '');
    const other = document.createElement('div');
    root.append(keep, already, other);
    const release = makeOthersInert(keep, root);
    expect(keep.hasAttribute('inert')).toBe(false);
    expect(other.hasAttribute('inert')).toBe(true);
    release();
    expect(other.hasAttribute('inert')).toBe(false);
    expect(already.hasAttribute('inert')).toBe(true);
  });
});

describe('app lock settings', () => {
  beforeEach(async () => {
    backend = { enabled: false, locked: false, timeoutMinutes: 15, lockOnScreenLock: true };
    await loadAppLock();
  });

  it('turns on with a confirmed password and the chosen timeout', async () => {
    render(<AppLockSection query="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on app lock' }));
    type('New password', PASSWORD); type('Repeat new password', 'different');
    expect(screen.getByRole('alert').textContent).toBe('The new passwords do not match.');
    fireEvent.click(screen.getByRole('button', { name: 'Turn on app lock' }));
    expect(ipc).not.toHaveBeenCalledWith('app_lock_set_password', expect.anything());
    type('Repeat new password', PASSWORD);
    fireEvent.change(screen.getByLabelText('Lock after no input for'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on app lock' }));
    await screen.findByText('App lock is on.');
    expect(ipc).toHaveBeenCalledWith('app_lock_set_password', { current: null, next: PASSWORD, timeoutMinutes: 5, lockOnScreenLock: true });
    expect(getAppLock()).toMatchObject({ enabled: true, locked: false, timeoutMinutes: 5 });
  });

  it('changes when it locks, locks now, and turns off only with the password', async () => {
    backend = { enabled: true, locked: false, timeoutMinutes: 15, lockOnScreenLock: true };
    await loadAppLock();
    render(<AppLockSection query="" />);
    fireEvent.change(screen.getByLabelText('Lock after no input for'), { target: { value: '60' } });
    await screen.findByText('Saved.');
    expect(backend.timeoutMinutes).toBe(60);
    expect((screen.getByLabelText('Lock after no input for') as HTMLSelectElement).selectedOptions[0].textContent).toBe('1 hour');

    fireEvent.click(screen.getByRole('button', { name: 'Turn off app lock' }));
    type('Current password', 'wrong');
    fireEvent.click(screen.getByRole('button', { name: 'Turn off app lock' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The password is incorrect.');
    expect(getAppLock().enabled).toBe(true);
    type('Current password', PASSWORD);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off app lock' }));
    await screen.findByText('App lock is off.');
    expect(getAppLock().enabled).toBe(false);
  });

  it('locks every window from the Lock now button', async () => {
    backend = { enabled: true, locked: false, timeoutMinutes: 15, lockOnScreenLock: true };
    await loadAppLock();
    render(<AppLockSection query="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
    await waitFor(() => expect(isAppLocked()).toBe(true));
    expect(ipc).toHaveBeenCalledWith('app_lock_lock');
    await lockApp(); // already locked: no second call
    expect(ipc.mock.calls.filter(([name]) => name === 'app_lock_lock')).toHaveLength(1);
  });
});
