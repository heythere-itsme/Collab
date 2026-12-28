/**
 * @fileoverview Manifest-driven pixel prop loader enforcing `scaleMode = 'nearest'`
 * on all loaded PNG textures with crisp procedural canvas fallback sprites if
 * any asset fails to load (e.g. offline/404 failure test).
 * @module @collab/web/engine/canvas/PixelPropTextures
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 * @see D2.4 — Detailed room-by-room pixel office environments & props
 */

import { Assets, Texture } from 'pixi.js';
import { ASSETS_MANIFEST, type SpriteAssetKey } from '../../config/assets.manifest';
import { COLORS } from '../../config/colors.config';

export type PropSpriteKey = Extract<
  SpriteAssetKey,
  | 'furnitureDesk'
  | 'propPlant'
  | 'propEspresso'
  | 'propVending'
  | 'propWhiteboard'
  | 'propSofa'
  | 'propBookshelf'
  | 'propTripod'
  | 'propSwivelChair'
>;

export type PropTextureMap = Record<PropSpriteKey, Texture>;

const PROP_KEYS: readonly PropSpriteKey[] = [
  'furnitureDesk',
  'propPlant',
  'propEspresso',
  'propVending',
  'propWhiteboard',
  'propSofa',
  'propBookshelf',
  'propTripod',
  'propSwivelChair',
];

/**
 * Generates a crisp nearest-neighbor procedural fallback prop texture when a
 * manifest PNG fails to load so the scene never shows broken boxes or crashes.
 */
function buildFallbackPropTexture(key: PropSpriteKey): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = key === 'propVending' || key === 'propBookshelf' ? 36 : 32;
  canvas.height = key === 'propVending' || key === 'propBookshelf' ? 48 : 36;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    const w = canvas.width;
    const h = canvas.height;
    const fill =
      key === 'propPlant'
        ? COLORS.leafBright.hex
        : key === 'propSofa'
          ? COLORS.sofaTeal.hex
          : key === 'propWhiteboard'
            ? COLORS.metalLight.hex
            : key === 'propVending' || key === 'propTripod'
              ? COLORS.wallFill.hex
              : COLORS.woodTop.hex;
    const front =
      key === 'propPlant'
        ? COLORS.floorCafeB.hex
        : key === 'propSofa'
          ? COLORS.sofaTealDark.hex
          : COLORS.woodFront.hex;
    ctx.fillStyle = COLORS.wallOutline.hex;
    ctx.fillRect(2, 2, w - 4, h - 4);
    ctx.fillStyle = fill;
    ctx.fillRect(4, 4, w - 8, Math.floor((h - 8) * 0.6));
    ctx.fillStyle = front;
    ctx.fillRect(4, Math.floor((h - 8) * 0.6) + 4, w - 8, Math.floor((h - 8) * 0.4));
  }
  const tex = Texture.from(canvas);
  tex.source.scaleMode = 'nearest';
  return tex;
}

/**
 * Loads all manifest prop PNGs once, forces `scaleMode = 'nearest'` on every
 * texture source, and falls back gracefully to crisp pixel-baked boxes per key.
 */
export async function loadPropTextures(): Promise<PropTextureMap> {
  const map = {} as PropTextureMap;

  await Promise.all(
    PROP_KEYS.map(async (key) => {
      try {
        const entry = ASSETS_MANIFEST.sprites[key];
        const texture = await Assets.load<Texture>(entry.path);
        // WHY (D2.1): Prevent bilinear blurring when zooming pixel-art props.
        texture.source.scaleMode = 'nearest';
        map[key] = texture;
      } catch {
        map[key] = buildFallbackPropTexture(key);
      }
    }),
  );

  return map;
}
