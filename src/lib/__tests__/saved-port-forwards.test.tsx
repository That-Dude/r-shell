import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { forwardsToStart, useSavedPortForwards } from '../use-saved-port-forwards';
import { sshExtendedOptions, type PortForward } from '../ssh-options';
import type { TerminalTab } from '../terminal-group-types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const mockInvoke = vi.mocked(invoke);

const rdp: PortForward = { id: 'f1', bindAddress: '127.0.0.1', bindPort: 13389, targetHost: '192.168.16.2', targetPort: 3389, enabled: true };
const tab = (over: Partial<TerminalTab> = {}): TerminalTab => ({
  id: 'conn-1', name: 'Gateway', protocol: 'SSH', connectionStatus: 'connected', reconnectCount: 0, ...over,
});
const save = (forwards: PortForward[], protocol = 'SSH') => localStorage.setItem('r-shell-connections', JSON.stringify([{
  id: 'conn-1', name: 'Gateway', host: 'gw', port: 22, username: 'u', protocol, createdAt: '2020-01-01', portForwards: forwards,
}]));
const starts = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === 'start_socks_proxy').map(([, args]) => (args as { request: unknown }).request);

beforeEach(() => {
  localStorage.clear();
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue({ success: true, actual_port: 13389 });
});

describe('saved port forwards', () => {
  it('saves only forwards with both ends filled in', () => {
    const half = { ...rdp, id: 'f2', targetHost: ' ' };
    const padded = { ...rdp, id: 'f3', bindPort: 13390, targetHost: ' 10.0.0.5 ' };
    expect(sshExtendedOptions({ portForwards: [rdp, half, padded] }).portForwards).toEqual([rdp, { ...padded, targetHost: '10.0.0.5' }]);
  });

  it('skips disabled forwards and ports already listening', () => {
    const off = { ...rdp, id: 'f2', bindPort: 2222, enabled: false };
    const web = { ...rdp, id: 'f3', bindPort: 8443, targetPort: 443 };
    const running = [{ proxy_id: 'x', connection_id: 'other-tab', bind_address: '127.0.0.1', bind_port: 8443 }];
    expect(forwardsToStart([rdp, off, web], running)).toEqual([rdp]);
  });

  it('starts the connection\'s forwards when its SSH tab connects', async () => {
    save([rdp]);
    renderHook(() => useSavedPortForwards([tab()], vi.fn()));
    await waitFor(() => expect(starts()).toEqual([{
      proxy_id: 'fwd-conn-1:13389', connection_id: 'conn-1', bind_address: '127.0.0.1', bind_port: 13389,
      target_host: '192.168.16.2', target_port: 3389,
    }]));
  });

  it('starts them on the tab\'s own session for a duplicate tab', async () => {
    save([rdp]);
    renderHook(() => useSavedPortForwards([tab({ id: 'conn-1-dup-1', originalConnectionId: 'conn-1' })], vi.fn()));
    await waitFor(() => expect(starts()).toHaveLength(1));
    expect(starts()[0]).toMatchObject({ connection_id: 'conn-1-dup-1' });
  });

  it('waits for the connection and starts again after a reconnect', async () => {
    save([rdp]);
    const { rerender } = renderHook(({ tabs }) => useSavedPortForwards(tabs, vi.fn()), {
      initialProps: { tabs: [tab({ connectionStatus: 'connecting' })] },
    });
    expect(starts()).toHaveLength(0);
    rerender({ tabs: [tab()] });
    await waitFor(() => expect(starts()).toHaveLength(1));
    rerender({ tabs: [tab()] });
    rerender({ tabs: [tab({ connectionStatus: 'connecting', reconnectCount: 1 })] });
    rerender({ tabs: [tab({ reconnectCount: 1 })] });
    await waitFor(() => expect(starts()).toHaveLength(2));
  });

  it('leaves other protocols alone', async () => {
    save([rdp], 'SFTP');
    renderHook(() => useSavedPortForwards([tab({ protocol: 'SFTP', tabType: 'file-browser' })], vi.fn()));
    await new Promise(r => setTimeout(r, 10));
    expect(starts()).toHaveLength(0);
  });

  it('reports a forward that cannot start', async () => {
    save([rdp]);
    mockInvoke.mockResolvedValue({ success: false, error: 'Address already in use' });
    const onError = vi.fn();
    renderHook(() => useSavedPortForwards([tab()], onError));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(rdp, 'Address already in use'));
  });
});
