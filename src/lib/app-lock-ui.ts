import type { TFunction } from 'i18next';

const ERRORS = ['APP_LOCK_WRONG_PASSWORD', 'APP_LOCK_STORAGE', 'APP_LOCK_INVALID', 'APP_LOCK_NOT_ENABLED', 'APP_LOCK_MISMATCH'] as const;

/** The message for an app lock error code from the backend or this form. */
export function appLockError(t: TFunction, code: string): string {
  const known = ERRORS.find(name => code.startsWith(name));
  return known ? t(`appLock.errors.${known}`) : t('appLock.errors.unknown');
}

/**
 * Make everything on the page except `keep` unreachable: no focus, clicks or
 * keys, including dialogs and toasts that open while locked. The attribute is
 * removed again only from the elements this call set it on.
 */
export function makeOthersInert(keep: Element, root: HTMLElement = document.body): () => void {
  const made = new Set<Element>();
  const apply = () => {
    for (const child of Array.from(root.children)) {
      if (child === keep || child.hasAttribute('inert')) continue;
      child.setAttribute('inert', '');
      made.add(child);
    }
  };
  apply();
  const observer = new MutationObserver(apply);
  observer.observe(root, { childList: true });
  return () => {
    observer.disconnect();
    for (const element of made) element.removeAttribute('inert');
  };
}

