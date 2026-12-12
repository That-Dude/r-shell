import { beforeEach, describe, expect, it } from 'vitest';
// The exact script web_tabs.rs runs in Web tab pages.
import script from '../../../src-tauri/src/web_autofill.js?raw';

type Config = { origin: string; username: string; password: string };

function run(config: Partial<Config> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('config', script)({ origin: location.origin, username: 'root', password: 's3cret', ...config });
}

const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;

describe('web_autofill.js', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as Record<string, unknown>).__rshellAutofillDone;
  });

  it('fills the password and the text box before it, with input events', () => {
    document.body.innerHTML = `
      <form><input id="search" type="search">
        <input id="user" name="username"><input id="pw" type="password"></form>`;
    const events: string[] = [];
    input('#user').addEventListener('input', () => events.push('user'));
    input('#pw').addEventListener('change', () => events.push('pw'));
    run();
    expect(input('#user').value).toBe('root');
    expect(input('#pw').value).toBe('s3cret');
    expect(input('#search').value).toBe('');
    expect(events).toEqual(['user', 'pw']);
  });

  it('does nothing on another origin', () => {
    document.body.innerHTML = '<input id="user"><input id="pw" type="password">';
    run({ origin: 'https://evil.example' });
    expect(input('#user').value).toBe('');
    expect(input('#pw').value).toBe('');
  });

  it('waits for a login form drawn after load', async () => {
    run();
    document.body.innerHTML = '<div><input id="user" type="text"><input id="pw" type="password"></div>';
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(input('#user').value).toBe('root');
    expect(input('#pw').value).toBe('s3cret');
  });

  it('skips hidden and disabled password boxes and keeps typed values', () => {
    document.body.innerHTML = `
      <input id="decoy" type="password" style="display:none">
      <input id="off" type="password" disabled>
      <input id="user" value="admin"><input id="pw" type="password">`;
    run();
    expect(input('#decoy').value).toBe('');
    expect(input('#off').value).toBe('');
    expect(input('#user').value).toBe('admin');
    expect(input('#pw').value).toBe('s3cret');
  });

  it('fills once per page load', () => {
    document.body.innerHTML = '<input id="user"><input id="pw" type="password">';
    run();
    input('#pw').value = '';
    run();
    expect(input('#pw').value).toBe('');
  });

  it('falls back to a username-like box when none precedes the password', () => {
    document.body.innerHTML = '<input id="pw" type="password"><input id="login" name="login">';
    run();
    expect(input('#login').value).toBe('root');
  });
});
