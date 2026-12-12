import { useEffect, useState, type RefObject } from 'react';

/**
 * Native web views (Web tabs) are drawn by the OS on top of the whole HTML
 * page: a dialog, menu or toast rendered over a Web tab would be hidden
 * behind the page, and a drag that crosses it would lose the mouse. While any
 * of these is present the Web tab hides its native view and shows an HTML
 * placeholder instead.
 */
const BLOCKING_SELECTOR = [
  // Radix dialogs (modal and non-modal), alert dialogs and sheets
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  // Radix menus, selects, popovers, tooltips, context menus
  '[data-radix-popper-content-wrapper]',
  // Tab drag ghost (group-tab-bar.tsx)
  '[data-tab-drag-ghost]',
  // react-resizable-panels marks the separator being dragged as "active"
  '[data-separator="active"]',
].join(',');

function intersects(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** Whether something must be drawn over `host` right now. */
export function isNativeViewBlocked(host: HTMLElement | null, doc: Document = document): boolean {
  // Radix modal layers lock body scroll for as long as they are open.
  if (doc.body.hasAttribute('data-scroll-locked')) return true;
  if (doc.querySelector(BLOCKING_SELECTOR)) return true;
  if (!host) return false;
  // Toasts only matter where they overlap the view.
  const rect = host.getBoundingClientRect();
  for (const toast of doc.querySelectorAll('[data-sonner-toast]')) {
    if (intersects(rect, toast.getBoundingClientRect())) return true;
  }
  return false;
}

/**
 * Track whether the native view over `hostRef` must be hidden. `enabled`
 * false skips the observer (e.g. for a tab that is not visible).
 */
export function useNativeOverlayGuard(hostRef: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setBlocked(false);
      return;
    }
    let frame = 0;
    const check = () => {
      frame = 0;
      setBlocked(isNativeViewBlocked(hostRef.current));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state', 'data-scroll-locked', 'data-separator', 'data-tab-drag-ghost'],
    });
    check();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled, hostRef]);

  return blocked;
}
