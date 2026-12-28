/**
 * @fileoverview Single-source-of-truth theme bridge binding Tailwind v4 `@theme`
 * CSS custom properties directly to `colors.config.ts` so updating one hex
 * token simultaneously updates the React overlays and PixiJS v8 2.5D world.
 * @module @collab/web/config/themeBridge
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 * @see D2.5 — Cohesive chunky-slate & Discord-style UI styling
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
 * WHY: Tailwind CSS v4 `@theme` tokens in `tokens.css` map utility classes to
 * `var(--color-*)`. Writing every token from `colors.config.ts` onto `:root`
 * before mounting React ensures a single palette edit updates both DOM CSS
 * utilities and PixiJS WebGL renders simultaneously.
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
 * Converts a `#RRGGBB` hex token into a packed 24-bit integer for PixiJS / Canvas ops.
 */
export function hexToNumber(hex: string): number {
  const normalized = hex.replace('#', '');
  const parsed = Number.parseInt(normalized, 16);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Reads a resolved `COLORS` token directly as a packed 24-bit integer.
 */
export function resolveThemeHexNumber(key: ColorTokenKey): number {
  return hexToNumber(resolveThemeColor(key));
}

/**
 * Darkens or lightens a `#RRGGBB` hex color by `delta` (`-1..1`) for crisp
 * pixel bevel highlights and shade bands derived strictly from base tokens.
 */
export function shadeHex(hex: string, delta: number): HexColor {
  const clean = hex.replace('#', '');
  const num = Number.parseInt(clean, 16);
  if (!Number.isFinite(num)) {
    return '#000000';
  }
  const r = (num >> 16) & 0xff;
  const g = (num >> 8) & 0xff;
  const b = num & 0xff;
  const adj = (ch: number): number => {
    const next = delta >= 0 ? ch + (255 - ch) * delta : ch * (1 + delta);
    return Math.min(255, Math.max(0, Math.round(next)));
  };
  const out = ((adj(r) << 16) | (adj(g) << 8) | adj(b)).toString(16).padStart(6, '0');
  return `#${out.toUpperCase()}`;
}

/**
 * Feature-detects browser support for `HTMLMediaElement.prototype.setSinkId`.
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
