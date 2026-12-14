import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { CONFIRM_PREFIX_LENGTH, confirmsName } from '@/lib/typed-confirmation';

interface TypedDeleteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** The name the user types to confirm. */
  name: string;
  confirmLabel: string;
  onConfirm: () => void;
}

/** A delete confirmation that stays locked until the user types the name. */
export function TypedDeleteDialog(props: TypedDeleteDialogProps) {
  return (
    <AlertDialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* The content unmounts on close, so each opening starts empty. */}
      <AlertDialogContent>
        <TypedDeleteBody {...props} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TypedDeleteBody({
  onOpenChange, title, description, name, confirmLabel, onConfirm,
}: TypedDeleteDialogProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [typed, setTyped] = useState('');
  const confirmed = confirmsName(typed, name);

  const confirm = () => {
    if (!confirmed) return;
    onConfirm();
    onOpenChange(false);
  };

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <div className="space-y-2">
        <Label htmlFor={inputId}>
          {t('typedDelete.label', { name, chars: CONFIRM_PREFIX_LENGTH })}
        </Label>
        <Input
          id={inputId}
          value={typed}
          autoFocus
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={name}
          onChange={event => setTyped(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              confirm();
            }
          }}
        />
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
        <AlertDialogAction
          disabled={!confirmed}
          onClick={event => {
            event.preventDefault();
            confirm();
          }}
          className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
        >
          {confirmLabel}
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}
