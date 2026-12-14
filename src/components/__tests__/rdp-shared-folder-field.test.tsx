import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ open: vi.fn(), error: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }));
vi.mock('@/lib/notifications', () => ({ notify: { error: mocks.error } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, opts?: { name?: string }) => (opts?.name ? `${key}:${opts.name}` : key) }),
}));

import { RdpSharedFolderField } from '../rdp-shared-folder-field';
import { sharedFolderName } from '@/lib/rdp-shared-folder';

describe('RdpSharedFolderField', () => {
  beforeEach(() => vi.clearAllMocks());

  it('chooses a folder, names the drive after it, and stops sharing', async () => {
    const onChange = vi.fn();
    mocks.open.mockResolvedValue('/Users/me/Work Files');
    const view = render(<RdpSharedFolderField onChange={onChange} />);
    expect(screen.getByText('connectionDialog.rdp.sharedFolderNoneHint')).toBeTruthy();
    expect(screen.queryByText('connectionDialog.rdp.sharedFolderStop')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByText('connectionDialog.rdp.sharedFolderChoose')); });
    expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ directory: true, multiple: false }));
    expect(onChange).toHaveBeenCalledWith('/Users/me/Work Files');

    view.rerender(<RdpSharedFolderField value="/Users/me/Work Files" onChange={onChange} />);
    expect(screen.getByText('connectionDialog.rdp.sharedFolderHint:Work Files')).toBeTruthy();
    fireEvent.click(screen.getByText('connectionDialog.rdp.sharedFolderStop'));
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('keeps the folder when the picker is cancelled and reports a picker failure', async () => {
    const onChange = vi.fn();
    render(<RdpSharedFolderField value="/srv/share" onChange={onChange} />);
    mocks.open.mockResolvedValueOnce(null);
    await act(async () => { fireEvent.click(screen.getByText('connectionDialog.rdp.sharedFolderChoose')); });
    mocks.open.mockRejectedValueOnce(new Error('denied'));
    await act(async () => { fireEvent.click(screen.getByText('connectionDialog.rdp.sharedFolderChoose')); });
    expect(onChange).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledOnce();
  });

  it('names a drive after the last folder of the path', () => {
    expect(sharedFolderName('/Users/me/Downloads/')).toBe('Downloads');
    expect(sharedFolderName('/')).toBe('r-shell');
  });
});
