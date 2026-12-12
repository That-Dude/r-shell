import { useTranslation } from 'react-i18next';
import { Plus, Trash2 } from 'lucide-react';
import { validPort, type PortForward } from '@/lib/ssh-options';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Switch } from './ui/switch';

function newForward(): PortForward {
  return { id: crypto.randomUUID(), bindAddress: '127.0.0.1', bindPort: 0, targetHost: '', targetPort: 0, enabled: true };
}

/** Port text shown in an input: blank until a number has been typed. */
function portText(value: number): string {
  return value ? String(value) : '';
}

function parsePort(text: string): number {
  const n = Number(text.trim());
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * The local port forwards (`ssh -L`) saved with an SSH connection. Each row
 * says: this computer's address and port reach the destination host and port
 * from the SSH server's side of the network.
 */
export function PortForwardsEditor({
  value,
  onChange,
}: {
  value: PortForward[];
  onChange: (value: PortForward[]) => void;
}) {
  const { t } = useTranslation();
  const update = (id: string, patch: Partial<PortForward>) =>
    onChange(value.map(f => (f.id === id ? { ...f, ...patch } : f)));
  const takenTwice = (f: PortForward) =>
    value.some(o => o.id !== f.id && o.bindPort === f.bindPort && o.bindAddress.trim() === f.bindAddress.trim());

  return (
    <div className="space-y-3">
      {value.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('portForwarding.editor.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {value.map((f, index) => {
            const row = index + 1;
            const bindPortBad = !validPort(f.bindPort) || takenTwice(f);
            return (
              <li key={f.id} className="rounded-md border border-border p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={f.enabled}
                      onCheckedChange={enabled => update(f.id, { enabled })}
                      aria-label={t('portForwarding.editor.enabled', { row })}
                    />
                    <span className="text-xs text-muted-foreground">
                      {f.enabled ? t('portForwarding.editor.onConnect') : t('portForwarding.editor.off')}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    aria-label={t('portForwarding.editor.remove', { row })}
                    onClick={() => onChange(value.filter(o => o.id !== f.id))}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2">
                  <div className="space-y-1">
                    <span className="text-xs text-muted-foreground">{t('portForwarding.editor.localAddress')}</span>
                    <Input
                      className="h-8 font-mono text-xs"
                      aria-label={t('portForwarding.editor.localAddressRow', { row })}
                      placeholder="127.0.0.1"
                      value={f.bindAddress}
                      onChange={e => update(f.id, { bindAddress: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-xs text-muted-foreground">{t('portForwarding.editor.localPort')}</span>
                    <Input
                      className="h-8 font-mono text-xs"
                      inputMode="numeric"
                      aria-label={t('portForwarding.editor.localPortRow', { row })}
                      aria-invalid={bindPortBad || undefined}
                      placeholder="13389"
                      value={portText(f.bindPort)}
                      onChange={e => update(f.id, { bindPort: parsePort(e.target.value) })}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-xs text-muted-foreground">{t('portForwarding.editor.destinationHost')}</span>
                    <Input
                      className="h-8 font-mono text-xs"
                      aria-label={t('portForwarding.editor.destinationHostRow', { row })}
                      aria-invalid={!f.targetHost.trim() || undefined}
                      placeholder="192.168.16.2"
                      value={f.targetHost}
                      onChange={e => update(f.id, { targetHost: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-xs text-muted-foreground">{t('portForwarding.editor.destinationPort')}</span>
                    <Input
                      className="h-8 font-mono text-xs"
                      inputMode="numeric"
                      aria-label={t('portForwarding.editor.destinationPortRow', { row })}
                      aria-invalid={!validPort(f.targetPort) || undefined}
                      placeholder="3389"
                      value={portText(f.targetPort)}
                      onChange={e => update(f.id, { targetPort: parsePort(e.target.value) })}
                    />
                  </div>
                </div>
                {takenTwice(f) && (
                  <p className="text-xs text-destructive">{t('portForwarding.editor.duplicate')}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...value, newForward()])}>
        <Plus className="h-3.5 w-3.5 mr-1" />
        {t('portForwarding.editor.add')}
      </Button>
      <p className="text-xs text-muted-foreground">{t('portForwarding.editor.hint')}</p>
    </div>
  );
}
