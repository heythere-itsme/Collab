/**
 * @fileoverview Original, copyright-clean blocky pixel-character texture baker
 * generating crisp 4-directional (`south`, `north`, `east`, `west`) sprite sets
 * for `idle`, `blink`, `speak`, `walk1`, `walk2`, `sit`, and `wave` poses.
 * Every texture enforces `scaleMode = 'nearest'` and palette-swappable
 * `AvatarAppearance` customization (skin, shirt, pants, hair, accessories).
 * @module @collab/web/engine/canvas/BlockyAvatarFactory
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 * @see D2.3 — Original blocky Roblox-inspired pixel character sprites
 */

import { Texture } from 'pixi.js';
import { COLORS } from '../../config/colors.config';
import { shadeHex } from '../../config/themeBridge';

export type AvatarDirection = 'south' | 'north' | 'east' | 'west';

export type AvatarHairStyle = 'short' | 'parted' | 'curly' | 'bun' | 'spiky';
export type AvatarAccessory = 'none' | 'cap' | 'headphones' | 'glasses' | 'beanie';
export type AvatarPose = 'idle' | 'blink' | 'speak' | 'walk1' | 'walk2' | 'sit' | 'wave';

/** Palette-swappable blocky character appearance options. */
export interface AvatarAppearance {
  readonly skinTone: string;
  readonly shirtColor: string;
  readonly pantsColor: string;
  readonly hairColor: string;
  readonly hairStyle: AvatarHairStyle;
  readonly accessory: AvatarAccessory;
}

export const AVATAR_SKIN_TONES = [
  '#F6D5B8',
  '#EAC09C',
  '#D4A177',
  '#B47E52',
  '#8A5A36',
  '#5C3B24',
] as const;

export const AVATAR_PANTS_COLORS = [
  '#2F3B52',
  '#3B4252',
  '#4A3F35',
  '#2D5A4B',
  '#5B5F6B',
] as const;

export const AVATAR_HAIR_COLORS = [
  '#2B2118',
  '#5A3A22',
  '#A66E38',
  '#D9B66C',
  '#8B3A3A',
  '#3F4656',
] as const;

export const AVATAR_HAIR_STYLES: readonly AvatarHairStyle[] = [
  'short',
  'parted',
  'curly',
  'bun',
  'spiky',
];

export const AVATAR_ACCESSORIES: readonly AvatarAccessory[] = [
  'none',
  'cap',
  'headphones',
  'glasses',
  'beanie',
];

export const DEFAULT_LOCAL_APPEARANCE: AvatarAppearance = {
  skinTone: '#EAC09C',
  shirtColor: COLORS.avatarLocal.hex,
  pantsColor: '#2F3B52',
  hairColor: '#3A2A1E',
  hairStyle: 'parted',
  accessory: 'headphones',
};

export const DEFAULT_REMOTE_APPEARANCE: AvatarAppearance = {
  skinTone: '#D4A177',
  shirtColor: COLORS.avatarRemote.hex,
  pantsColor: '#3B4252',
  hairColor: '#2B2118',
  hairStyle: 'short',
  accessory: 'none',
};

export const BLOCKY_SPRITE_WIDTH = 32;
export const BLOCKY_SPRITE_HEIGHT = 40;

const OUTLINE = COLORS.wallOutline.hex;
const LANYARD_WHITE = '#F2F4F8';
const LANYARD_BADGE = COLORS.lampWarm.hex;
const SHOE_COLOR = '#2C313C';
const MOUTH_COLOR = '#7D4133';
const MOUTH_OPEN_COLOR = '#3B1D1B';

/**
 * Draws an outlined blocky rectangle with optional 1px top highlight bevel and
 * bottom shade band mimicking tactile matte plastic/toy-block shading.
 */
function drawBevelBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  hi?: string,
  sh?: string,
): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  ctx.fillStyle = OUTLINE;
  ctx.fillRect(ix, iy, w, h);
  ctx.fillStyle = fill;
  ctx.fillRect(ix + 1, iy + 1, w - 2, h - 2);
  if (hi && h > 3) {
    ctx.fillStyle = hi;
    ctx.fillRect(ix + 1, iy + 1, w - 2, 1);
  }
  if (sh && h > 3) {
    ctx.fillStyle = sh;
    ctx.fillRect(ix + 1, iy + h - 2, w - 2, 1);
  }
}

function drawHair(
  ctx: CanvasRenderingContext2D,
  hx: number,
  hy: number,
  hw: number,
  dir: AvatarDirection,
  appearance: AvatarAppearance,
): void {
  const hair = appearance.hairColor;
  const hi = shadeHex(hair, 0.24);
  const sh = shadeHex(hair, -0.25);

  if (appearance.hairStyle === 'bun' && dir !== 'south') {
    drawBevelBox(ctx, hx + Math.floor(hw / 2) - 3, hy - 3, 6, 5, hair, hi, sh);
  }
  if (appearance.hairStyle === 'bun' && dir === 'south') {
    drawBevelBox(ctx, hx + Math.floor(hw / 2) - 3, hy - 2, 6, 4, hair, hi, sh);
  }

  ctx.fillStyle = OUTLINE;
  ctx.fillRect(hx - 1, hy - 1, hw + 2, 5);
  ctx.fillStyle = hair;
  ctx.fillRect(hx, hy, hw, 4);
  ctx.fillStyle = hi;
  ctx.fillRect(hx + 2, hy, Math.max(2, hw - 7), 1);

  if (dir === 'north') {
    ctx.fillStyle = hair;
    ctx.fillRect(hx, hy + 2, hw, 7);
    ctx.fillStyle = sh;
    ctx.fillRect(hx, hy + 7, hw, 2);
    return;
  }

  if (appearance.hairStyle === 'parted') {
    ctx.fillStyle = hair;
    ctx.fillRect(hx, hy + 4, 4, 2);
    ctx.fillRect(hx + hw - 3, hy + 4, 3, 2);
  } else if (appearance.hairStyle === 'curly') {
    ctx.fillStyle = hair;
    ctx.fillRect(hx - 1, hy + 2, 3, 5);
    ctx.fillRect(hx + hw - 2, hy + 2, 3, 5);
    ctx.fillStyle = hi;
    ctx.fillRect(hx + 1, hy - 1, 3, 2);
    ctx.fillRect(hx + 6, hy - 1, 3, 2);
    ctx.fillRect(hx + 10, hy - 1, 3, 2);
  } else if (appearance.hairStyle === 'spiky') {
    ctx.fillStyle = hair;
    ctx.fillRect(hx + 1, hy - 2, 3, 3);
    ctx.fillRect(hx + 6, hy - 3, 3, 4);
    ctx.fillRect(hx + 10, hy - 2, 3, 3);
  } else {
    ctx.fillStyle = hair;
    ctx.fillRect(hx, hy + 3, 2, 3);
    ctx.fillRect(hx + hw - 2, hy + 3, 2, 3);
  }
}

function drawAccessory(
  ctx: CanvasRenderingContext2D,
  hx: number,
  hy: number,
  hw: number,
  dir: AvatarDirection,
  appearance: AvatarAppearance,
): void {
  const acc = appearance.accessory;
  if (acc === 'none') return;

  if (acc === 'cap') {
    const capCol = shadeHex(appearance.shirtColor, -0.2);
    const capHi = shadeHex(capCol, 0.25);
    drawBevelBox(ctx, hx - 1, hy - 2, hw + 2, 6, capCol, capHi, OUTLINE);
    if (dir === 'south') {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(hx, hy + 3, hw, 3);
      ctx.fillStyle = shadeHex(capCol, -0.15);
      ctx.fillRect(hx + 1, hy + 3, hw - 2, 2);
    } else if (dir === 'east') {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(hx + hw - 2, hy + 2, 6, 3);
      ctx.fillStyle = shadeHex(capCol, -0.1);
      ctx.fillRect(hx + hw - 1, hy + 3, 4, 1);
    } else if (dir === 'west') {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(hx - 4, hy + 2, 6, 3);
      ctx.fillStyle = shadeHex(capCol, -0.1);
      ctx.fillRect(hx - 3, hy + 3, 4, 1);
    }
    return;
  }

  if (acc === 'beanie') {
    const col = COLORS.rugCoral.hex;
    drawBevelBox(ctx, hx - 1, hy - 3, hw + 2, 7, col, shadeHex(col, 0.22), shadeHex(col, -0.22));
    ctx.fillStyle = LANYARD_WHITE;
    ctx.fillRect(hx, hy + 2, hw, 2);
    drawBevelBox(ctx, hx + Math.floor(hw / 2) - 2, hy - 5, 4, 3, shadeHex(col, 0.15));
    return;
  }

  if (acc === 'headphones') {
    ctx.fillStyle = '#2B2D31';
    ctx.fillRect(hx, hy - 1, hw, 2);
    drawBevelBox(ctx, hx - 2, hy + 5, 4, 6, '#35373C', COLORS.avatarLocal.hex, '#1E1F22');
    drawBevelBox(ctx, hx + hw - 2, hy + 5, 4, 6, '#35373C', COLORS.avatarLocal.hex, '#1E1F22');
    return;
  }

  if (acc === 'glasses' && dir !== 'north') {
    ctx.fillStyle = '#1E1F22';
    if (dir === 'south') {
      ctx.fillRect(hx + 2, hy + 6, 5, 4);
      ctx.fillRect(hx + hw - 7, hy + 6, 5, 4);
      ctx.fillRect(hx + 7, hy + 7, hw - 14, 1);
      ctx.fillStyle = '#93C5FD';
      ctx.fillRect(hx + 3, hy + 7, 3, 2);
      ctx.fillRect(hx + hw - 6, hy + 7, 3, 2);
    } else if (dir === 'east') {
      ctx.fillRect(hx + hw - 6, hy + 6, 5, 4);
      ctx.fillStyle = '#93C5FD';
      ctx.fillRect(hx + hw - 5, hy + 7, 3, 2);
    } else {
      ctx.fillRect(hx + 1, hy + 6, 5, 4);
      ctx.fillStyle = '#93C5FD';
      ctx.fillRect(hx + 2, hy + 7, 3, 2);
    }
  }
}

/**
 * Draws a single 32x40 blocky pixel-art character frame onto a 2D canvas context.
 * Anchored with feet resting near `y = 37` so Y-sorting aligns cleanly at `footY`.
 */
export function drawBlockyAvatarFrame(
  ctx: CanvasRenderingContext2D,
  appearance: AvatarAppearance,
  dir: AvatarDirection,
  pose: AvatarPose,
): void {
  ctx.clearRect(0, 0, BLOCKY_SPRITE_WIDTH, BLOCKY_SPRITE_HEIGHT);
  ctx.imageSmoothingEnabled = false;

  const skin = appearance.skinTone;
  const skinHi = shadeHex(skin, 0.18);
  const skinSh = shadeHex(skin, -0.18);
  const shirt = appearance.shirtColor;
  const shirtHi = shadeHex(shirt, 0.25);
  const shirtSh = shadeHex(shirt, -0.22);
  const pants = appearance.pantsColor;
  const pantsSh = shadeHex(pants, -0.25);

  const bob = pose === 'walk1' || pose === 'walk2' ? -1 : pose === 'sit' ? 3 : 0;
  const leftLegOff = pose === 'walk1' ? -2 : pose === 'walk2' ? 2 : 0;
  const rightLegOff = pose === 'walk1' ? 2 : pose === 'walk2' ? -2 : 0;
  const leftArmOff = pose === 'walk1' ? 2 : pose === 'walk2' ? -2 : 0;
  const rightArmOff = pose === 'walk1' ? -2 : pose === 'walk2' ? 2 : 0;

  const isSide = dir === 'east' || dir === 'west';
  const headX = isSide ? 10 : 9;
  const headW = isSide ? 12 : 14;
  const headY = 5 + bob;
  const torsoX = isSide ? 11 : 10;
  const torsoW = isSide ? 10 : 12;
  const torsoY = 17 + bob;

  // 1. Legs (bent tucked pose when sitting to match chair/sofa height)
  if (pose === 'sit') {
    if (isSide) {
      drawBevelBox(ctx, 11, 29, 10, 6, pants, undefined, pantsSh);
      ctx.fillStyle = SHOE_COLOR;
      ctx.fillRect(dir === 'east' ? 18 : 11, 33, 4, 2);
    } else {
      drawBevelBox(ctx, 10, 29, 5, 6, pants, undefined, pantsSh);
      drawBevelBox(ctx, 17, 29, 5, 6, pants, undefined, pantsSh);
      ctx.fillStyle = SHOE_COLOR;
      ctx.fillRect(10, 33, 5, 2);
      ctx.fillRect(17, 33, 5, 2);
    }
  } else if (isSide) {
    drawBevelBox(ctx, 12 + leftLegOff, 27 + bob, 6, 10, pants, undefined, pantsSh);
    ctx.fillStyle = SHOE_COLOR;
    ctx.fillRect(12 + leftLegOff, 35 + bob, 6, 2);
    drawBevelBox(ctx, 14 + rightLegOff, 27 + bob, 6, 10, shadeHex(pants, 0.06), undefined, pantsSh);
    ctx.fillStyle = SHOE_COLOR;
    ctx.fillRect(14 + rightLegOff, 35 + bob, 6, 2);
  } else {
    drawBevelBox(ctx, 10, 27 + bob + leftLegOff * 0.5, 6, 10, pants, undefined, pantsSh);
    drawBevelBox(ctx, 16, 27 + bob + rightLegOff * 0.5, 6, 10, pants, undefined, pantsSh);
    ctx.fillStyle = SHOE_COLOR;
    ctx.fillRect(10, 35 + bob + leftLegOff * 0.5, 6, 2);
    ctx.fillRect(16, 35 + bob + rightLegOff * 0.5, 6, 2);
  }

  // 2. Back arm when facing sideways
  if (isSide && pose !== 'wave') {
    const backX = dir === 'east' ? 15 : 13;
    drawBevelBox(ctx, backX - rightArmOff * 0.5, torsoY + 1, 4, 9, shirtSh, shirt, OUTLINE);
  }

  // 3. Torso with collar & office lanyard detail
  drawBevelBox(ctx, torsoX, torsoY, torsoW, 11, shirt, shirtHi, shirtSh);
  if (dir === 'south') {
    ctx.fillStyle = LANYARD_WHITE;
    ctx.fillRect(14, torsoY + 1, 4, 2);
    ctx.fillStyle = LANYARD_BADGE;
    ctx.fillRect(15, torsoY + 3, 2, 3);
    ctx.fillStyle = LANYARD_WHITE;
    ctx.fillRect(14, torsoY + 6, 4, 2);
  } else if (dir === 'north') {
    ctx.fillStyle = shirtSh;
    ctx.fillRect(torsoX + 2, torsoY + 1, torsoW - 4, 2);
  }

  // 4. Chunky blocky arms (right arm raises upward during `wave` pose)
  if (!isSide) {
    drawBevelBox(ctx, 6, torsoY + leftArmOff, 4, 10, shirt, shirtHi, shirtSh);
    ctx.fillStyle = skin;
    ctx.fillRect(7, torsoY + 7 + leftArmOff, 2, 2);

    if (pose === 'wave') {
      drawBevelBox(ctx, 22, torsoY - 7, 4, 11, shirt, shirtHi, shirtSh);
      ctx.fillStyle = skin;
      ctx.fillRect(23, torsoY - 6, 2, 3);
    } else {
      drawBevelBox(ctx, 22, torsoY + rightArmOff, 4, 10, shirt, shirtHi, shirtSh);
      ctx.fillStyle = skin;
      ctx.fillRect(23, torsoY + 7 + rightArmOff, 2, 2);
    }
  } else {
    const armX = dir === 'east' ? 12 : 16;
    if (pose === 'wave') {
      drawBevelBox(ctx, armX, torsoY - 6, 4, 10, shirt, shirtHi, shirtSh);
      ctx.fillStyle = skin;
      ctx.fillRect(armX + 1, torsoY - 5, 2, 2);
    } else {
      drawBevelBox(ctx, armX + leftArmOff * 0.5, torsoY + 1, 4, 9, shirt, shirtHi, shirtSh);
      ctx.fillStyle = skin;
      ctx.fillRect(armX + 1 + leftArmOff * 0.5, torsoY + 7, 2, 2);
    }
  }

  // 5. Rounded-square blocky head
  drawBevelBox(ctx, headX, headY, headW, 13, skin, skinHi, skinSh);

  // 6. Eyes, eyebrows & animated mouth (blink/speak)
  if (dir === 'south') {
    const blink = pose === 'blink';
    // Eyebrows
    ctx.fillStyle = shadeHex(appearance.hairColor, -0.1);
    ctx.fillRect(headX + 2, headY + 4, 3, 1);
    ctx.fillRect(headX + headW - 5, headY + 4, 3, 1);
    if (blink) {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(headX + 3, headY + 7, 2, 1);
      ctx.fillRect(headX + headW - 5, headY + 7, 2, 1);
    } else {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(headX + 3, headY + 6, 2, 3);
      ctx.fillRect(headX + headW - 5, headY + 6, 2, 3);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(headX + 3, headY + 6, 1, 1);
      ctx.fillRect(headX + headW - 5, headY + 6, 1, 1);
    }
    if (pose === 'speak') {
      ctx.fillStyle = MOUTH_OPEN_COLOR;
      ctx.fillRect(headX + 5, headY + 10, 4, 2);
      ctx.fillStyle = '#FCA5A5';
      ctx.fillRect(headX + 6, headY + 11, 2, 1);
    } else {
      ctx.fillStyle = MOUTH_COLOR;
      ctx.fillRect(headX + 5, headY + 10, 4, 1);
    }
  } else if (dir === 'east' || dir === 'west') {
    const eyeX = dir === 'east' ? headX + headW - 4 : headX + 2;
    if (pose === 'blink') {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(eyeX, headY + 7, 2, 1);
    } else {
      ctx.fillStyle = OUTLINE;
      ctx.fillRect(eyeX, headY + 6, 2, 3);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(eyeX, headY + 6, 1, 1);
    }
    const mouthX = dir === 'east' ? headX + headW - 4 : headX + 1;
    ctx.fillStyle = pose === 'speak' ? MOUTH_OPEN_COLOR : MOUTH_COLOR;
    ctx.fillRect(mouthX, headY + 10, 3, pose === 'speak' ? 2 : 1);
  }

  // 7. Hair & accessory overlay
  drawHair(ctx, headX, headY, headW, dir, appearance);
  drawAccessory(ctx, headX, headY, headW, dir, appearance);
}

/** Complete directional texture map baked for one `AvatarAppearance`. */
export type BlockyDirectionalTextures = Record<AvatarDirection, Record<AvatarPose, Texture>>;

const ALL_DIRS: readonly AvatarDirection[] = ['south', 'north', 'east', 'west'];
const ALL_POSES: readonly AvatarPose[] = ['idle', 'blink', 'speak', 'walk1', 'walk2', 'sit', 'wave'];

/**
 * Generates crisp nearest-neighbor PixiJS v8 textures for every facing direction
 * and animation pose. Works completely offline (zero network dependency) and
 * serves as both primary customizable blocky avatar renderer and fallback.
 */
export function bakeBlockyAvatarTextures(appearance: AvatarAppearance): BlockyDirectionalTextures {
  const result = {} as BlockyDirectionalTextures;

  for (const dir of ALL_DIRS) {
    const poseMap = {} as Record<AvatarPose, Texture>;
    for (const pose of ALL_POSES) {
      const canvas = document.createElement('canvas');
      canvas.width = BLOCKY_SPRITE_WIDTH;
      canvas.height = BLOCKY_SPRITE_HEIGHT;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        drawBlockyAvatarFrame(ctx, appearance, dir, pose);
      }
      const texture = Texture.from(canvas);
      // WHY (D2.1): Enforce nearest-neighbor sampling on every pixel-baked
      // character texture so silhouettes never blur on HiDPI or zoomed views.
      texture.source.scaleMode = 'nearest';
      poseMap[pose] = texture;
    }
    result[dir] = poseMap;
  }

  return result;
}

/**
 * Releases GPU textures owned by a previously baked `BlockyDirectionalTextures` set.
 */
export function destroyBlockyAvatarTextures(textures: BlockyDirectionalTextures): void {
  for (const dir of ALL_DIRS) {
    for (const pose of ALL_POSES) {
      textures[dir][pose].destroy(true);
    }
  }
}

/**
 * Renders a crisp pixel preview of `appearance` directly into a DOM `<canvas>`
 * inside the Lobby customization drawer.
 */
export function renderAppearancePreview(
  canvas: HTMLCanvasElement,
  appearance: AvatarAppearance,
  dir: AvatarDirection = 'south',
  pose: AvatarPose = 'idle',
): void {
  canvas.width = BLOCKY_SPRITE_WIDTH;
  canvas.height = BLOCKY_SPRITE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  drawBlockyAvatarFrame(ctx, appearance, dir, pose);
}
