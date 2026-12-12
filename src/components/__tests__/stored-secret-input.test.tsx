import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REVEAL_MS, StoredSecretInput } from '../stored-secret-input';

function renderField(onReveal?: () => Promise<string>) {
  const onChange = vi.fn();
  render(
    <StoredSecretInput id="pw" label="Password" value="" onChange={onChange} saved encrypted
      removed={false} onRemovedChange={() => {}} savingDisabled={false} onReveal={onReveal} />,
  );
  return { field: () => document.getElementById('pw') as HTMLInputElement };
}

describe('StoredSecretInput Show', () => {
  afterEach(() => vi.useRealTimers());

  it('decrypts only on request and hides again', async () => {
    const onReveal = vi.fn(() => Promise.resolve('hunter2'));
    const { field } = renderField(onReveal);
    expect(field().value).toBe('');
    expect(onReveal).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    await waitFor(() => expect(field().value).toBe('hunter2'));
    expect(onReveal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Hide Password' }));
    expect(field().value).toBe('');
  });

  it('masks the value again after a while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { field } = renderField(() => Promise.resolve('hunter2'));
    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    await waitFor(() => expect(field().value).toBe('hunter2'));
    // Let React run the effect that starts the timer before moving the clock.
    await act(async () => {});
    act(() => { vi.advanceTimersByTime(REVEAL_MS); });
    expect(field().value).toBe('');
  });

  it('hides the value when changing it', async () => {
    const { field } = renderField(() => Promise.resolve('hunter2'));
    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    await waitFor(() => expect(field().value).toBe('hunter2'));
    fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel changing Password' }));
    expect(field().value).toBe('');
  });

  it('reports a failed decrypt without showing anything', async () => {
    const { field } = renderField(() => Promise.reject(new Error('keychain locked')));
    fireEvent.click(screen.getByRole('button', { name: 'Show Password' }));
    await waitFor(() => expect(screen.getByText(/couldn't decrypt/i)).toBeTruthy());
    expect(field().value).toBe('');
  });

  it('has no Show button without a way to decrypt', () => {
    renderField();
    expect(screen.queryByRole('button', { name: 'Show Password' })).toBeNull();
  });
});
