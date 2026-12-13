import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/lib/i18n';
import type { SyncPreview, SyncStatus } from '@/lib/config-sync/types';
import { DEFAULT_SYNC_OPTIONS } from '@/lib/config-sync/types';

const { ipc, toast } = vi.hoisted(() => {
  const toast = Object.assign(vi.fn(), { warning: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn(), dismiss: vi.fn() });
  return { ipc: vi.fn(), toast };
});
vi.mock('sonner', () => ({ toast }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/core', async importActual => ({
  ...await importActual<typeof import('@tauri-apps/api/core')>(), invoke: ipc, isTauri: () => true,
}));

let preview: SyncPreview;
let prepareError: string | null;
beforeEach(() => {
  vi.resetModules(); localStorage.clear(); ipc.mockReset(); vi.clearAllMocks();
  const status: SyncStatus = { options: { ...DEFAULT_SYNC_OPTIONS, enabled: true }, initialized: true, hasSecret: true,
    hasSessionToken: false, lastAppliedId: null, unlocked: true };
  preview = { planId: 'plan', firstSync: false, upgradeRequired: false, changes: [],
    snapshot: { version: 1, vaultId: 'v', revision: 1, records: {}, tombstones: [] },
    conflicts: [{ key: 'settings/theme', local: 'dark', remote: 'light' }] };
  prepareError = null;
  ipc.mockImplementation(async (name: string) => {
    if (name === 'config_sync_status') return status;
    if (name === 'config_sync_recovery') return null;
    if (name === 'config_sync_prepare') { if (prepareError) throw new Error(prepareError); return structuredClone(preview); }
    throw new Error(name);
  });
});
afterEach(() => { cleanup(); });

async function mount() {
  const sync = await import('@/lib/config-sync/controller');
  const { ConfigSyncRuntime } = await import('../config-sync-review');
  await sync.refreshSyncStatus();
  render(<ConfigSyncRuntime />);
  return sync;
}

describe('stuck sync alert', () => {
  it('stays on screen while a conflict waits and goes once it is settled', async () => {
    const sync = await mount();
    await act(() => sync.prepareSync(false));
    expect(toast.warning).toHaveBeenCalledWith('Changes need your review', expect.objectContaining({
      id: 'config-sync-attention', duration: Infinity,
      description: expect.stringContaining('Automatic sync has stopped until this is resolved.'),
    }));
    act(() => sync.discardSyncPreview());
    expect(toast.dismiss).toHaveBeenCalledWith('config-sync-attention');
  });

  it('stays on screen for an error that will not clear on its own, with a way to retry', async () => {
    const sync = await mount();
    prepareError = 'SYNC_DECRYPT';
    await act(() => sync.prepareSync(false));
    const [, options] = toast.warning.mock.calls[toast.warning.mock.calls.length - 1];
    expect(options).toMatchObject({ id: 'config-sync-attention', duration: Infinity, action: { label: 'Try again' } });
  });

  it('shows a passing network error briefly', async () => {
    const sync = await mount();
    prepareError = 'SYNC_NETWORK';
    await act(() => sync.prepareSync(false));
    const [, options] = toast.warning.mock.calls[toast.warning.mock.calls.length - 1];
    expect(options).toMatchObject({ id: 'config-sync-attention' });
    expect(options).not.toHaveProperty('duration');
  });
});
