import { beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

const invokeMock = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

import { normalizeWebUrl } from '../web-url';
import { createWebTab } from '../web-tab';
import { isNativeViewBlocked } from '../use-native-overlay-guard';
import { connectionHasCredentials, ConnectionStorageManager, type ConnectionData } from '../connection-storage';
import { terminalGroupReducer, createDefaultState } from '../terminal-group-reducer';
import { getDefaultPort, getAuthMethods, isWebProtocol } from '../protocol-config';

describe('normalizeWebUrl', () => {
  it('adds https:// to bare addresses', () => {
    expect(normalizeWebUrl('grafana.example.com')).toEqual({
      ok: true, url: 'https://grafana.example.com/', host: 'grafana.example.com', port: 443,
    });
    expect(normalizeWebUrl('localhost:8080/admin')).toMatchObject({
      ok: true, url: 'https://localhost:8080/admin', host: 'localhost', port: 8080,
    });
  });

  it('keeps explicit http and https', () => {
    expect(normalizeWebUrl('  http://10.0.0.5/x  ')).toMatchObject({ ok: true, url: 'http://10.0.0.5/x', port: 80 });
    expect(normalizeWebUrl('HTTPS://Example.com:8443')).toMatchObject({ ok: true, host: 'example.com', port: 8443 });
  });

  it('rejects other schemes, empty input and the app origin', () => {
    expect(normalizeWebUrl('')).toEqual({ ok: false, error: 'empty' });
    expect(normalizeWebUrl('   ')).toEqual({ ok: false, error: 'empty' });
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com', 'tauri://localhost', 'data:text/html,x', 'mailto:a@b.c']) {
      expect(normalizeWebUrl(url)).toEqual({ ok: false, error: 'scheme' });
    }
    expect(normalizeWebUrl('http://tauri.localhost/')).toEqual({ ok: false, error: 'appOrigin' });
    expect(normalizeWebUrl('https://exa mple.com')).toEqual({ ok: false, error: 'invalid' });
  });

  it('only ever returns http(s) URLs with a host', () => {
    fc.assert(fc.property(fc.string(), (input) => {
      const result = normalizeWebUrl(input);
      if (!result.ok) return;
      const url = new URL(result.url);
      expect(['http:', 'https:']).toContain(url.protocol);
      expect(url.hostname).not.toBe('');
      expect(result.host).toBe(url.hostname);
    }));
  });

  it('is idempotent', () => {
    fc.assert(fc.property(fc.webUrl(), (input) => {
      const first = normalizeWebUrl(input);
      if (!first.ok) return;
      expect(normalizeWebUrl(first.url)).toEqual(first);
    }));
  });
});

describe('Web protocol config', () => {
  it('needs no credentials and defaults to 443', () => {
    expect(isWebProtocol('Web')).toBe(true);
    expect(isWebProtocol('SSH')).toBe(false);
    expect(getDefaultPort('Web')).toBe(443);
    expect(getAuthMethods('Web')).toEqual([]);
    const web: ConnectionData = {
      id: 'w1', name: 'Grafana', host: 'grafana.example.com', port: 443, username: '',
      protocol: 'Web', url: 'https://grafana.example.com/', createdAt: new Date().toISOString(),
    };
    expect(connectionHasCredentials(web)).toBe(true);
  });
});

describe('Web tabs', () => {
  it('start connected with the page to load', () => {
    expect(createWebTab({ id: 't1', name: 'Grafana', url: 'https://g/', host: 'g', originalConnectionId: 'c1' })).toEqual({
      id: 't1', name: 'Grafana', tabType: 'web', protocol: 'Web', host: 'g', webUrl: 'https://g/',
      originalConnectionId: 'c1', connectionStatus: 'connected', reconnectCount: 0,
    });
  });

  it('UPDATE_WEB_URL records the current page', () => {
    let state = createDefaultState();
    state = terminalGroupReducer(state, {
      type: 'ADD_TAB', groupId: state.activeGroupId, tab: createWebTab({ id: 't1', name: 'G', url: 'https://a/' }),
    });
    const next = terminalGroupReducer(state, { type: 'UPDATE_WEB_URL', tabId: 't1', url: 'https://a/b' });
    expect(next.groups[next.activeGroupId].tabs[0].webUrl).toBe('https://a/b');
    // Same URL: no new state object (avoids re-saving the layout).
    expect(terminalGroupReducer(next, { type: 'UPDATE_WEB_URL', tabId: 't1', url: 'https://a/b' })).toBe(next);
    expect(terminalGroupReducer(next, { type: 'UPDATE_WEB_URL', tabId: 'missing', url: 'x' })).toBe(next);
  });
});

describe('deleting a Web connection', () => {
  beforeEach(() => {
    localStorage.clear();
    invokeMock.mockClear();
  });

  it('clears its cookie store', () => {
    ConnectionStorageManager.saveConnectionWithId('web-1', {
      name: 'Grafana', host: 'g', port: 443, username: '', protocol: 'Web', url: 'https://g/',
    });
    ConnectionStorageManager.saveConnectionWithId('ssh-1', {
      name: 'Box', host: 'b', port: 22, username: 'u', protocol: 'SSH',
    });
    expect(ConnectionStorageManager.deleteConnection('web-1')).toBe(true);
    expect(ConnectionStorageManager.deleteConnection('ssh-1')).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('web_clear_profile', { profileId: 'web-1' });
  });
});

describe('isNativeViewBlocked', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.body.removeAttribute('data-scroll-locked');
  });

  const host = () => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500);
    document.body.appendChild(el);
    return el;
  };

  it('is clear with nothing open', () => {
    expect(isNativeViewBlocked(host())).toBe(false);
  });

  it.each([
    '<div role="dialog" data-state="open"></div>',
    '<div role="alertdialog" data-state="open"></div>',
    '<div data-radix-popper-content-wrapper></div>',
    '<div data-tab-drag-ghost></div>',
    '<div data-separator="active"></div>',
  ])('blocks for %s', (html) => {
    const el = host();
    document.body.insertAdjacentHTML('beforeend', html);
    expect(isNativeViewBlocked(el)).toBe(true);
  });

  it('ignores closed dialogs and a focused separator', () => {
    const el = host();
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog" data-state="closed"></div><div data-separator="focus"></div>');
    expect(isNativeViewBlocked(el)).toBe(false);
  });

  it('blocks while a modal locks scrolling', () => {
    const el = host();
    document.body.setAttribute('data-scroll-locked', '1');
    expect(isNativeViewBlocked(el)).toBe(true);
  });

  it('blocks for toasts only where they overlap the view', () => {
    const el = host();
    const toast = document.createElement('li');
    toast.setAttribute('data-sonner-toast', '');
    toast.getBoundingClientRect = () => new DOMRect(600, 600, 300, 60);
    document.body.appendChild(toast);
    expect(isNativeViewBlocked(el)).toBe(false);
    toast.getBoundingClientRect = () => new DOMRect(400, 450, 300, 60);
    expect(isNativeViewBlocked(el)).toBe(true);
  });
});
