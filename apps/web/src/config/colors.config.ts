/**
 * @fileoverview Typed color palette combining hex literals and CSS custom property
 * tokens for the canvas renderer and UI shell.
 * @module @collab/web/config/colors
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

/**
 * Hex color literal type enforced at compile time (`#RRGGBB`).
 */
export type HexColor = `#${string}`;

/**
 * CSS custom property reference string (`var(--token-name)`).
 */
export type CssVarRef = `var(--${string})`;

/**
 * Paired hex value and CSS custom property token definition.
 */
export interface ColorToken {
  readonly hex: HexColor;
  readonly cssVar: `--${string}`;
  readonly cssRef: CssVarRef;
}

/**
 * Canonical color tokens for the canvas MVP.
 */
export const COLORS = {
  canvasBg: {
    hex: '#0F172A',
    cssVar: '--color-canvas-bg',
    cssRef: 'var(--color-canvas-bg)',
  },
  avatarLocal: {
    hex: '#38BDF8',
    cssVar: '--color-avatar-local',
    cssRef: 'var(--color-avatar-local)',
  },
  avatarRemote: {
    hex: '#A78BFA',
    cssVar: '--color-avatar-remote',
    cssRef: 'var(--color-avatar-remote)',
  },
  wallFill: {
    hex: '#334155',
    cssVar: '--color-wall-fill',
    cssRef: 'var(--color-wall-fill)',
  },
  zoneHighlight: {
    hex: '#22C55E',
    cssVar: '--color-zone-highlight',
    cssRef: 'var(--color-zone-highlight)',
  },
} as const satisfies Record<string, ColorToken>;

/** Union of valid color token keys. */
export type ColorTokenKey = keyof typeof COLORS;
