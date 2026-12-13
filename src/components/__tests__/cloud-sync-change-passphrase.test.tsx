import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudSyncSection } from '../settings/cloud-sync-section';
import { refreshSyncStatus } from '@/lib/config-sync/controller';
import { DEFAULT_SYNC_OPTIONS, type SyncStatus } from '@/lib/config-sync/types';

const { ipc } = vi.hoisted(() => ({ ipc: vi.fn() }));
vi.mock('@tauri-apps/api/core', async importActual => ({
  ...await importActual<typeof import('@tauri-apps/api/core')>(), invoke: ipc, isTauri: () => true,
}));

let status: SyncStatus;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const changeCalls = () => ipc.mock.calls.filter(([name]) => name === 'config_sync_change_passphrase');
beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear(); ipc.mockReset();
  status = { options: { ...DEFAULT_SYNC_OPTIONS, enabled: true, target: { kind: 'folder', path: '/sync' } },
    initialized: true, hasSecret: false, hasSessionToken: false, lastAppliedId: 'x', unlocked: true };
  ipc.mockImplementation(async (name, args) => {
    if (name === 'config_sync_status') return status;
    if (name === 'config_sync_change_passphrase') {
      if ((args as { current: string }).current !== 'old phrase') throw new Error('SYNC_DECRYPT');
      return status;
    }
    throw new Error(name);
  });
  await refreshSyncStatus();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const openForm = () => {
  render(<CloudSyncSection query="" onSync={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Change passphrase' }));
};
const fill = (current: string, next: string, repeat = next) => {
  type('Current passphrase', current); type('New passphrase', next); type('Repeat new passphrase', repeat);
};

describe('changing the sync passphrase', () => {
  it('re-encrypts with the new passphrase and says to enter it on the other devices', async () => {
    openForm();
    fill('old phrase', 'new phrase');
    fireEvent.click(screen.getByRole('button', { name: 'Change passphrase' }));
    await screen.findByText('Passphrase changed. Enter the new passphrase on your other devices.');
    expect(changeCalls()).toEqual([['config_sync_change_passphrase', { current: 'old phrase', next: 'new phrase' }]]);
    expect(screen.queryByLabelText('Current passphrase')).toBeNull();
  });

  it('does not send new passphrases that do not match', () => {
    openForm();
    fill('old phrase', 'new phrase', 'new phrasd');
    expect(screen.getByRole('alert').textContent).toBe('The new passphrases do not match.');
    fireEvent.click(screen.getByRole('button', { name: 'Change passphrase' }));
    expect(changeCalls()).toHaveLength(0);
  });

  it('keeps the form open with the reason when the current passphrase is wrong', async () => {
    openForm();
    fill('wrong', 'new phrase');
    fireEvent.click(screen.getByRole('button', { name: 'Change passphrase' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/^The passphrase is incorrect/));
    expect((screen.getByLabelText('New passphrase') as HTMLInputElement).value).toBe('new phrase');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Current passphrase')).toBeNull();
  });

  it('is offered only once this device has synced', async () => {
    status = { ...status, initialized: false };
    await act(refreshSyncStatus);
    render(<CloudSyncSection query="" onSync={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Change passphrase' })).toBeNull();
  });
});
