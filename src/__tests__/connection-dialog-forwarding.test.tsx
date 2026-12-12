/** Local port forwards are edited on the SSH connection's Forwarding tab and saved with it. */
import '@testing-library/jest-dom/vitest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConnectionDialog } from '../components/connection-dialog';
import { ConnectionStorageManager } from '../lib/connection-storage';

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock('../lib/connection-profiles', () => ({
  ConnectionProfileManager: {
    getProfiles: vi.fn(() => []),
  },
}));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  readText: vi.fn().mockResolvedValue(''),
  writeText: vi.fn().mockResolvedValue(undefined),
}));

import { invoke } from '@tauri-apps/api/core';

const mockInvoke = invoke as unknown as ReturnType<typeof vi.fn>;

/** Deterministic seal/open test-double (base64 round-trip). */
function seal(plaintext: string): string {
  return `v1:test:${btoa(encodeURIComponent(plaintext))}`;
}

const forward = { id: 'f1', bindAddress: '127.0.0.1', bindPort: 13389, targetHost: '192.168.16.2', targetPort: 3389, enabled: true };
const connection = {
  id: 'conn-1', name: 'Gateway', host: 'gw.example', port: 22, username: 'admin',
  protocol: 'SSH' as const, authMethod: 'password' as const, password: seal('pw'),
};

function renderEditDialog(editing: Record<string, unknown> = connection, onSave = vi.fn()) {
  render(
    <ConnectionDialog open={true} onOpenChange={vi.fn()} onConnect={vi.fn()} onSave={onSave}
      editingConnection={editing as typeof connection} />,
  );
  return onSave;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mockInvoke.mockImplementation(async (command: string, args?: { secret?: string; sealed?: string }) => {
    if (command === 'credential_seal') return seal(args?.secret ?? '');
    if (command === 'credential_open') return decodeURIComponent(atob((args?.sealed ?? '').split(':')[2] ?? ''));
    return {};
  });
});

describe('ConnectionDialog port forwarding', () => {
  it('saves a forward added on the Forwarding tab', async () => {
    ConnectionStorageManager.saveConnectionWithId('conn-1', connection);
    const onSave = renderEditDialog();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Forwarding' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add forward' }));
    fireEvent.change(screen.getByLabelText('Local port of forward 1'), { target: { value: '13389' } });
    fireEvent.change(screen.getByLabelText('Destination host of forward 1'), { target: { value: '192.168.16.2' } });
    fireEvent.change(screen.getByLabelText('Destination port of forward 1'), { target: { value: '3389' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(ConnectionStorageManager.getConnection('conn-1')?.portForwards).toEqual([
      expect.objectContaining({ bindAddress: '127.0.0.1', bindPort: 13389, targetHost: '192.168.16.2', targetPort: 3389, enabled: true }),
    ]);
  });

  it('shows saved forwards and drops an unfinished one on save', async () => {
    const saved = { ...connection, portForwards: [forward] };
    ConnectionStorageManager.saveConnectionWithId('conn-1', saved);
    const onSave = renderEditDialog(saved);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Forwarding' }));
    expect(await screen.findByLabelText('Destination host of forward 1')).toHaveValue('192.168.16.2');
    fireEvent.click(screen.getByRole('button', { name: 'Add forward' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(ConnectionStorageManager.getConnection('conn-1')?.portForwards).toEqual([forward]);
  });

  it('has no Forwarding tab for other protocols', () => {
    renderEditDialog({ ...connection, protocol: 'SFTP' });
    expect(screen.queryByRole('tab', { name: 'Forwarding' })).toBeNull();
  });
});
