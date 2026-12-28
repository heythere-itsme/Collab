/**
 * @fileoverview WAI-ARIA 1.2 accessible focus-trap modal wrapper enforcing
 * keyboard containment (`Tab`/`Shift+Tab` cycle), `Escape`-to-close, focus
 * restoration on unmount, and canvas key isolation (`data-ui-overlay="true"`).
 * @module @collab/web/ui/FocusTrapModal
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 */

import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Pure helper computing the next wrapped focus index inside a focus trap.
 *
 * Focus-trap invariant:
 * - When `count <= 0`, returns `-1` (caller keeps focus on dialog container).
 * - Pressing `Tab` on the last focusable item wraps to index `0`.
 * - Pressing `Shift+Tab` on index `0` (or unknown `-1`) wraps to `count - 1`.
 */
export function getNextTrappedIndex(
  currentIndex: number,
  count: number,
  shiftKey: boolean,
): number {
  if (count <= 0) {
    return -1;
  }
  if (shiftKey) {
    return currentIndex <= 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex < 0 || currentIndex >= count - 1 ? 0 : currentIndex + 1;
}

/**
 * Returns visible, keyboard-focusable descendants inside `container`.
 */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute('aria-hidden') !== 'true' && el.tabIndex >= 0,
  );
}

/** Props for `FocusTrapModal`. */
export interface FocusTrapModalProps {
  readonly ariaLabel?: string | undefined;
  readonly ariaLabelledBy?: string | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/**
 * Traps keyboard focus within a WAI-ARIA 1.2 `role="dialog" aria-modal="true"`
 * container and restores focus to the trigger element when dismissed.
 */
export function FocusTrapModal({
  ariaLabel,
  ariaLabelledBy,
  onClose,
  className = '',
  children,
}: FocusTrapModalProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    // Invariant 1: remember the previously focused element to restore on unmount.
    if (document.activeElement instanceof HTMLElement) {
      previousFocusRef.current = document.activeElement;
    }

    // Invariant 2: move initial focus inside the dialog if not already contained.
    if (!container.contains(document.activeElement)) {
      const focusables = getFocusableElements(container);
      (focusables[0] ?? container).focus();
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      // Invariant 3: Escape closes dismissible modals and stops propagation.
      if (event.key === 'Escape' && onClose) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      // Invariant 4: Wrap Tab / Shift+Tab strictly inside the modal's focusables.
      if (event.key === 'Tab') {
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus();
          return;
        }
        const active = document.activeElement as HTMLElement | null;
        const currentIndex = active ? focusables.indexOf(active) : -1;
        const atBoundary =
          (event.shiftKey && currentIndex <= 0) ||
          (!event.shiftKey && currentIndex === focusables.length - 1);

        if (currentIndex === -1 || atBoundary) {
          event.preventDefault();
          const nextIndex = getNextTrappedIndex(currentIndex, focusables.length, event.shiftKey);
          focusables[nextIndex]?.focus();
        }
      }
    };

    container.addEventListener('keydown', handleKeyDown);
    return () => {
      container.removeEventListener('keydown', handleKeyDown);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [onClose]);

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      data-ui-overlay="true"
      tabIndex={-1}
      className={className}
    >
      {children}
    </div>
  );
}
