import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TypedDeleteDialog } from '../typed-delete-dialog';
import { confirmsName } from '@/lib/typed-confirmation';

describe('confirmsName', () => {
  it('accepts the whole name or at least its first four characters, ignoring case', () => {
    expect(confirmsName('Prod Database', 'Prod Database')).toBe(true);
    expect(confirmsName('  prod database ', 'Prod Database')).toBe(true);
    expect(confirmsName('prod', 'Prod Database')).toBe(true);
    expect(confirmsName('Prod D', 'Prod Database')).toBe(true);
  });

  it('refuses too short, wrong or empty entries', () => {
    expect(confirmsName('', 'Prod Database')).toBe(false);
    expect(confirmsName('pro', 'Prod Database')).toBe(false);
    expect(confirmsName('base', 'Prod Database')).toBe(false);
    expect(confirmsName('Prod Databases', 'Prod Database')).toBe(false);
  });

  it('needs all of a name shorter than four characters', () => {
    expect(confirmsName('db', 'db1')).toBe(false);
    expect(confirmsName('DB1', 'db1')).toBe(true);
  });
});

describe('TypedDeleteDialog', () => {
  afterEach(cleanup);

  function renderDialog() {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <TypedDeleteDialog
        open
        onOpenChange={onOpenChange}
        title="Delete Connection?"
        description="Delete it?"
        name="web-server"
        confirmLabel="Delete"
        onConfirm={onConfirm}
      />,
    );
    return { onConfirm, onOpenChange, input: screen.getByRole('textbox'), button: screen.getByRole('button', { name: 'Delete' }) };
  }

  it('keeps Delete locked until the name is typed', () => {
    const { onConfirm, input, button } = renderDialog();
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    fireEvent.change(input, { target: { value: 'web' } });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'WEB-' } });
    expect(button).toHaveProperty('disabled', false);
  });

  it('deletes and closes on the button or Enter once confirmed', () => {
    const { onConfirm, onOpenChange, input, button } = renderDialog();
    fireEvent.change(input, { target: { value: 'web-server' } });
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('starts empty each time it opens', () => {
    const props = {
      onOpenChange: vi.fn(), title: 'Delete?', description: 'Sure?', name: 'web-server',
      confirmLabel: 'Delete', onConfirm: vi.fn(),
    };
    const { rerender } = render(<TypedDeleteDialog open {...props} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'web-server' } });
    rerender(<TypedDeleteDialog open={false} {...props} />);
    rerender(<TypedDeleteDialog open {...props} />);
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveProperty('disabled', true);
  });
});
