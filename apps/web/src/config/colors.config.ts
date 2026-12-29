/**
 * @fileoverview Single-source-of-truth retro-modern daylight-office and
 * charcoal-slate UI palette combining hex literals and CSS custom property
 * tokens. Every PixiJS v8 surface and React Tailwind v4 overlay reads strictly
 * from this file (synced via `themeBridge.ts`).
 * @module @collab/web/config/colors
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 * @see D2.5 — Cohesive retro-modern chunky-slate & Discord-style UI styling
 * @see P1.3 — Rounded dark fog-of-war visibility veil tokens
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
 * Canonical palette tokens for both the 2.5D daylight pixel-office world and
 * high-contrast charcoal-slate UI panels.
 *
 * WHY: Centralizing every surface, bevel, room floor, prop, LED, and Discord
 * theater color here lets a single edit re-theme both PixiJS WebGL renders and
 * Tailwind v4 React overlays simultaneously with zero drift.
 */
export const COLORS = {
  /* ---- Core canonical tokens (preserved from v0.1 for compatibility) ---- */
  canvasBg: {
    hex: '#1B202B',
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
    hex: '#5E687D',
    cssVar: '--color-wall-fill',
    cssRef: 'var(--color-wall-fill)',
  },
  zoneHighlight: {
    hex: '#23A55A',
    cssVar: '--color-zone-highlight',
    cssRef: 'var(--color-zone-highlight)',
  },

  /* ---- Retro-modern chunky-slate & Discord-style UI tokens (D2.5) ---- */
  uiPanel: {
    hex: '#1E1F22',
    cssVar: '--color-ui-panel',
    cssRef: 'var(--color-ui-panel)',
  },
  uiSurface: {
    hex: '#2B2D31',
    cssVar: '--color-ui-surface',
    cssRef: 'var(--color-ui-surface)',
  },
  uiSurfaceAlt: {
    hex: '#35373C',
    cssVar: '--color-ui-surface-alt',
    cssRef: 'var(--color-ui-surface-alt)',
  },
  uiBorder: {
    hex: '#40444E',
    cssVar: '--color-ui-border',
    cssRef: 'var(--color-ui-border)',
  },
  uiBorderLight: {
    hex: '#5A6170',
    cssVar: '--color-ui-border-light',
    cssRef: 'var(--color-ui-border-light)',
  },
  uiText: {
    hex: '#F2F4F8',
    cssVar: '--color-ui-text',
    cssRef: 'var(--color-ui-text)',
  },
  uiTextMuted: {
    hex: '#B5BAC1',
    cssVar: '--color-ui-text-muted',
    cssRef: 'var(--color-ui-text-muted)',
  },
  uiDanger: {
    hex: '#DA373C',
    cssVar: '--color-ui-danger',
    cssRef: 'var(--color-ui-danger)',
  },
  uiDangerSoft: {
    hex: '#FCA5A5',
    cssVar: '--color-ui-danger-soft',
    cssRef: 'var(--color-ui-danger-soft)',
  },
  uiAmber: {
    hex: '#F59E0B',
    cssVar: '--color-ui-amber',
    cssRef: 'var(--color-ui-amber)',
  },
  uiAmberBg: {
    hex: '#3B2F16',
    cssVar: '--color-ui-amber-bg',
    cssRef: 'var(--color-ui-amber-bg)',
  },
  uiControlIdle: {
    hex: '#383A40',
    cssVar: '--color-ui-control-idle',
    cssRef: 'var(--color-ui-control-idle)',
  },

  /* ---- 2.5D Extruded architecture & lighting tokens (D2.2) ---- */
  wallCap: {
    hex: '#3B4254',
    cssVar: '--color-wall-cap',
    cssRef: 'var(--color-wall-cap)',
  },
  wallCapTrim: {
    hex: '#76809A',
    cssVar: '--color-wall-cap-trim',
    cssRef: 'var(--color-wall-cap-trim)',
  },
  wallBaseboard: {
    hex: '#3E4556',
    cssVar: '--color-wall-baseboard',
    cssRef: 'var(--color-wall-baseboard)',
  },
  wallOutline: {
    hex: '#202430',
    cssVar: '--color-wall-outline',
    cssRef: 'var(--color-wall-outline)',
  },
  shadowInk: {
    hex: '#141926',
    cssVar: '--color-shadow-ink',
    cssRef: 'var(--color-shadow-ink)',
  },

  /* ---- Daylight room floor palettes (D2.4) ---- */
  floorCorridor: {
    hex: '#DFD8C8',
    cssVar: '--color-floor-corridor',
    cssRef: 'var(--color-floor-corridor)',
  },
  floorCorridorAlt: {
    hex: '#D2CAB8',
    cssVar: '--color-floor-corridor-alt',
    cssRef: 'var(--color-floor-corridor-alt)',
  },
  floorAtriumA: {
    hex: '#F0EAE0',
    cssVar: '--color-floor-atrium-a',
    cssRef: 'var(--color-floor-atrium-a)',
  },
  floorAtriumB: {
    hex: '#DFD6C6',
    cssVar: '--color-floor-atrium-b',
    cssRef: 'var(--color-floor-atrium-b)',
  },
  floorCubicleA: {
    hex: '#CBD5E1',
    cssVar: '--color-floor-cubicle-a',
    cssRef: 'var(--color-floor-cubicle-a)',
  },
  floorCubicleB: {
    hex: '#BCC7D6',
    cssVar: '--color-floor-cubicle-b',
    cssRef: 'var(--color-floor-cubicle-b)',
  },
  floorCafeA: {
    hex: '#F5EBDA',
    cssVar: '--color-floor-cafe-a',
    cssRef: 'var(--color-floor-cafe-a)',
  },
  floorCafeB: {
    hex: '#CA7A58',
    cssVar: '--color-floor-cafe-b',
    cssRef: 'var(--color-floor-cafe-b)',
  },
  floorLoungeA: {
    hex: '#C89260',
    cssVar: '--color-floor-lounge-a',
    cssRef: 'var(--color-floor-lounge-a)',
  },
  floorLoungeB: {
    hex: '#B77E4C',
    cssVar: '--color-floor-lounge-b',
    cssRef: 'var(--color-floor-lounge-b)',
  },
  floorVaultA: {
    hex: '#5E4D40',
    cssVar: '--color-floor-vault-a',
    cssRef: 'var(--color-floor-vault-a)',
  },
  floorVaultB: {
    hex: '#4F4035',
    cssVar: '--color-floor-vault-b',
    cssRef: 'var(--color-floor-vault-b)',
  },
  floorVideoA: {
    hex: '#313748',
    cssVar: '--color-floor-video-a',
    cssRef: 'var(--color-floor-video-a)',
  },
  floorVideoB: {
    hex: '#282D3C',
    cssVar: '--color-floor-video-b',
    cssRef: 'var(--color-floor-video-b)',
  },

  /* ---- Accent rugs, furniture, foliage & pixel props (D2.4) ---- */
  rugCoral: {
    hex: '#E06D53',
    cssVar: '--color-rug-coral',
    cssRef: 'var(--color-rug-coral)',
  },
  rugTeal: {
    hex: '#3D9A94',
    cssVar: '--color-rug-teal',
    cssRef: 'var(--color-rug-teal)',
  },
  rugGold: {
    hex: '#E0AB4B',
    cssVar: '--color-rug-gold',
    cssRef: 'var(--color-rug-gold)',
  },
  woodTop: {
    hex: '#D29B66',
    cssVar: '--color-wood-top',
    cssRef: 'var(--color-wood-top)',
  },
  woodFront: {
    hex: '#9E6C3E',
    cssVar: '--color-wood-front',
    cssRef: 'var(--color-wood-front)',
  },
  woodDark: {
    hex: '#6B4524',
    cssVar: '--color-wood-dark',
    cssRef: 'var(--color-wood-dark)',
  },
  fabricBlue: {
    hex: '#5B7BA4',
    cssVar: '--color-fabric-blue',
    cssRef: 'var(--color-fabric-blue)',
  },
  fabricBlueDark: {
    hex: '#3F587A',
    cssVar: '--color-fabric-blue-dark',
    cssRef: 'var(--color-fabric-blue-dark)',
  },
  sofaTeal: {
    hex: '#4C9296',
    cssVar: '--color-sofa-teal',
    cssRef: 'var(--color-sofa-teal)',
  },
  sofaTealDark: {
    hex: '#326669',
    cssVar: '--color-sofa-teal-dark',
    cssRef: 'var(--color-sofa-teal-dark)',
  },
  sofaCoral: {
    hex: '#CC6A5B',
    cssVar: '--color-sofa-coral',
    cssRef: 'var(--color-sofa-coral)',
  },
  leafBright: {
    hex: '#4BB865',
    cssVar: '--color-leaf-bright',
    cssRef: 'var(--color-leaf-bright)',
  },
  leafDark: {
    hex: '#2E7D47',
    cssVar: '--color-leaf-dark',
    cssRef: 'var(--color-leaf-dark)',
  },
  glassFrost: {
    hex: '#B7DAF0',
    cssVar: '--color-glass-frost',
    cssRef: 'var(--color-glass-frost)',
  },
  monitorGlow: {
    hex: '#67E8F9',
    cssVar: '--color-monitor-glow',
    cssRef: 'var(--color-monitor-glow)',
  },
  lampWarm: {
    hex: '#FDE68A',
    cssVar: '--color-lamp-warm',
    cssRef: 'var(--color-lamp-warm)',
  },
  metalLight: {
    hex: '#CBD5E1',
    cssVar: '--color-metal-light',
    cssRef: 'var(--color-metal-light)',
  },
  metalDark: {
    hex: '#64748B',
    cssVar: '--color-metal-dark',
    cssRef: 'var(--color-metal-dark)',
  },
  ledRed: {
    hex: '#EF4444',
    cssVar: '--color-led-red',
    cssRef: 'var(--color-led-red)',
  },
  ledGreen: {
    hex: '#22C55E',
    cssVar: '--color-led-green',
    cssRef: 'var(--color-led-green)',
  },
  ledAmber: {
    hex: '#F59E0B',
    cssVar: '--color-led-amber',
    cssRef: 'var(--color-led-amber)',
  },

  /* ---- Private pod rounded dark fog-of-war tokens (P1.3) ---- */
  privateFogCore: {
    hex: '#0B0E17',
    cssVar: '--color-private-fog-core',
    cssRef: 'var(--color-private-fog-core)',
  },
  privateFogMid: {
    hex: '#121826',
    cssVar: '--color-private-fog-mid',
    cssRef: 'var(--color-private-fog-mid)',
  },
  privateFogEdge: {
    hex: '#1B202B',
    cssVar: '--color-private-fog-edge',
    cssRef: 'var(--color-private-fog-edge)',
  },
  privateFogMist: {
    hex: '#1A2233',
    cssVar: '--color-private-fog-mist',
    cssRef: 'var(--color-private-fog-mist)',
  },
  privateFogGlowLocked: {
    hex: '#EF4444',
    cssVar: '--color-private-fog-glow-locked',
    cssRef: 'var(--color-private-fog-glow-locked)',
  },
  privateFogGlowOpen: {
    hex: '#22C55E',
    cssVar: '--color-private-fog-glow-open',
    cssRef: 'var(--color-private-fog-glow-open)',
  },
} as const satisfies Record<string, ColorToken>;

/** Union of valid color token keys. */
export type ColorTokenKey = keyof typeof COLORS;
