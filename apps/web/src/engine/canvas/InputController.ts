/**
 * @fileoverview Keyboard input controller for local WASD / Arrow movement.
 * Tracks pressed movement keys and produces a normalized 2D unit vector while
 * ignoring events originating inside editable form controls.
 * @module @collab/web/engine/canvas/InputController
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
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

/**
 * Determines whether the currently targeted element is an editable text control
 * where keyboard navigation should not move the canvas avatar.
 */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tagName = target.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }

  return target.isContentEditable;
}

/**
 * Captures window keyboard state for WASD and Arrow keys with automatic
 * cleanup and window-blur key release.
 */
export class InputController {
  private readonly pressed = new Set<string>();
  private attached = false;

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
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
