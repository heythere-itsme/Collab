/**
 * @fileoverview Semi-3D (2.5D oblique 3/4) PixiJS v8 office environment builder
 * constructing all 6 depth-ordered layers:
 * - Layer 0: `FloorLayer` (baked nearest-neighbor tile patterns per room)
 * - Layer 1: `FloorDecalLayer` (woven rugs, door mats, stage spotlight cones)
 * - Layer 2: `ShadowLayer` (contact AO strips, stepped oblique drop shadows)
 * - Layer 3: `YSortedWorldLayer` (extruded walls, furniture, props, avatars)
 * - Layer 4: `OverheadCanopyLayer` (wall caps, lintels, pendant lamps)
 * - Layer 5: `PrivateFogLayer` (inserted by `StageManager` above canopy, below HUD)
 * - Layer 6: `WorldHudLayer` (pixel room signage, lock LEDs, `"LOCKED • N"` badges, nameplates)
 * @module @collab/web/engine/canvas/PixelOfficeRenderer
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 * @see D2.2 — Semi-3D oblique 3/4 world & strict depth sorting
 * @see D2.4 — Detailed room-by-room pixel office environments & props
 * @see P1.1 — 4 compact passcode-gated private pods replacing 2 large vaults
 * @see P1.3 — Rounded dark fog-of-war compatibility & animated keypad LEDs
 */

import type { PodAccessMode } from '@collab/shared';
import { Container, Graphics, Sprite, Text, Texture, TilingSprite } from 'pixi.js';
import { COLORS, type HexColor } from '../../config/colors.config';
import { shadeHex } from '../../config/themeBridge';
import type { ParsedFloorplan, PrivateZone, WorldRect } from '../physics/TiledMapParser';
import type { PropTextureMap } from './PixelPropTextures';

/** Vertical extrusion height of wall front faces (unit: pixels). */
export const WALL_FACE_HEIGHT_PX = 26;

/** Baseboard trim thickness along the bottom of wall front faces (unit: pixels). */
const BASEBOARD_HEIGHT_PX = 6;

/** Vertical extrusion height of desk/table front faces (unit: pixels). */
const FURNITURE_FACE_HEIGHT_PX = 16;

export interface VaultVisualState {
  readonly isLocked: boolean;
  readonly isAuthorized: boolean;
  readonly hasPendingKnocks: boolean;
  readonly occupantCount: number;
  readonly accessMode?: PodAccessMode;
}

export interface OfficeSceneLayers {
  readonly floorLayer: Container;
  readonly decalLayer: Container;
  readonly shadowLayer: Container;
  readonly ySortedLayer: Container;
  readonly overheadLayer: Container;
  readonly worldHudLayer: Container;
  readonly vaultVeils: Map<string, Graphics>;
  readonly vaultLeds: Map<string, Graphics>;
  readonly vaultLedPositions: Map<string, { readonly x: number; readonly y: number }>;
  readonly vaultBadges: Map<string, Text>;
  readonly vaultLockGlyphs: Map<string, Graphics>;
  readonly stageScreens: Graphics[];
  readonly steamPuffs: Graphics[];
  readonly spotlightCones: Graphics[];
  readonly doorGraphics: Map<string, Graphics>;
  readonly seatGraphics: Map<string, Graphics>;
  readonly cullables: Array<{
    readonly displayObject: Graphics | Text | Sprite | Container | TilingSprite;
    readonly bounds: Pick<WorldRect, 'x' | 'y' | 'width' | 'height'>;
  }>;
  readonly ownedTextures: Texture[];
}

function makePatternTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, s: number) => void,
): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    draw(ctx, size);
  }
  const tex = Texture.from(canvas);
  // WHY (D2.1): Nearest-neighbor sampling preserves crisp pixel grout & plank seams.
  tex.source.scaleMode = 'nearest';
  return tex;
}

function buildFloorPattern(zoneId: string): Texture {
  if (zoneId === 'atrium-lobby') {
    return makePatternTexture(64, (ctx) => {
      ctx.fillStyle = COLORS.floorAtriumA.hex;
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillRect(32, 32, 32, 32);
      ctx.fillStyle = COLORS.floorAtriumB.hex;
      ctx.fillRect(32, 0, 32, 32);
      ctx.fillRect(0, 32, 32, 32);
      ctx.fillStyle = shadeHex(COLORS.floorAtriumB.hex, -0.08);
      ctx.fillRect(0, 31, 64, 1);
      ctx.fillRect(31, 0, 1, 64);
      ctx.fillRect(63, 0, 1, 64);
      ctx.fillRect(0, 63, 64, 1);
      // Marble sparkle pixels
      ctx.fillStyle = shadeHex(COLORS.floorAtriumA.hex, 0.2);
      ctx.fillRect(6, 6, 4, 2);
      ctx.fillRect(42, 38, 4, 2);
    });
  }
  if (zoneId === 'cubicle-west') {
    return makePatternTexture(32, (ctx) => {
      ctx.fillStyle = COLORS.floorCubicleA.hex;
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillStyle = COLORS.floorCubicleB.hex;
      ctx.fillRect(0, 0, 16, 16);
      ctx.fillRect(16, 16, 16, 16);
      ctx.fillStyle = shadeHex(COLORS.floorCubicleB.hex, -0.1);
      ctx.fillRect(0, 15, 32, 1);
      ctx.fillRect(15, 0, 1, 32);
      ctx.fillRect(31, 0, 1, 32);
      ctx.fillRect(0, 31, 32, 1);
      // Fine carpet weave stipple
      ctx.fillStyle = shadeHex(COLORS.floorCubicleA.hex, 0.08);
      ctx.fillRect(4, 4, 2, 2);
      ctx.fillRect(20, 10, 2, 2);
    });
  }
  if (zoneId === 'cafeteria-ne') {
    return makePatternTexture(64, (ctx) => {
      ctx.fillStyle = COLORS.floorCafeA.hex;
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillRect(32, 32, 32, 32);
      ctx.fillStyle = COLORS.floorCafeB.hex;
      ctx.fillRect(32, 0, 32, 32);
      ctx.fillRect(0, 32, 32, 32);
      ctx.fillStyle = shadeHex(COLORS.floorCafeB.hex, -0.14);
      ctx.fillRect(0, 31, 64, 1);
      ctx.fillRect(31, 0, 1, 64);
      ctx.fillRect(0, 63, 64, 1);
      ctx.fillRect(63, 0, 1, 64);
      ctx.fillStyle = shadeHex(COLORS.floorCafeA.hex, 0.2);
      ctx.fillRect(4, 4, 3, 2);
    });
  }
  if (zoneId === 'lounge-sw') {
    return makePatternTexture(64, (ctx) => {
      ctx.fillStyle = COLORS.floorLoungeA.hex;
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = COLORS.floorLoungeB.hex;
      ctx.fillRect(0, 16, 64, 16);
      ctx.fillRect(0, 48, 64, 16);
      // Plank seams & wood grain pixels
      ctx.fillStyle = shadeHex(COLORS.floorLoungeB.hex, -0.2);
      for (const y of [15, 31, 47, 63]) {
        ctx.fillRect(0, y, 64, 1);
      }
      ctx.fillRect(22, 0, 1, 16);
      ctx.fillRect(46, 16, 1, 16);
      ctx.fillRect(14, 32, 1, 16);
      ctx.fillRect(38, 48, 1, 16);
      ctx.fillStyle = shadeHex(COLORS.floorLoungeA.hex, 0.14);
      ctx.fillRect(6, 5, 10, 1);
      ctx.fillRect(30, 37, 12, 1);
    });
  }
  if (zoneId.startsWith('private-pod-') || zoneId === 'private-vault-a' || zoneId === 'private-vault-b') {
    return makePatternTexture(64, (ctx) => {
      ctx.fillStyle = COLORS.floorVaultA.hex;
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = COLORS.floorVaultB.hex;
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillRect(32, 32, 32, 32);
      ctx.fillStyle = shadeHex(COLORS.floorVaultB.hex, -0.18);
      ctx.fillRect(0, 15, 64, 1);
      ctx.fillRect(0, 31, 64, 1);
      ctx.fillRect(0, 47, 64, 1);
      ctx.fillRect(0, 63, 64, 1);
      ctx.fillRect(31, 0, 1, 64);
    });
  }
  if (zoneId === 'video-stage-se' || zoneId === 'video-pod-se') {
    return makePatternTexture(32, (ctx) => {
      ctx.fillStyle = COLORS.floorVideoA.hex;
      ctx.fillRect(0, 0, 32, 32);
      ctx.fillStyle = COLORS.floorVideoB.hex;
      for (let y = 0; y < 32; y += 4) {
        ctx.fillRect(0, y, 32, 2);
      }
      ctx.fillStyle = shadeHex(COLORS.floorVideoA.hex, 0.08);
      ctx.fillRect(0, 31, 32, 1);
      ctx.fillRect(31, 0, 1, 32);
    });
  }
  return makePatternTexture(64, (ctx) => {
    ctx.fillStyle = COLORS.floorCorridor.hex;
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = COLORS.floorCorridorAlt.hex;
    ctx.fillRect(0, 0, 32, 32);
    ctx.fillRect(32, 32, 32, 32);
    ctx.fillStyle = shadeHex(COLORS.floorCorridorAlt.hex, -0.1);
    ctx.fillRect(0, 31, 64, 1);
    ctx.fillRect(31, 0, 1, 64);
  });
}

function addWovenRug(
  decalLayer: Container,
  x: number,
  y: number,
  w: number,
  h: number,
  baseHex: HexColor,
  stripeHex: HexColor,
): void {
  const g = new Graphics();
  // Pixel fringe ticks on left/right edges
  for (let fy = y + 4; fy < y + h - 4; fy += 6) {
    g.rect(x - 4, fy, 4, 3).fill({ color: COLORS.floorAtriumA.hex, alpha: 0.9 });
    g.rect(x + w, fy, 4, 3).fill({ color: COLORS.floorAtriumA.hex, alpha: 0.9 });
  }
  g.rect(x - 2, y - 2, w + 4, h + 4).fill({ color: COLORS.wallOutline.hex, alpha: 0.5 });
  g.rect(x, y, w, h).fill({ color: baseHex });
  g.rect(x + 8, y + 8, w - 16, h - 16).stroke({ color: stripeHex, width: 4 });
  g.rect(x + 18, y + 18, w - 36, h - 36).fill({ color: shadeHex(baseHex, 0.12) });
  decalLayer.addChild(g);
}

function addPropSprite(
  layers: OfficeSceneLayers,
  texture: Texture,
  footX: number,
  footY: number,
  scale = 1.2,
  shadowW = 28,
  shadowH = 10,
): Sprite {
  const shadow = new Graphics()
    .ellipse(footX + 4, footY + 2, shadowW / 2, shadowH / 2)
    .fill({ color: COLORS.shadowInk.hex, alpha: 0.28 });
  layers.shadowLayer.addChild(shadow);

  const sprite = new Sprite(texture);
  sprite.anchor.set(0.5, 0.95);
  sprite.scale.set(scale);
  sprite.roundPixels = true;
  sprite.position.set(Math.round(footX), Math.round(footY));
  sprite.zIndex = footY;
  layers.ySortedLayer.addChild(sprite);

  const estW = Math.ceil(texture.width * scale);
  const estH = Math.ceil(texture.height * scale);
  layers.cullables.push({
    displayObject: sprite,
    bounds: { x: footX - estW / 2, y: footY - estH, width: estW, height: estH },
  });
  return sprite;
}

function renderExtrudedWall(layers: OfficeSceneLayers, wall: WorldRect): void {
  const isPodWall = wall.name.startsWith('vault_') || wall.name.startsWith('pod_');
  const isVideoWall = wall.name.startsWith('video_wing_');
  const isDivider = wall.name === 'lounge_divider_pillar';

  // Soft contact AO shadow strip along the floor under every wall base.
  const shadow = new Graphics()
    .rect(wall.x + 4, wall.y + wall.height - 2, wall.width + 6, 12)
    .fill({ color: COLORS.shadowInk.hex, alpha: 0.28 });
  layers.shadowLayer.addChild(shadow);

  // Tall front vertical face placed in `YSortedWorldLayer` so avatars behind north
  // walls are cleanly occluded while avatars south of walls appear in front.
  const face = new Graphics();
  const faceY = wall.y + wall.height - WALL_FACE_HEIGHT_PX;
  const faceColor = isVideoWall
    ? COLORS.floorVideoA.hex
    : isPodWall
      ? COLORS.wallFill.hex
      : isDivider
        ? COLORS.woodFront.hex
        : COLORS.wallFill.hex;

  face
    .rect(wall.x, faceY, wall.width, WALL_FACE_HEIGHT_PX)
    .fill({ color: faceColor })
    .rect(wall.x, wall.y + wall.height - BASEBOARD_HEIGHT_PX, wall.width, BASEBOARD_HEIGHT_PX)
    .fill({ color: isDivider ? COLORS.woodDark.hex : COLORS.wallBaseboard.hex })
    .rect(wall.x, faceY, wall.width, WALL_FACE_HEIGHT_PX)
    .stroke({ color: COLORS.wallOutline.hex, width: 2 });

  // Frosted-glass horizontal blind partitions on compact pod south walls (P1.1).
  if (isPodWall && wall.name.includes('_south_') && wall.width > wall.height) {
    const gx = wall.x + 12;
    const gw = Math.max(20, wall.width - 24);
    face
      .rect(gx, faceY + 4, gw, WALL_FACE_HEIGHT_PX - 12)
      .fill({ color: COLORS.glassFrost.hex, alpha: 0.52 })
      .stroke({ color: COLORS.wallOutline.hex, width: 1 });
    for (let by = faceY + 7; by < faceY + WALL_FACE_HEIGHT_PX - 9; by += 3) {
      face.rect(gx + 1, by, gw - 2, 1).fill({ color: COLORS.uiText.hex, alpha: 0.35 });
    }
  }

  // Acoustic slate paneling along pod interior north walls (P1.1).
  if (isPodWall && wall.name.includes('_north') && wall.width > wall.height) {
    for (let sx = wall.x + 36; sx < wall.x + wall.width - 36; sx += 14) {
      face
        .rect(sx, faceY + 2, 6, WALL_FACE_HEIGHT_PX - BASEBOARD_HEIGHT_PX - 3)
        .fill({ color: COLORS.wallCap.hex, alpha: 0.85 });
      face
        .rect(sx + 6, faceY + 2, 2, WALL_FACE_HEIGHT_PX - BASEBOARD_HEIGHT_PX - 3)
        .fill({ color: COLORS.wallOutline.hex, alpha: 0.55 });
    }
  }

  // Ribbed acoustic slat panels on video studio walls.
  if (isVideoWall && wall.width > wall.height) {
    for (let sx = wall.x + 8; sx < wall.x + wall.width - 6; sx += 12) {
      face
        .rect(sx, faceY + 2, 4, WALL_FACE_HEIGHT_PX - BASEBOARD_HEIGHT_PX - 2)
        .fill({ color: COLORS.woodFront.hex, alpha: 0.72 });
    }
  }

  face.zIndex = wall.y + wall.height;
  layers.ySortedLayer.addChild(face);
  layers.cullables.push({
    displayObject: face,
    bounds: { x: wall.x, y: faceY, width: wall.width, height: WALL_FACE_HEIGHT_PX },
  });

  // Upper wall cap raised onto `OverheadCanopyLayer` with crisp bevel trim.
  const cap = new Graphics();
  const capY = wall.y - WALL_FACE_HEIGHT_PX;
  const capFill = isDivider ? COLORS.woodTop.hex : COLORS.wallCap.hex;
  const capTrim = isDivider ? shadeHex(COLORS.woodTop.hex, 0.25) : COLORS.wallCapTrim.hex;
  cap
    .rect(wall.x, capY, wall.width, wall.height)
    .fill({ color: capFill })
    .rect(wall.x + 2, capY + 2, Math.max(0, wall.width - 4), Math.min(4, wall.height))
    .fill({ color: capTrim, alpha: 0.85 })
    .rect(wall.x, capY, wall.width, wall.height)
    .stroke({ color: COLORS.wallOutline.hex, width: 2 });
  layers.overheadLayer.addChild(cap);
  layers.cullables.push({
    displayObject: cap,
    bounds: { x: wall.x, y: capY, width: wall.width, height: wall.height },
  });
}

function drawMonitorOnDesk(g: Graphics, mx: number, my: number, w = 24, variant = 0): void {
  g.rect(mx, my, w, 13).fill({ color: COLORS.wallOutline.hex });
  g.rect(mx + 2, my + 2, w - 4, 9).fill({ color: COLORS.uiPanel.hex });
  g.rect(mx + 3, my + 3, w - 6, 7).fill({
    color: variant === 0 ? COLORS.monitorGlow.hex : COLORS.avatarLocal.hex,
    alpha: 0.88,
  });
  // Tiny pixel code / spreadsheet lines
  g.rect(mx + 5, my + 5, Math.floor((w - 10) * 0.6), 1).fill({ color: COLORS.uiText.hex });
  g.rect(mx + 5, my + 7, Math.floor((w - 10) * 0.85), 1).fill({ color: COLORS.uiPanel.hex, alpha: 0.45 });
  g.rect(mx + w / 2 - 2, my + 13, 4, 3).fill({ color: COLORS.metalDark.hex });
}

function renderExtrudedFurniture(
  layers: OfficeSceneLayers,
  item: WorldRect,
  props: PropTextureMap,
): void {
  // Stepped oblique pixel drop shadow
  const shadow = new Graphics()
    .rect(item.x + 6, item.y + item.height - 2, item.width + 4, 10)
    .fill({ color: COLORS.shadowInk.hex, alpha: 0.25 });
  layers.shadowLayer.addChild(shadow);

  const g = new Graphics();
  const faceY = item.y + item.height;
  const isCubicle = item.name.startsWith('cubicle_pod_');
  const isReception = item.name === 'atrium_reception_desk';
  const isCafeCounter = item.name === 'cafeteria_service_counter';
  const isWhiteboard = item.name === 'lounge_whiteboard';

  if (isWhiteboard) {
    g.rect(item.x, item.y - 26, item.width, 28).fill({ color: COLORS.metalLight.hex });
    g.rect(item.x + 4, item.y - 22, item.width - 8, 20).fill({ color: '#F8FAFC' });
    g.rect(item.x, item.y - 26, item.width, 28).stroke({ color: COLORS.wallOutline.hex, width: 2 });
    // Mini flowchart diagram pixels
    g.rect(item.x + 18, item.y - 18, 22, 10).fill({ color: COLORS.avatarLocal.hex });
    g.rect(item.x + 44, item.y - 14, 16, 2).fill({ color: COLORS.wallFill.hex });
    g.rect(item.x + 64, item.y - 18, 24, 10).fill({ color: COLORS.zoneHighlight.hex });
    g.rect(item.x + 92, item.y - 14, 16, 2).fill({ color: COLORS.wallFill.hex });
    g.rect(item.x + 112, item.y - 18, 28, 10).fill({ color: COLORS.uiAmber.hex });
    g.rect(item.x + 150, item.y - 18, 26, 3).fill({ color: COLORS.rugCoral.hex });
    g.rect(item.x + 150, item.y - 12, 20, 2).fill({ color: COLORS.metalDark.hex });
    g.zIndex = faceY;
    layers.ySortedLayer.addChild(g);
    layers.cullables.push({
      displayObject: g,
      bounds: { x: item.x, y: item.y - 28, width: item.width, height: item.height + 28 },
    });
    return;
  }

  // Base top plane + front vertical extruded face with directional top-left lighting
  const topColor = isCafeCounter
    ? COLORS.floorAtriumA.hex
    : isReception
      ? COLORS.woodTop.hex
      : COLORS.woodTop.hex;
  const frontColor = isCafeCounter
    ? COLORS.sofaTealDark.hex
    : isReception
      ? COLORS.woodDark.hex
      : COLORS.woodFront.hex;

  g.rect(item.x, item.y - 4, item.width, item.height + 4).fill({ color: topColor });
  g.rect(item.x + 2, item.y - 2, item.width - 4, 3).fill({ color: shadeHex(topColor, 0.28) });
  g.rect(item.x, faceY - FURNITURE_FACE_HEIGHT_PX, item.width, FURNITURE_FACE_HEIGHT_PX).fill({
    color: frontColor,
  });
  g.rect(item.x, faceY - 4, item.width, 4).fill({ color: shadeHex(frontColor, -0.22) });
  g.rect(item.x, item.y - 4, item.width, item.height + 4).stroke({
    color: COLORS.wallOutline.hex,
    width: 2,
  });

  if (isReception) {
    // Stepped reception front trim + dual monitors + brass service bell
    g.rect(item.x + 12, faceY - 12, item.width - 24, 6).fill({ color: COLORS.woodTop.hex, alpha: 0.4 });
    drawMonitorOnDesk(g, item.x + 36, item.y + 4, 28, 0);
    drawMonitorOnDesk(g, item.x + 76, item.y + 4, 28, 1);
    g.rect(item.x + 148, item.y + 12, 12, 8).fill({ color: COLORS.lampWarm.hex });
    g.rect(item.x + 148, item.y + 12, 12, 8).stroke({ color: COLORS.wallOutline.hex, width: 1 });
  } else if (isCubicle) {
    // Half-height blue fabric cubicle divider rising behind the desks
    g.rect(item.x, item.y - 18, item.width, 16).fill({ color: COLORS.fabricBlue.hex });
    g.rect(item.x + 2, item.y - 16, item.width - 4, 3).fill({ color: shadeHex(COLORS.fabricBlue.hex, 0.22) });
    g.rect(item.x, item.y - 18, item.width, 16).stroke({ color: COLORS.wallOutline.hex, width: 2 });
    // Dual glowing monitors, sticky notes, keyboard & mug
    drawMonitorOnDesk(g, item.x + 24, item.y + 2, 24, 0);
    drawMonitorOnDesk(g, item.x + 56, item.y + 2, 24, 1);
    drawMonitorOnDesk(g, item.x + 98, item.y + 2, 24, 0);
    g.rect(item.x + 10, item.y - 11, 8, 6).fill({ color: COLORS.lampWarm.hex });
    g.rect(item.x + 132, item.y + 10, 7, 7).fill({ color: COLORS.rugCoral.hex });
    g.rect(item.x + 30, item.y + 20, 22, 5).fill({ color: COLORS.uiSurface.hex });
    g.rect(item.x + 102, item.y + 20, 22, 5).fill({ color: COLORS.uiSurface.hex });
  } else if (isCafeCounter) {
    // Subway-tile backsplash accent behind café counter
    g.rect(item.x - 2, item.y - 24, item.width + 4, 20).fill({ color: COLORS.floorCafeA.hex });
    for (let tx = item.x; tx < item.x + item.width; tx += 18) {
      g.rect(tx, item.y - 14, 18, 1).fill({ color: COLORS.metalLight.hex });
      g.rect(tx, item.y - 24, 1, 20).fill({ color: COLORS.metalLight.hex });
    }
    g.rect(item.x - 2, item.y - 24, item.width + 4, 20).stroke({ color: COLORS.wallOutline.hex, width: 2 });
    // Pastry glass display case on right half
    const px = item.x + 230;
    g.rect(px, item.y - 10, 96, 32).fill({ color: COLORS.glassFrost.hex, alpha: 0.65 });
    g.rect(px, item.y - 10, 96, 32).stroke({ color: COLORS.wallOutline.hex, width: 2 });
    for (let i = 0; i < 4; i += 1) {
      g.rect(px + 12 + i * 20, item.y + 6, 12, 8).fill({ color: COLORS.rugGold.hex });
    }
    // Espresso machine prop seated ON TOP of counter (zIndex above counter face!)
    const espresso = addPropSprite(layers, props.propEspresso, item.x + 84, item.y + 22, 1.35, 34, 10);
    espresso.zIndex = faceY + 2;
    // Animated pixel steam puffs rising above espresso machine
    for (let i = 0; i < 3; i += 1) {
      const puff = new Graphics()
        .rect(-3, -3, 6, 6)
        .fill({ color: '#FFFFFF', alpha: 0.72 });
      puff.position.set(item.x + 84 + (i - 1) * 5, item.y - 18 - i * 8);
      layers.overheadLayer.addChild(puff);
      layers.steamPuffs.push(puff);
    }
  } else if (item.name.startsWith('cafeteria_table_')) {
    // Food trays & cups on café dining tables
    g.rect(item.x + 18, item.y + 10, 26, 16).fill({ color: COLORS.metalLight.hex });
    g.rect(item.x + 22, item.y + 13, 8, 8).fill({ color: COLORS.rugCoral.hex });
    g.rect(item.x + 82, item.y + 14, 24, 14).fill({ color: COLORS.rugTeal.hex });
    g.rect(item.x + 62, item.y + 12, 6, 6).fill({ color: COLORS.floorCafeA.hex });
    // Bench seat edge below table
    g.rect(item.x + 14, item.y + item.height + 2, item.width - 28, 6).fill({
      color: COLORS.woodDark.hex,
    });
  } else if (item.name.startsWith('lounge_table_')) {
    // Brainstorm papers & coffee cups
    g.rect(item.x + 20, item.y + 12, 22, 16).fill({ color: '#F8FAFC' });
    g.rect(item.x + 84, item.y + 10, 8, 8).fill({ color: COLORS.rugGold.hex });
    g.rect(item.x + 56, item.y + 20, 20, 12).fill({ color: COLORS.avatarLocal.hex, alpha: 0.8 });
  }

  g.zIndex = faceY;
  layers.ySortedLayer.addChild(g);
  layers.cullables.push({
    displayObject: g,
    bounds: { x: item.x - 4, y: item.y - 26, width: item.width + 8, height: item.height + 34 },
  });
}

function addRoomSignage(layers: OfficeSceneLayers, zone: PrivateZone): void {
  const shortLabels: Record<string, string> = {
    'atrium-lobby': 'ATRIUM & RECEPTION',
    'cubicle-west': 'CUBICLE WING',
    'cafeteria-ne': 'CAFETERIA & CAFE',
    'lounge-sw': 'COLLAB LOUNGE',
    'private-pod-1': 'POD 1',
    'private-pod-2': 'POD 2',
    'private-pod-3': 'POD 3',
    'private-pod-4': 'POD 4',
    'video-stage-se': 'TOWN HALL STAGE',
    'video-pod-se': 'HUDDLE VIDEO POD',
  };
  const labelText = shortLabels[zone.zoneId] ?? zone.label.toUpperCase();
  const isCompactPod = zone.kind === 'private_invite';
  const accent: HexColor =
    zone.kind === 'private_invite'
      ? COLORS.avatarRemote.hex
      : zone.kind === 'video_call'
        ? COLORS.avatarLocal.hex
        : COLORS.zoneHighlight.hex;

  const badge = new Container();
  const text = new Text({
    text: labelText,
    style: {
      fill: COLORS.uiText.hex,
      fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
      fontSize: isCompactPod ? 9 : 10,
      fontWeight: '700',
      letterSpacing: 1,
    },
  });
  text.anchor.set(0.5, 0.5);
  const w = Math.ceil(labelText.length * 6.8 + 18);
  const h = isCompactPod ? 16 : 20;
  const bg = new Graphics()
    .roundRect(-w / 2 - 1, -h / 2 - 1, w + 2, h + 2, 4)
    .fill({ color: COLORS.wallOutline.hex, alpha: 0.92 })
    .roundRect(-w / 2, -h / 2, w, h, 3)
    .fill({ color: COLORS.uiPanel.hex, alpha: 0.92 })
    .rect(-w / 2 + 2, h / 2 - 3, w - 4, 2)
    .fill({ color: accent });
  badge.addChild(bg, text);
  if (isCompactPod) {
    // Place pod plaque strictly above north wall cap so it stays crisp over dark fog (P1.3).
    badge.position.set(
      Math.round(zone.bounds.x + zone.bounds.width / 2),
      Math.round(zone.bounds.y - 34),
    );
  } else {
    badge.position.set(Math.round(zone.bounds.x + w / 2 + 16), Math.round(zone.bounds.y + 20));
  }
  layers.worldHudLayer.addChild(badge);
  layers.cullables.push({
    displayObject: badge,
    bounds: { x: badge.position.x - w, y: badge.position.y - h, width: w * 2, height: h * 2 },
  });
}

/**
 * Builds the complete semi-3D pixel-office environment across 6 depth-ordered layers.
 */
export function buildPixelOfficeScene(
  floorplan: ParsedFloorplan,
  props: PropTextureMap,
): OfficeSceneLayers {
  const floorLayer = new Container();
  const decalLayer = new Container();
  const shadowLayer = new Container();
  const ySortedLayer = new Container();
  ySortedLayer.sortableChildren = true;
  const overheadLayer = new Container();
  const worldHudLayer = new Container();

  const layers: OfficeSceneLayers = {
    floorLayer,
    decalLayer,
    shadowLayer,
    ySortedLayer,
    overheadLayer,
    worldHudLayer,
    vaultVeils: new Map(),
    vaultLeds: new Map(),
    vaultLedPositions: new Map(),
    vaultBadges: new Map(),
    vaultLockGlyphs: new Map(),
    stageScreens: [],
    steamPuffs: [],
    spotlightCones: [],
    doorGraphics: new Map(),
    seatGraphics: new Map(),
    cullables: [],
    ownedTextures: [],
  };

  // Layer 0: Base corridor floor tiling across full 80x56 campus
  const corridorTex = buildFloorPattern('corridor');
  layers.ownedTextures.push(corridorTex);
  const baseTile = new TilingSprite({
    texture: corridorTex,
    width: floorplan.widthPx,
    height: floorplan.heightPx,
  });
  floorLayer.addChild(baseTile);

  // Per-room floor pattern fills clipped strictly to each zone polygon
  for (const zone of floorplan.privateZones) {
    const tex = buildFloorPattern(zone.zoneId);
    layers.ownedTextures.push(tex);
    const tile = new TilingSprite({
      texture: tex,
      width: zone.bounds.width,
      height: zone.bounds.height,
    });
    tile.position.set(zone.bounds.x, zone.bounds.y);

    const flat: number[] = [];
    for (const pt of zone.polygon) flat.push(pt.x, pt.y);
    if (flat.length >= 6) {
      const mask = new Graphics().poly(flat, true).fill({ color: '#ffffff' });
      floorLayer.addChild(mask);
      tile.mask = mask;
      floorLayer.addChild(tile);

      // Subtle architectural zone outline on DecalLayer
      const border = new Graphics()
        .poly(flat, true)
        .stroke({
          color:
            zone.kind === 'private_invite'
              ? COLORS.avatarRemote.hex
              : zone.kind === 'video_call'
                ? COLORS.avatarLocal.hex
                : COLORS.wallOutline.hex,
          width: zone.kind === 'open' ? 2 : 3,
          alpha: zone.kind === 'open' ? 0.35 : 0.72,
        });
      decalLayer.addChild(border);
    }
  }

  // Layer 1: Woven accent rugs & entrance mats (D2.4)
  addWovenRug(decalLayer, 1140, 816, 280, 148, COLORS.rugCoral.hex, COLORS.rugGold.hex);
  addWovenRug(decalLayer, 140, 1420, 168, 110, COLORS.rugTeal.hex, COLORS.rugGold.hex);
  addWovenRug(decalLayer, 460, 1420, 168, 110, COLORS.rugCoral.hex, COLORS.floorAtriumA.hex);
  addWovenRug(decalLayer, 716, 1420, 168, 110, COLORS.rugGold.hex, COLORS.rugTeal.hex);
  // Pod welcome door mats positioned cleanly outside each compact pod gate (P1.1)
  const mats = new Graphics();
  for (const zone of floorplan.privateZones) {
    if (zone.kind !== 'private_invite' || !zone.doorCollider) continue;
    const d = zone.doorCollider;
    mats.rect(d.x - 2, d.y + d.height + 4, d.width + 4, 18).fill({
      color: COLORS.avatarRemote.hex,
      alpha: 0.42,
    });
    // Subtle pixel outline marking the outer gateTrigger threshold pad
    if (zone.gateTrigger) {
      const t = zone.gateTrigger;
      mats
        .roundRect(t.x, t.y, t.width, t.height, 4)
        .stroke({ color: COLORS.avatarRemote.hex, width: 1.5, alpha: 0.25 });
    }
  }
  decalLayer.addChild(mats);

  // Raised dark stage border & subtle spotlight floor cones in Town Hall Stage
  const stageBorder = new Graphics()
    .roundRect(1820, 850, 640, 360, 12)
    .stroke({ color: COLORS.avatarLocal.hex, width: 3, alpha: 0.48 });
  decalLayer.addChild(stageBorder);
  for (const sx of [1990, 2240, 2400]) {
    const cone = new Graphics()
      .ellipse(sx, 1030, 86, 48)
      .fill({ color: COLORS.lampWarm.hex, alpha: 0.08 });
    decalLayer.addChild(cone);
    layers.spotlightCones.push(cone);
  }

  // Layer 3: Extruded walls & furniture
  for (const wall of floorplan.walls) {
    if (wall.name.startsWith('atrium_reception') || wall.name.startsWith('cubicle_') || wall.name.startsWith('cafeteria_') || wall.name.startsWith('lounge_table_') || wall.name === 'lounge_whiteboard') {
      renderExtrudedFurniture(layers, wall, props);
    } else {
      renderExtrudedWall(layers, wall);
    }
  }

  // Decorative room-by-room pixel props (non-colliding safe coordinates!)
  // Atrium Lobby: plush sofas, potted plants, glowing lobby directory sign
  addPropSprite(layers, props.propSofa, 1056, 998, 1.5, 64, 14);
  addPropSprite(layers, props.propSofa, 1472, 998, 1.5, 64, 14);
  addPropSprite(layers, props.propPlant, 956, 744, 1.4, 34, 10);
  addPropSprite(layers, props.propPlant, 1600, 700, 1.4, 34, 10);
  addPropSprite(layers, props.propPlant, 956, 1110, 1.35, 34, 10);
  addPropSprite(layers, props.propPlant, 1600, 1110, 1.35, 34, 10);
  const dirSign = new Graphics()
    .rect(1210, 48, 140, 44)
    .fill({ color: COLORS.uiPanel.hex })
    .stroke({ color: COLORS.avatarLocal.hex, width: 2 });
  dirSign.rect(1222, 60, 44, 4).fill({ color: COLORS.zoneHighlight.hex });
  dirSign.rect(1222, 70, 96, 3).fill({ color: COLORS.uiTextMuted.hex });
  dirSign.rect(1222, 79, 72, 3).fill({ color: COLORS.uiTextMuted.hex });
  dirSign.zIndex = 96;
  ySortedLayer.addChild(dirSign);

  // Cubicle Wing: swivel chairs beside desks + plants
  for (const [cx, cy] of [
    [208, 824],
    [528, 824],
    [208, 984],
    [528, 984],
  ] as const) {
    addPropSprite(layers, props.propSwivelChair, cx, cy + 4, 1.15, 24, 9);
  }
  addPropSprite(layers, props.propPlant, 98, 720, 1.3, 30, 10);
  addPropSprite(layers, props.propPlant, 710, 1120, 1.3, 30, 10);

  // Cafeteria NE: glowing vending machine, plants, warm hanging pendant lamps
  addPropSprite(layers, props.propVending, 2140, 178, 1.45, 42, 12);
  addPropSprite(layers, props.propPlant, 2472, 178, 1.35, 32, 10);
  addPropSprite(layers, props.propPlant, 1608, 490, 1.25, 30, 10);
  for (const lx of [1760, 2080, 2368]) {
    const pendant = new Graphics();
    pendant.rect(lx - 1, 286, 2, 42).fill({ color: COLORS.wallOutline.hex });
    pendant.rect(lx - 12, 326, 24, 10).fill({ color: COLORS.uiSurface.hex });
    pendant.rect(lx - 10, 336, 20, 4).fill({ color: COLORS.lampWarm.hex });
    pendant.ellipse(lx, 360, 56, 28).fill({ color: COLORS.lampWarm.hex, alpha: 0.14 });
    overheadLayer.addChild(pendant);
  }

  // Collaborative Lounge SW: bookshelves, rolling whiteboard, coral accents, planters
  addPropSprite(layers, props.propBookshelf, 98, 1340, 1.4, 44, 12);
  addPropSprite(layers, props.propBookshelf, 608, 1340, 1.4, 44, 12);
  addPropSprite(layers, props.propWhiteboard, 940, 1460, 1.35, 48, 12);
  addPropSprite(layers, props.propPlant, 940, 1690, 1.35, 32, 10);

  // P1.1: Furnish all 4 compact private pods (3x1 table, laptops, speakerphone, rug, mini-plant, keypad LED)
  for (const zone of floorplan.privateZones) {
    if (zone.kind !== 'private_invite') continue;
    const ix = zone.bounds.x + zone.bounds.width / 2;
    const iy = zone.bounds.y;

    // Subtle interior woven rug framed neatly inside the 4 chairs around the 3x1 table
    addWovenRug(decalLayer, ix - 64, iy + 14, 128, 60, COLORS.floorVideoA.hex, COLORS.avatarRemote.hex);

    // Compact 3x1 conference table (96x32) leaving > 2 tiles spawn clearance at south gate
    const conf = new Graphics();
    conf.roundRect(ix - 48, iy + 26, 96, 32, 6).fill({ color: COLORS.woodDark.hex });
    conf.roundRect(ix - 46, iy + 28, 92, 24, 4).fill({ color: COLORS.woodTop.hex, alpha: 0.28 });
    conf.roundRect(ix - 48, iy + 26, 96, 32, 6).stroke({ color: COLORS.wallOutline.hex, width: 2 });
    // Center speakerphone + dual pixel laptops
    conf.circle(ix, iy + 42, 6).fill({ color: COLORS.metalDark.hex });
    conf.circle(ix, iy + 42, 2).fill({ color: COLORS.avatarRemote.hex });
    conf.rect(ix - 34, iy + 32, 14, 9).fill({ color: COLORS.uiPanel.hex });
    conf.rect(ix - 32, iy + 34, 10, 5).fill({ color: COLORS.monitorGlow.hex, alpha: 0.8 });
    conf.rect(ix + 20, iy + 32, 14, 9).fill({ color: COLORS.uiPanel.hex });
    conf.rect(ix + 22, iy + 34, 10, 5).fill({ color: COLORS.monitorGlow.hex, alpha: 0.8 });
    conf.zIndex = iy + 58;
    ySortedLayer.addChild(conf);

    // Corner mini-plant (NW interior corner, clear of table, chairs, and doorway)
    addPropSprite(layers, props.propPlant, zone.bounds.x + 22, iy + 28, 0.9, 20, 7);

    // Exterior wall keypad sprite right beside each south gate with animated status LED
    const door = zone.doorCollider;
    const kx = door ? door.x + door.width + 10 : ix + 42;
    const ky = door ? door.y + 4 : zone.bounds.y + zone.bounds.height + 4;
    const keypad = new Graphics()
      .rect(kx, ky, 14, 20)
      .fill({ color: COLORS.uiPanel.hex })
      .stroke({ color: COLORS.wallOutline.hex, width: 1 });
    // Tiny keypad button grid dots
    for (let by = 0; by < 2; by += 1) {
      for (let bx = 0; bx < 3; bx += 1) {
        keypad.rect(kx + 2 + bx * 4, ky + 12 + by * 3, 2, 2).fill({ color: COLORS.metalLight.hex, alpha: 0.7 });
      }
    }
    keypad.zIndex = ky + 28;
    ySortedLayer.addChild(keypad);

    const ledPos = { x: kx + 4, y: ky + 4 };
    layers.vaultLedPositions.set(zone.zoneId, ledPos);
    const led = new Graphics().rect(ledPos.x, ledPos.y, 6, 6).fill({ color: COLORS.ledGreen.hex });
    worldHudLayer.addChild(led);
    layers.vaultLeds.set(zone.zoneId, led);

    // Crisp lock glyph rendered above dark fog when locked (P1.3 WorldHudLayer)
    const lockGlyph = new Graphics();
    const cx = Math.round(ix);
    const cy = Math.round(zone.bounds.y + zone.bounds.height / 2 - 14);
    lockGlyph
      .roundRect(cx - 8, cy - 1, 16, 12, 2)
      .fill({ color: COLORS.uiPanel.hex })
      .stroke({ color: COLORS.uiDangerSoft.hex, width: 2 })
      .moveTo(cx - 5, cy - 1)
      .arc(cx, cy - 1, 5, Math.PI, 0)
      .stroke({ color: COLORS.uiDangerSoft.hex, width: 2 })
      .rect(cx - 1, cy + 3, 2, 4)
      .fill({ color: COLORS.uiDangerSoft.hex });
    lockGlyph.visible = false;
    worldHudLayer.addChild(lockGlyph);
    layers.vaultLockGlyphs.set(zone.zoneId, lockGlyph);

    const badge = new Text({
      text: '',
      style: {
        fill: COLORS.uiText.hex,
        fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
        fontSize: 10,
        fontWeight: '700',
        stroke: { color: COLORS.wallOutline.hex, width: 4 },
      },
    });
    badge.anchor.set(0.5, 0.5);
    badge.position.set(cx, Math.round(zone.bounds.y + zone.bounds.height / 2 + 10));
    badge.visible = false;
    worldHudLayer.addChild(badge);
    layers.vaultBadges.set(zone.zoneId, badge);
  }

  // Video Conference Rooms: wall displays & studio camera tripods
  for (const [sx, sy, sw] of [
    [2060, 816, 220],
    [1980, 1326, 170],
  ] as const) {
    const screen = new Graphics()
      .rect(sx, sy, sw, 46)
      .fill({ color: COLORS.uiPanel.hex })
      .stroke({ color: COLORS.wallOutline.hex, width: 3 })
      .rect(sx + 6, sy + 6, sw - 12, 34)
      .fill({ color: COLORS.avatarLocal.hex, alpha: 0.35 });
    screen.zIndex = sy + 46;
    ySortedLayer.addChild(screen);
    layers.stageScreens.push(screen);
  }
  addPropSprite(layers, props.propTripod, 1870, 990, 1.3, 28, 10);
  addPropSprite(layers, props.propTripod, 2410, 990, 1.3, 28, 10);
  addPropSprite(layers, props.propTripod, 1840, 1520, 1.25, 26, 10);

  // Doorway lintels (overhead) + animated sliding security shutter doors (Y-sorted)
  for (const door of floorplan.doors) {
    const lintel = new Graphics()
      .rect(door.x - 4, door.y - WALL_FACE_HEIGHT_PX, door.width + 8, 14)
      .fill({ color: COLORS.wallCap.hex })
      .stroke({ color: COLORS.wallOutline.hex, width: 2 });
    overheadLayer.addChild(lintel);

    // Chunky-slate sliding security shutter anchored at top edge (`pivot/position.y = door.y`)
    // so animating `scale.y` from `0 -> 1` slides the steel door cleanly shut!
    const doorBar = new Graphics()
      .rect(0, 0, door.width, door.height)
      .fill({ color: COLORS.uiPanel.hex })
      .stroke({ color: COLORS.uiDangerSoft.hex, width: 2, alpha: 0.95 });
    for (let sy = 5; sy < door.height - 6; sy += 6) {
      doorBar.rect(2, sy, door.width - 4, 3).fill({ color: COLORS.wallCap.hex, alpha: 0.92 });
      doorBar.rect(2, sy + 3, door.width - 4, 1).fill({ color: COLORS.wallOutline.hex, alpha: 0.85 });
    }
    // Glowing red bottom seal bar + center pixel padlock latch
    doorBar.rect(2, door.height - 4, door.width - 4, 3).fill({ color: COLORS.ledRed.hex });
    doorBar
      .rect(Math.round(door.width / 2 - 5), Math.round(door.height / 2 - 5), 10, 10)
      .fill({ color: COLORS.uiDanger.hex })
      .stroke({ color: COLORS.uiDangerSoft.hex, width: 1 });
    doorBar.rect(Math.round(door.width / 2 - 1), Math.round(door.height / 2 - 2), 2, 4).fill({
      color: COLORS.uiText.hex,
    });
    doorBar.position.set(door.x, door.y);
    doorBar.scale.set(1, 0);
    doorBar.visible = false;
    doorBar.zIndex = door.y + door.height;
    ySortedLayer.addChild(doorBar);
    layers.doorGraphics.set(door.name, doorBar);
  }

  // Sittable seat indicators on DecalLayer (subtle rounded dot outline so sofa/chairs read cleanly)
  for (const seat of floorplan.interactables) {
    const w = seat.kind === 'chair' ? 22 : 42;
    const h = seat.kind === 'chair' ? 20 : 14;
    const cushion = new Graphics()
      .roundRect(seat.x - w / 2, seat.y - h / 2, w, h, 5)
      .fill({ color: COLORS.zoneHighlight.hex, alpha: 0.14 })
      .stroke({ color: COLORS.zoneHighlight.hex, width: 1.5, alpha: 0.6 });
    cushion.eventMode = 'static';
    cushion.cursor = 'pointer';
    decalLayer.addChild(cushion);
    layers.seatGraphics.set(seat.id, cushion);
    layers.cullables.push({
      displayObject: cushion,
      bounds: { x: seat.x - w / 2, y: seat.y - h / 2, width: w, height: h },
    });
  }

  // Crisp pixel room signage plaques on WorldHudLayer
  for (const zone of floorplan.privateZones) {
    addRoomSignage(layers, zone);
  }

  return layers;
}

/**
 * Updates animated steam puffs, vault LED/veil states, and glowing stage displays.
 */
export function updateOfficeAmbientAnimations(
  layers: OfficeSceneLayers,
  elapsedSec: number,
  reducedMotion: boolean,
  isVideoActive: boolean,
): void {
  // Subtle café espresso steam puff rise animation
  layers.steamPuffs.forEach((puff, idx) => {
    if (reducedMotion) {
      puff.alpha = 0.35;
      return;
    }
    const phase = (elapsedSec * 0.9 + idx * 0.33) % 1;
    puff.alpha = Math.sin(phase * Math.PI) * 0.65;
    puff.position.y = 112 - phase * 26;
  });

  // Gentle pulse on stage spotlight cones when a video call is active
  layers.spotlightCones.forEach((cone, idx) => {
    cone.alpha = isVideoActive
      ? reducedMotion
        ? 0.24
        : 0.18 + Math.sin(elapsedSec * 2.2 + idx) * 0.08
      : 0.08;
  });

  // Subtle pulse on keypad LEDs when reduced motion is disabled
  let ledIdx = 0;
  for (const led of layers.vaultLeds.values()) {
    led.alpha = reducedMotion ? 1 : 0.78 + Math.sin(elapsedSec * 3.2 + ledIdx * 0.9) * 0.22;
    ledIdx += 1;
  }

  layers.stageScreens.forEach((screen) => {
    screen.alpha = isVideoActive ? 1 : 0.72;
  });
}

/**
 * Synchronizes exterior keypad LED color (`green` = open/empty, `amber` = occupied
 * & unlocked or knock pending, `red` = occupied & passcode locked), crisp lock
 * glyph, and `"LOCKED • N INSIDE"` plaque on `WorldHudLayer` (P1.1 / P1.3).
 */
export function updateVaultVisuals(
  layers: OfficeSceneLayers,
  states: ReadonlyMap<string, VaultVisualState>,
): void {
  for (const [zoneId, state] of states) {
    const led = layers.vaultLeds.get(zoneId);
    const ledPos = layers.vaultLedPositions.get(zoneId);
    const badge = layers.vaultBadges.get(zoneId);
    const lockGlyph = layers.vaultLockGlyphs.get(zoneId);

    const ledColor = state.hasPendingKnocks
      ? COLORS.ledAmber.hex
      : state.isLocked && (state.accessMode === 'code_locked' || state.occupantCount >= 1)
        ? COLORS.ledRed.hex
        : state.occupantCount >= 1 && !state.isLocked
          ? COLORS.ledAmber.hex
          : COLORS.ledGreen.hex;

    if (led && ledPos) {
      led.clear();
      led.rect(ledPos.x, ledPos.y, 6, 6).fill({ color: ledColor });
    }
    const showLockedHud = state.isLocked && !state.isAuthorized;
    if (lockGlyph) {
      lockGlyph.visible = showLockedHud;
    }
    if (badge) {
      badge.visible = showLockedHud;
      badge.text = `LOCKED • ${state.occupantCount} INSIDE`;
    }
  }
}
