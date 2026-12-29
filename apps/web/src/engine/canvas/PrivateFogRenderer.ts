/**
 * @fileoverview PixiJS v8 `PrivateFogLayer` rendering pre-baked rounded dark
 * fog-of-war visibility veils over compact private pods (P1.3). Placed in
 * `StageManager.ts` strictly ABOVE `YSortedWorldLayer` and `OverheadCanopyLayer`
 * (obscuring interior furniture, laptops, sprites, and speaking halos) and
 * BELOW `WorldHudLayer` (keeping exterior labels, lock icons, keypad LEDs, and
 * `"Locked • N inside"` badges crisp).
 *
 * Uses cached offscreen canvas textures (`Texture.from()`) with optional Bayer
 * 4x4 pixel-dithered feathered edges (`scaleMode = 'nearest'`) instead of
 * per-frame `BlurFilter` shaders to maintain 60fps across all 4 pods.
 * @module @collab/web/engine/canvas/PrivateFogRenderer
 * @see P1.3 — Rounded dark fog-of-war visibility layer & anti-peek UX
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 */

import type { PodAccessMode } from '@collab/shared';
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { resolveThemeColor } from '../../config/themeBridge';
import type { PrivateZone, WorldRect } from '../physics/TiledMapParser';

/** Fade duration between fogged (outsider) and clear (authorized insider) (unit: milliseconds). */
export const FOG_TRANSITION_MS = 280;

/** Core fog opacity guaranteeing interior occupants/screens cannot be distinguished. */
export const FOG_CORE_ALPHA = 0.95;

/** Mid-ring fog opacity creating a soft atmospheric rounded drop-off. */
export const FOG_MID_ALPHA = 0.78;

/** Lighter mist opacity shown to outsiders glancing into an empty/open pod. */
export const EMPTY_POD_MIST_ALPHA = 0.22;

/** Lighter mist opacity shown for an unlocked occupied pod. */
export const UNLOCKED_OCCUPIED_MIST_ALPHA = 0.34;

/** Margin beyond pod interior bounds for feathered fog edge overlap (unit: pixels). */
const FOG_BLEED_PX = 14;

/** 4x4 ordered Bayer threshold matrix normalized to `[0, 1)`. */
const BAYER_4X4 = [
  [0 / 16, 8 / 16, 2 / 16, 10 / 16],
  [12 / 16, 4 / 16, 14 / 16, 6 / 16],
  [3 / 16, 11 / 16, 1 / 16, 9 / 16],
  [15 / 16, 7 / 16, 13 / 16, 5 / 16],
] as const;

export interface PodFogState {
  readonly isLocked: boolean;
  readonly accessMode: PodAccessMode;
  readonly occupantCount: number;
  readonly isInsideAndAuthorized: boolean;
  readonly isViewerInTrigger: boolean;
}

export interface FogCullableEntry {
  readonly displayObject: Container;
  readonly bounds: Pick<WorldRect, 'x' | 'y' | 'width' | 'height'>;
}

interface PodFogNode {
  readonly zone: PrivateZone;
  readonly group: Container;
  readonly fogSprite: Sprite;
  readonly driftSprite: Sprite;
  readonly vignetteSprite: Sprite;
  readonly thresholdGlow: Graphics;
  currentAlpha: number;
  targetAlpha: number;
  currentVignetteAlpha: number;
  targetVignetteAlpha: number;
  isLocked: boolean;
  isViewerInTrigger: boolean;
}

function parseRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = Number.parseInt(clean, 16);
  if (!Number.isFinite(n)) return [11, 14, 23];
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Signed distance from `(px, py)` to a centered rounded rectangle of half-size
 * `(hx, hy)` and corner radius `r`. Negative values are inside the shape.
 */
function roundedRectSdf(
  px: number,
  py: number,
  hx: number,
  hy: number,
  r: number,
): number {
  const qx = Math.abs(px) - (hx - r);
  const qy = Math.abs(py) - (hy - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Deterministic PRNG for organic fog puff placement without flicker across rebuilds. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bakes the rounded dark fog texture combining:
 * 1. A dense rounded-rectangle / pill core (`FOG_CORE_ALPHA` ~ 0.95).
 * 2. Smooth mid-band fade (`FOG_MID_ALPHA` ~ 0.78) to transparent edge.
 * 3. Deterministic overlapping circular puffs around the inner boundary so it
 *    reads as organic atmospheric dark fog instead of a flat black rectangle.
 * 4. Optional Bayer 4x4 pixel-dithered feather edge (`pixelDither`) matching
 *    the crisp pixel-office style while keeping the center solidly opaque.
 */
function bakeFogTexture(
  width: number,
  height: number,
  pixelDither: boolean,
): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return Texture.EMPTY;
  }

  const coreRgb = parseRgb(resolveThemeColor('privateFogCore'));
  const midRgb = parseRgb(resolveThemeColor('privateFogMid'));
  const edgeRgb = parseRgb(resolveThemeColor('privateFogEdge'));

  // Build deterministic boundary puff circles giving organic rounded edges.
  const rand = mulberry32(width * 73856093 ^ height * 19349663);
  const puffs: Array<{ x: number; y: number; r: number }> = [];
  const puffStep = 28;
  for (let x = FOG_BLEED_PX + 10; x < width - FOG_BLEED_PX - 10; x += puffStep) {
    puffs.push({ x: x + (rand() - 0.5) * 10, y: FOG_BLEED_PX + 16 + (rand() - 0.5) * 8, r: 22 + rand() * 14 });
    puffs.push({
      x: x + (rand() - 0.5) * 10,
      y: height - FOG_BLEED_PX - 16 + (rand() - 0.5) * 8,
      r: 22 + rand() * 14,
    });
  }
  for (let y = FOG_BLEED_PX + 24; y < height - FOG_BLEED_PX - 24; y += puffStep) {
    puffs.push({ x: FOG_BLEED_PX + 18 + (rand() - 0.5) * 8, y: y + (rand() - 0.5) * 10, r: 22 + rand() * 14 });
    puffs.push({
      x: width - FOG_BLEED_PX - 18 + (rand() - 0.5) * 8,
      y: y + (rand() - 0.5) * 10,
      r: 22 + rand() * 14,
    });
  }

  const image = ctx.createImageData(width, height);
  const data = image.data;
  const cx = width / 2;
  const cy = height / 2;
  const hx = Math.max(12, cx - FOG_BLEED_PX + 2);
  const hy = Math.max(12, cy - FOG_BLEED_PX + 2);
  const cornerR = Math.min(46, hx * 0.42, hy * 0.48);

  // WHY (P1.3 anti-peek): The SDF guarantees pixels inside the interior core
  // stay at ~0.95 alpha regardless of Bayer dithering, so furniture, screens,
  // and occupant positions can never be inferred through the veil.
  for (let y = 0; y < height; y += 1) {
    const bayerRow = BAYER_4X4[Math.floor(y / 2) & 3]!;
    for (let x = 0; x < width; x += 1) {
      let d = roundedRectSdf(x - cx, y - cy, hx, hy, cornerR);

      for (const puff of puffs) {
        const pd = Math.hypot(x - puff.x, y - puff.y) - puff.r;
        // Soft smooth-min approximation keeps organic puffy edge lobes rounded.
        const h = Math.max(10 - Math.abs(d - pd), 0) / 10;
        d = Math.min(d, pd) - h * h * 2.5;
      }

      let alpha = 0;
      let r = coreRgb[0];
      let g = coreRgb[1];
      let b = coreRgb[2];

      if (d <= -14) {
        alpha = FOG_CORE_ALPHA;
      } else if (d <= 0) {
        const t = (d + 14) / 14;
        alpha = lerp(FOG_CORE_ALPHA, FOG_MID_ALPHA, t);
        r = Math.round(lerp(coreRgb[0], midRgb[0], t));
        g = Math.round(lerp(coreRgb[1], midRgb[1], t));
        b = Math.round(lerp(coreRgb[2], midRgb[2], t));
      } else if (d < 16) {
        const t = d / 16;
        alpha = lerp(FOG_MID_ALPHA, 0, t);
        r = Math.round(lerp(midRgb[0], edgeRgb[0], t));
        g = Math.round(lerp(midRgb[1], edgeRgb[1], t));
        b = Math.round(lerp(midRgb[2], edgeRgb[2], t));
        if (pixelDither) {
          const threshold = bayerRow[Math.floor(x / 2) & 3]!;
          // Quantized stepped Bayer edge strictly in outer feather band.
          alpha = alpha > threshold * 0.72 ? Math.max(0.28, Math.round(alpha * 4) / 4) : 0;
        }
      }

      const idx = (y * width + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
    }
  }

  ctx.putImageData(image, 0, 0);
  const tex = Texture.from(canvas);
  // WHY (D2.1 / P1.3): Nearest-neighbor keeps Bayer pixel-dithered fog crisp across zoom steps.
  tex.source.scaleMode = 'nearest';
  return tex;
}

/**
 * Bakes a lightweight wispy drift texture modulated gently when motion is enabled.
 */
function bakeDriftTexture(width: number, height: number): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.EMPTY;

  const mistHex = resolveThemeColor('privateFogMid');
  const rand = mulberry32((width * 131 + height * 977) ^ 0x51a7);
  ctx.clearRect(0, 0, width, height);
  for (let i = 0; i < 8; i += 1) {
    const px = width * (0.2 + rand() * 0.6);
    const py = height * (0.22 + rand() * 0.56);
    const rad = 28 + rand() * 24;
    const grad = ctx.createRadialGradient(px, py, 2, px, py, rad);
    grad.addColorStop(0, `${mistHex}44`);
    grad.addColorStop(1, `${mistHex}00`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  return tex;
}

/**
 * Bakes a subtle rounded inner perimeter vignette visible strictly to authorized
 * occupants inside their pod to reinforce soundproof privacy.
 */
function bakeInnerVignetteTexture(width: number, height: number): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.EMPTY;

  const coreRgb = parseRgb(resolveThemeColor('privateFogCore'));
  const image = ctx.createImageData(width, height);
  const data = image.data;
  const cx = width / 2;
  const cy = height / 2;
  const hx = Math.max(8, cx - 2);
  const hy = Math.max(8, cy - 2);
  const r = 24;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const d = roundedRectSdf(x - cx, y - cy, hx, hy, r);
      const edgeBand = d > -22 && d <= 2 ? (d + 22) / 24 : 0;
      const alpha = edgeBand > 0 ? edgeBand * edgeBand * 0.42 : 0;
      const idx = (y * width + x) * 4;
      data[idx] = coreRgb[0];
      data[idx + 1] = coreRgb[1];
      data[idx + 2] = coreRgb[2];
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(image, 0, 0);
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  return tex;
}

/**
 * Manages cached rounded dark fog visibility veils for all private pods (P1.3).
 */
export class PrivateFogRenderer {
  readonly container = new Container();
  readonly cullables: FogCullableEntry[] = [];
  private readonly nodes = new Map<string, PodFogNode>();
  private readonly textureCache = new Map<string, Texture>();
  private readonly pixelDither: boolean;
  private destroyed = false;

  constructor(privateZones: readonly PrivateZone[], options?: { readonly pixelDither?: boolean }) {
    this.pixelDither = options?.pixelDither ?? true;
    this.container.label = 'PrivateFogLayer';

    for (const zone of privateZones) {
      if (zone.kind !== 'private_invite') continue;
      const node = this.createPodNode(zone);
      this.nodes.set(zone.zoneId, node);
      this.container.addChild(node.group);
      this.cullables.push({
        displayObject: node.group,
        bounds: {
          x: zone.bounds.x - FOG_BLEED_PX,
          y: zone.bounds.y - FOG_BLEED_PX - 12,
          width: zone.bounds.width + FOG_BLEED_PX * 2,
          height: zone.bounds.height + FOG_BLEED_PX * 2 + 12,
        },
      });
    }
  }

  private getOrBakeTexture(key: string, factory: () => Texture): Texture {
    const existing = this.textureCache.get(key);
    if (existing) return existing;
    const created = factory();
    this.textureCache.set(key, created);
    return created;
  }

  private createPodNode(zone: PrivateZone): PodFogNode {
    const group = new Container();
    const texW = Math.round(zone.bounds.width + FOG_BLEED_PX * 2);
    const texH = Math.round(zone.bounds.height + FOG_BLEED_PX * 2 + 10);
    const fogTex = this.getOrBakeTexture(
      `fog:${texW}x${texH}:${this.pixelDither ? 'dither' : 'soft'}`,
      () => bakeFogTexture(texW, texH, this.pixelDither),
    );
    const driftTex = this.getOrBakeTexture(
      `drift:${texW}x${texH}`,
      () => bakeDriftTexture(texW, texH),
    );
    const vigTex = this.getOrBakeTexture(
      `vig:${Math.round(zone.bounds.width)}x${Math.round(zone.bounds.height)}`,
      () => bakeInnerVignetteTexture(Math.round(zone.bounds.width), Math.round(zone.bounds.height)),
    );

    const fogSprite = new Sprite(fogTex);
    fogSprite.roundPixels = true;
    fogSprite.position.set(
      Math.round(zone.bounds.x - FOG_BLEED_PX),
      Math.round(zone.bounds.y - FOG_BLEED_PX - 8),
    );
    fogSprite.alpha = EMPTY_POD_MIST_ALPHA;

    const driftSprite = new Sprite(driftTex);
    driftSprite.roundPixels = true;
    driftSprite.position.copyFrom(fogSprite.position);
    driftSprite.alpha = 0;

    const vignetteSprite = new Sprite(vigTex);
    vignetteSprite.roundPixels = true;
    vignetteSprite.position.set(Math.round(zone.bounds.x), Math.round(zone.bounds.y));
    vignetteSprite.alpha = 0;

    const thresholdGlow = new Graphics();
    thresholdGlow.visible = false;

    group.addChild(fogSprite, driftSprite, vignetteSprite, thresholdGlow);

    return {
      zone,
      group,
      fogSprite,
      driftSprite,
      vignetteSprite,
      thresholdGlow,
      currentAlpha: EMPTY_POD_MIST_ALPHA,
      targetAlpha: EMPTY_POD_MIST_ALPHA,
      currentVignetteAlpha: 0,
      targetVignetteAlpha: 0,
      isLocked: false,
      isViewerInTrigger: false,
    };
  }

  /**
   * Computes target fog opacity for a pod according to P1.3 visibility rules.
   */
  static computeTargetOpacity(state: PodFogState): {
    readonly fogAlpha: number;
    readonly vignetteAlpha: number;
  } {
    if (state.isInsideAndAuthorized) {
      return { fogAlpha: 0, vignetteAlpha: 1 };
    }
    if (state.isLocked || state.accessMode !== 'open') {
      return { fogAlpha: 1, vignetteAlpha: 0 };
    }
    if (state.occupantCount > 0) {
      return { fogAlpha: UNLOCKED_OCCUPIED_MIST_ALPHA, vignetteAlpha: 0 };
    }
    return { fogAlpha: EMPTY_POD_MIST_ALPHA, vignetteAlpha: 0 };
  }

  /**
   * Updates target states for all pods (does not leak hidden interior state).
   */
  setPodStates(states: ReadonlyMap<string, PodFogState>): void {
    if (this.destroyed) return;
    for (const [zoneId, node] of this.nodes) {
      const state = states.get(zoneId);
      if (!state) continue;
      const targets = PrivateFogRenderer.computeTargetOpacity(state);
      node.targetAlpha = targets.fogAlpha;
      node.targetVignetteAlpha = targets.vignetteAlpha;
      node.isLocked = state.isLocked;
      node.isViewerInTrigger = state.isViewerInTrigger;
    }
  }

  /**
   * Immediately updates which pod threshold shows the soft keypad light ring
   * as the local avatar walks into/out of `gateTrigger` (60fps, no React lag).
   */
  setViewerTriggerZone(zoneId: string | null): void {
    if (this.destroyed) return;
    for (const [id, node] of this.nodes) {
      node.isViewerInTrigger = zoneId !== null && id === zoneId;
    }
  }

  /**
   * Smoothly animates insider/outsider fog transitions over ~280ms (instant under
   * `prefers-reduced-motion`) and low-cost ambient mist drift.
   */
  update(dtSeconds: number, elapsedSec: number, reducedMotion: boolean): void {
    if (this.destroyed) return;
    const stepAlpha = reducedMotion ? 1 : Math.min(1, (dtSeconds * 1000) / FOG_TRANSITION_MS * 2.2);

    let idx = 0;
    for (const node of this.nodes.values()) {
      node.currentAlpha = lerp(node.currentAlpha, node.targetAlpha, stepAlpha);
      if (Math.abs(node.currentAlpha - node.targetAlpha) < 0.004) {
        node.currentAlpha = node.targetAlpha;
      }

      node.currentVignetteAlpha = lerp(
        node.currentVignetteAlpha,
        node.targetVignetteAlpha,
        stepAlpha,
      );
      if (Math.abs(node.currentVignetteAlpha - node.targetVignetteAlpha) < 0.004) {
        node.currentVignetteAlpha = node.targetVignetteAlpha;
      }

      // Subtle breathing pulse when locked and ambient motion is permitted.
      const breath =
        reducedMotion || node.currentAlpha < 0.5
          ? 0
          : Math.sin(elapsedSec * 1.15 + idx * 1.3) * 0.025;
      node.fogSprite.alpha = Math.min(1, Math.max(0, node.currentAlpha + breath));
      node.fogSprite.visible = node.fogSprite.alpha > 0.005;

      // Drift overlay stays subtle and disabled under reduced-motion.
      if (!reducedMotion && node.currentAlpha > 0.4) {
        node.driftSprite.visible = true;
        node.driftSprite.alpha = node.currentAlpha * 0.35;
        node.driftSprite.position.set(
          Math.round(node.zone.bounds.x - FOG_BLEED_PX + Math.sin(elapsedSec * 0.45 + idx) * 2),
          Math.round(node.zone.bounds.y - FOG_BLEED_PX - 8 + Math.cos(elapsedSec * 0.38 + idx) * 1.5),
        );
      } else {
        node.driftSprite.visible = false;
      }

      node.vignetteSprite.alpha = node.currentVignetteAlpha;
      node.vignetteSprite.visible = node.currentVignetteAlpha > 0.005;

      // Tiny soft keypad threshold glow when outsider stands inside `gateTrigger`.
      // Never reveals interior avatars or table props.
      const door = node.zone.doorCollider;
      if (node.isViewerInTrigger && node.targetAlpha > 0.5 && door) {
        const glowColor = resolveThemeColor(
          node.isLocked ? 'privateFogGlowLocked' : 'privateFogGlowOpen',
        );
        const pulse = reducedMotion ? 0.22 : 0.16 + Math.sin(elapsedSec * 3.0) * 0.06;
        node.thresholdGlow.clear();
        node.thresholdGlow
          .ellipse(door.x + door.width / 2, door.y + door.height + 6, 36, 14)
          .fill({ color: glowColor, alpha: pulse });
        node.thresholdGlow.visible = true;
      } else {
        node.thresholdGlow.visible = false;
      }

      idx += 1;
    }
  }

  /**
   * Destroys all cached fog textures and PixiJS display objects cleanly
   * (React 19 StrictMode double-mount safe).
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const tex of this.textureCache.values()) {
      tex.destroy(true);
    }
    this.textureCache.clear();
    this.nodes.clear();
    this.cullables.length = 0;
    this.container.destroy({ children: true });
  }
}
