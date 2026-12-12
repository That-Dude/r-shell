import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();
const invokeMock = vi.fn((command: string, _args?: unknown) => Promise.resolve(
  command === 'web_open' ? { persistentCookies: true }
    : command === 'credential_open' ? 'hunter2'
      : undefined));

vi.mock('@tauri-apps/api/core', () => ({ invoke: (command: string, args?: unknown) => invokeMock(command, args) }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: Handler) => {
    handlers.set(name, handler);
    return Promise.resolve(() => handlers.delete(name));
  },
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(() => Promise.resolve()) }));

import { WebViewer } from '../web-viewer';
import { ConnectionStorageManager } from '@/lib/connection-storage';

class NoopResizeObserver {
  observe() {}
  disconnect() {}
}

const cert = {
  tabId: 'tab-1',
  host: '192.168.10.10',
  port: 8006,
  fingerprint: 'ab'.repeat(32),
  subject: 'O=Proxmox Virtual Environment, CN=pve1',
  issuer: 'CN=Proxmox Virtual Environment',
  notBefore: 'Oct  9 11:37:24 2025 GMT',
  notAfter: 'Oct  9 11:37:24 2027 GMT',
  names: ['192.168.10.10', 'pve1'],
  nameMismatch: false,
  changed: false,
};

function emit(name: string, payload: unknown) {
  act(() => handlers.get(name)?.({ payload }));
}

describe('WebViewer certificate handling', () => {
  beforeEach(() => {
    handlers.clear();
    invokeMock.mockClear();
    vi.stubGlobal('ResizeObserver', NoopResizeObserver);
  });

  const renderViewer = async () => {
    render(
      <WebViewer tabId="tab-1" connectionName="PVE" url="https://192.168.10.10:8006/"
        profileId="conn-1" isVisible onUrlChange={() => {}} />,
    );
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_open', expect.objectContaining({ tabId: 'tab-1' })));
    await waitFor(() => expect(handlers.has('web-tab-cert-error')).toBe(true));
  };

  it('hides the page, shows the certificate and trusts exactly that certificate', async () => {
    await renderViewer();
    emit('web-tab-cert-error', cert);

    expect(screen.getByText(/certificate isn't trusted/i)).toBeTruthy();
    expect(screen.getByText(/AB:AB:AB/)).toBeTruthy();
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_set_visible', { tabId: 'tab-1', visible: false }));

    fireEvent.click(screen.getByRole('button', { name: /trust this certificate/i }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_trust_certificate', {
      tabId: 'tab-1', host: '192.168.10.10', port: 8006, fingerprint: cert.fingerprint,
    }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_navigate', { tabId: 'tab-1', url: 'https://192.168.10.10:8006/' }));
    expect(screen.queryByText(/certificate isn't trusted/i)).toBeNull();
  });

  it('ignores events for other tabs', async () => {
    await renderViewer();
    emit('web-tab-cert-error', { ...cert, tabId: 'tab-2' });
    expect(screen.queryByText(/certificate isn't trusted/i)).toBeNull();
  });

  it('warns more strongly when the certificate changed', async () => {
    await renderViewer();
    emit('web-tab-cert-error', { ...cert, changed: true });
    expect(screen.getByText(/certificate has changed/i)).toBeTruthy();
  });

  it('shows load errors and retries the failed address', async () => {
    await renderViewer();
    emit('web-tab-load-error', { tabId: 'tab-1', code: -1004, message: 'Could not connect to the server.', url: 'https://192.168.10.10:8006/x' });
    expect(screen.getByText('Could not connect to the server.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_navigate', { tabId: 'tab-1', url: 'https://192.168.10.10:8006/x' }));
  });

  it('offers to stop trusting a pinned certificate', async () => {
    await renderViewer();
    emit('web-tab-cert-pinned', { tabId: 'tab-1', host: '192.168.10.10', port: 8006, fingerprint: cert.fingerprint });
    fireEvent.click(screen.getByRole('button', { name: /trusted certificate/i }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_forget_certificate', { host: '192.168.10.10', port: 8006 }));
  });
});

describe('WebViewer login autofill', () => {
  beforeEach(() => {
    handlers.clear();
    invokeMock.mockClear();
    localStorage.clear();
    vi.stubGlobal('ResizeObserver', NoopResizeObserver);
  });

  it('passes the saved login, decrypted, to web_open', async () => {
    ConnectionStorageManager.saveConnectionWithId('conn-1', {
      name: 'PVE', protocol: 'Web', url: 'https://192.168.10.10:8006/', host: '192.168.10.10', port: 8006,
      username: 'root', password: 'v1:nonce:ciphertext',
    });
    render(<WebViewer tabId="tab-1" connectionName="PVE" url="https://192.168.10.10:8006/"
      profileId="conn-1" isVisible onUrlChange={() => {}} />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_open', expect.objectContaining({
      autofill: { url: 'https://192.168.10.10:8006/', username: 'root', password: 'hunter2' },
    })));
  });

  it('sends no login for unsaved connections', async () => {
    render(<WebViewer tabId="tab-1" connectionName="PVE" url="https://192.168.10.10:8006/"
      profileId={null} isVisible onUrlChange={() => {}} />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('web_open', expect.objectContaining({ autofill: null })));
  });
});
