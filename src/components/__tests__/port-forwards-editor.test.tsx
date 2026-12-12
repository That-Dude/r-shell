import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import '@/lib/i18n';
import { PortForwardsEditor } from '../port-forwards-editor';
import type { PortForward } from '@/lib/ssh-options';

function Harness({ initial = [], onValue }: { initial?: PortForward[]; onValue: (v: PortForward[]) => void }) {
  const [value, setValue] = useState<PortForward[]>(initial);
  return <PortForwardsEditor value={value} onChange={v => { setValue(v); onValue(v); }} />;
}

describe('PortForwardsEditor', () => {
  it('adds and fills in a forward', () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add forward' }));
    fireEvent.change(screen.getByLabelText('Local port of forward 1'), { target: { value: '13389' } });
    fireEvent.change(screen.getByLabelText('Destination host of forward 1'), { target: { value: '192.168.16.2' } });
    fireEvent.change(screen.getByLabelText('Destination port of forward 1'), { target: { value: '3389' } });
    expect(onValue).toHaveBeenLastCalledWith([expect.objectContaining({
      bindAddress: '127.0.0.1', bindPort: 13389, targetHost: '192.168.16.2', targetPort: 3389, enabled: true,
    })]);
  });

  it('flags an out-of-range port and a local port used twice', () => {
    const f = { id: 'a', bindAddress: '127.0.0.1', bindPort: 13389, targetHost: 'h', targetPort: 3389, enabled: true };
    render(<Harness initial={[f, { ...f, id: 'b' }]} onValue={vi.fn()} />);
    expect(screen.getAllByText('Another forward already uses this local address and port.')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Local port of forward 2'), { target: { value: '103389' } });
    expect(screen.getByLabelText('Local port of forward 2').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryAllByText('Another forward already uses this local address and port.')).toHaveLength(0);
  });

  it('turns a forward off and removes one', () => {
    const onValue = vi.fn();
    const f = { id: 'a', bindAddress: '127.0.0.1', bindPort: 13389, targetHost: 'h', targetPort: 3389, enabled: true };
    render(<Harness initial={[f]} onValue={onValue} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Start forward 1 when the connection opens' }));
    expect(onValue).toHaveBeenLastCalledWith([{ ...f, enabled: false }]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove forward 1' }));
    expect(onValue).toHaveBeenLastCalledWith([]);
  });
});
