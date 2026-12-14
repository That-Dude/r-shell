import { useTranslation } from 'react-i18next';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { notify } from '@/lib/notifications';
import { sharedFolderName } from '@/lib/rdp-shared-folder';

interface RdpSharedFolderFieldProps {
  value?: string;
  onChange: (value: string) => void;
}

/** RDP: a local folder the remote computer can use, like a network drive. */
export function RdpSharedFolderField({ value, onChange }: RdpSharedFolderFieldProps) {
  const { t } = useTranslation();

  const choose = async () => {
    try {
      const path = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: value || undefined,
        title: t('connectionDialog.rdp.sharedFolderChoose'),
      });
      if (typeof path === 'string' && path) onChange(path);
    } catch (error) {
      notify.error(t('connectionDialog.rdp.sharedFolderPickFailed'), { description: String(error) });
    }
  };

  return (
    <div className="space-y-2 sm:col-span-2">
      <Label htmlFor="rdp-shared-folder">{t('connectionDialog.rdp.sharedFolder')}</Label>
      <div className="flex gap-2">
        <Input
          id="rdp-shared-folder"
          readOnly
          value={value || ''}
          placeholder={t('connectionDialog.rdp.sharedFolderNone')}
          className="font-mono text-xs"
        />
        <Button type="button" variant="outline" onClick={() => { void choose(); }}>
          <FolderOpen className="mr-1.5 h-4 w-4" />
          {t('connectionDialog.rdp.sharedFolderChoose')}
        </Button>
        {value && (
          <Button type="button" variant="ghost" onClick={() => onChange('')}>
            {t('connectionDialog.rdp.sharedFolderStop')}
          </Button>
        )}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {value
          ? t('connectionDialog.rdp.sharedFolderHint', { name: sharedFolderName(value) })
          : t('connectionDialog.rdp.sharedFolderNoneHint')}
      </p>
    </div>
  );
}
