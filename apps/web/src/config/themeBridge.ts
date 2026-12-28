/**
 * @fileoverview Single-source-of-truth theme bridge binding Tailwind v4 `@theme`
 * CSS custom properties directly to `colors.config.ts` so updating one hex
 * token simultaneously updates the React glassmorphic HUD and PixiJS canvas.
 * @module @collab/web/config/themeBridge
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 */

import { COLORS, type ColorTokenKey, type HexColor } from './colors.config';

/**
 * Maps each typed color token key in `COLORS` to its CSS custom property name
 * and canonical hex value.
 */
export function buildThemeCssVariables(
  palette: typeof COLORS = COLORS,
): Record<`--${string}`, HexColor> {
  const vars: Record<`--${string}`, HexColor> = {};
  for (const key of Object.keys(palette) as ColorTokenKey[]) {
    const token = palette[key];
    vars[token.cssVar] = token.hex;
  }
  return vars;
}

/**
 * Applies all `COLORS` tokens onto `:root` (`document.documentElement.style`).
 *
 * CSS/Pixi theme bridge:
 * Tailwind CSS v4 `@theme` tokens in `tokens.css` declare utility names such as
 * `bg-canvas-bg`, `text-avatar-local`, and `border-wall-fill` pointing at
 * `var(--color-*)`. Calling `applyThemeBridge()` before mounting React writes
 * every value from `colors.config.ts` directly onto `:root`, ensuring one edit
 * in `colors.config.ts` updates both DOM CSS utilities and PixiJS WebGL renders.
 */
export function applyThemeBridge(
  target: HTMLElement | null = typeof document !== 'undefined' ? document.documentElement : null,
  palette: typeof COLORS = COLORS,
): Record<`--${string}`, HexColor> {
  const vars = buildThemeCssVariables(palette);
  if (target) {
    for (const [cssVar, hex] of Object.entries(vars)) {
      target.style.setProperty(cssVar, hex);
    }
  }
  return vars;
}

/**
 * Reads the resolved color token for PixiJS rendering. Prefers the live CSS
 * custom property value when present on `:root` so runtime theme overrides
 * stay synchronized between React and PixiJS.
 */
export function resolveThemeColor(key: ColorTokenKey): HexColor {
  const fallback = COLORS[key].hex;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fallback;
  }
  const value = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue(COLORS[key].cssVar)
    .trim();
  return value.startsWith('#') ? (value as HexColor) : fallback;
}

/**
 * Feature-detects browser support for `HTMLMediaElement.prototype.setSinkId`.
 *
 * Speaker output selection is unsupported in some browsers (such as older Safari
 * and certain Firefox configurations). Calling `setSinkId` without checking
 * throws `TypeError`, so the lobby disables/hides the speaker dropdown when
 * this returns `false`.
 */
export function supportsSetSinkId(
  proto: object | undefined = typeof HTMLMediaElement !== 'undefined'
    ? HTMLMediaElement.prototype
    : undefined,
): boolean {
  if (!proto) {
    return false;
  }
  return 'setSinkId' in proto && typeof (proto as { setSinkId?: unknown }).setSinkId === 'function';
}
