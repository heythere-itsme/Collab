/**
 * @fileoverview Keyboard input controller for local WASD / Arrow movement.
 * Tracks pressed movement keys and produces a normalized 2D unit vector while
 * isolating keyboard events originating inside editable controls, modals,
 * toolbars, and HUD overlays.
 * @module @collab/web/engine/canvas/InputController
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 4.2 — Safari/Firefox PannerNode quirks and WAI-ARIA keyboard navigation
 */

/** Normalized 2D directional input vector (each axis in [-1, 1], length <= 1). */
export interface MovementVector {
  readonly x: number;
  readonly y: number;
}

const TRACKED_CODES = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

const HUD_NAV_CODES = new Set([
  'Tab',
  'Space',
  'Enter',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

/** Minimal structural element shape enabling headless unit testing. */
export interface KeyTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly closest?: (selector: string) => unknown;
}

/**
 * Determines whether the targeted element is an editable text control where
 * keyboard input should never move the canvas avatar.
 */
export function isEditableElement(target: KeyTargetLike | null): boolean {
  if (!target) {
    return false;
  }
  const tagName = target.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  return target.isContentEditable === true;
}

/**
 * Step 4.2 [Keyboard focus isolation invariant]:
 * Determines whether a keydown event belongs to UI/HUD navigation rather than
 * avatar movement so Tab/Space/Arrow/WASD inside dialogs, toolbars, and inputs
 * never leak onto the PixiJS stage.
 */
export function shouldIgnoreCanvasKey(
  code: string,
  target: KeyTargetLike | null,
  activeElement: KeyTargetLike | null,
): boolean {
  // Always block all keys when inside editable inputs/textareas/selects.
  if (isEditableElement(target) || isEditableElement(activeElement)) {
    return true;
  }

  // Always block all keys when a modal dialog (`aria-modal="true"`) is active.
  if (
    target?.closest?.('[role="dialog"][aria-modal="true"]') ||
    activeElement?.closest?.('[role="dialog"][aria-modal="true"]')
  ) {
    return true;
  }

  // Block Tab, Space, Enter, and Arrow keys on any HUD/overlay control so
  // keyboard users navigating buttons/drawers never accidentally move avatars.
  if (HUD_NAV_CODES.has(code)) {
    const insideHud =
      target?.tagName === 'BUTTON' ||
      target?.tagName === 'A' ||
      activeElement?.tagName === 'BUTTON' ||
      activeElement?.tagName === 'A' ||
      Boolean(target?.closest?.('[data-ui-overlay="true"], [role="toolbar"], [role="dialog"]')) ||
      Boolean(
        activeElement?.closest?.('[data-ui-overlay="true"], [role="toolbar"], [role="dialog"]'),
      );
    if (insideHud) {
      return true;
    }
  }

  return false;
}

/**
 * Captures window keyboard state for WASD and Arrow keys with automatic
 * cleanup, HUD focus isolation, and window-blur key release.
 */
export class InputController {
  private readonly pressed = new Set<string>();
  private attached = false;

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (shouldIgnoreCanvasKey(event.code, target, active)) {
      return;
    }

    if (!TRACKED_CODES.has(event.code)) {
      return;
    }

    if (event.code.startsWith('Arrow')) {
      event.preventDefault();
    }

    this.pressed.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressed.delete(event.code);
  };

  private readonly handleFocusIn = (event: FocusEvent): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      isEditableElement(target) ||
      Boolean(target?.closest?.('[role="dialog"][aria-modal="true"]'))
    ) {
      // Release any held movement key when focus moves into chat/input/modal.
      this.pressed.clear();
    }
  };

  private readonly handleBlur = (): void => {
    // Clear stuck keys when the browser tab/window loses focus.
    this.pressed.clear();
  };

  /**
   * Attaches keyboard and focus listeners to `window`.
   */
  attach(): void {
    if (this.attached) {
      return;
    }

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('focusin', this.handleFocusIn);
    window.addEventListener('blur', this.handleBlur);
    this.attached = true;
  }

  /**
   * Detaches all listeners and clears tracked key state.
   */
  detach(): void {
    if (!this.attached) {
      return;
    }

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('focusin', this.handleFocusIn);
    window.removeEventListener('blur', this.handleBlur);
    this.pressed.clear();
    this.attached = false;
  }

  /**
   * Computes the current movement direction vector with diagonal normalization.
   */
  getMovementVector(): MovementVector {
    let x = 0;
    let y = 0;

    if (this.pressed.has('KeyA') || this.pressed.has('ArrowLeft')) x -= 1;
    if (this.pressed.has('KeyD') || this.pressed.has('ArrowRight')) x += 1;
    if (this.pressed.has('KeyW') || this.pressed.has('ArrowUp')) y -= 1;
    if (this.pressed.has('KeyS') || this.pressed.has('ArrowDown')) y += 1;

    if (x !== 0 && y !== 0) {
      // WHY: Without dividing by Math.SQRT2, pressing two perpendicular keys
      // produces a vector of magnitude sqrt(2) (~1.414x), allowing diagonal
      // movement to exceed the configured `movementSpeed`.
      return {
        x: x / Math.SQRT2,
        y: y / Math.SQRT2,
      };
    }

    return { x, y };
  }
}
