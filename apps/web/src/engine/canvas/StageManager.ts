/**
 * @fileoverview Manages the PixiJS v8 `Application` lifecycle, scrolling camera
 * container across the 80x56 (`2560x1792`) multi-room floorplan, dynamic locked
 * `doorCollider` visuals, sittable `interactables` (`E` or click), padded
 * 2-tile viewport culling, manifest-driven `AvatarSprite`s, and collisions.
 * @module @collab/web/engine/canvas/StageManager
 * @see Step 1.2–3.3 — PixiJS v8 stage, physics, occlusion, sprites, culling
 * @see F1.1 — Expanded 80x56 multi-room map topology & sittable interactables
 * @see F1.2 — Dynamic locked private-room door colliders & anti-spoof snap
 */

import type { InteractableSeat } from '@collab/shared';
import { Application, Container, Graphics, Text, type Ticker } from 'pixi.js';
import { ASSETS_MANIFEST } from '../../config/assets.manifest';
import { PHYSICS_CONFIG } from '../../config/physics.config';
import { resolveThemeColor } from '../../config/themeBridge';
import type { ColorTokenKey } from '../../config/colors.config';
import { registerEjectionHandler } from '../../network/SocketClient';
import {
  registerCullingStatsProvider,
  type CullingStats,
} from '../../network/StatsCollector';
import type { RemotePeerState } from '../../store/useRoomStore';
import { telemetryCollector } from '../../ui/TelemetryHud';
import { spatialAudioEngine } from '../audio/SpatialAudioEngine';
import { CollisionSystem } from '../physics/CollisionSystem';
import {
  loadTiledMap,
  type ParsedFloorplan,
  type WorldRect,
} from '../physics/TiledMapParser';
import { ZoneManager } from '../physics/ZoneManager';
import {
  AvatarSprite,
  loadAvatarTextures,
  type AvatarTextureSet,
} from './AvatarSprite';
import { InputController } from './InputController';

/** Extra viewport padding before culling tiles/sprites (unit: tiles). */
export const CULL_PADDING_TILES = 2;

const DEFAULT_TILE_SIZE_PX = 32;
const GRID_SPACING_PX = 64;
const MAX_DELTA_SECONDS = 0.1;
const GRID_ALPHA = 0.25;
const GRID_LINE_WIDTH_PX = 1;
const ZONE_FILL_ALPHA = 0.13;
const ZONE_STROKE_ALPHA = 0.78;
const ZONE_STROKE_WIDTH_PX = 2;
const SEAT_INTERACT_DISTANCE_PX = 56;

export interface ViewportBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Tests whether a world-space rectangle overlaps the active camera viewport
 * expanded by `paddingPx` on every edge.
 *
 * WHY: Adding a 2-tile padding margin prevents visible pop-in when fast-moving
 * avatars or map tiles cross the screen edge between frames or during resizes.
 */
export function isRectVisibleInViewport(
  rect: Pick<WorldRect, 'x' | 'y' | 'width' | 'height'>,
  viewport: ViewportBounds,
  paddingPx: number,
): boolean {
  const viewMinX = viewport.x - paddingPx;
  const viewMaxX = viewport.x + viewport.width + paddingPx;
  const viewMinY = viewport.y - paddingPx;
  const viewMaxY = viewport.y + viewport.height + paddingPx;

  return (
    rect.x + rect.width >= viewMinX &&
    rect.x <= viewMaxX &&
    rect.y + rect.height >= viewMinY &&
    rect.y <= viewMaxY
  );
}

interface CullableDisplayItem {
  readonly displayObject: Graphics | Text;
  readonly bounds: Pick<WorldRect, 'x' | 'y' | 'width' | 'height'>;
}

export type PositionListener = (x: number, y: number) => void;
export type ZoneChangeListener = (zoneName: string | null, zoneLabel: string | null) => void;
export type SeatChangeListener = (seatId: string | null) => void;

function asColorKey(raw: string): ColorTokenKey {
  if (
    raw === 'canvasBg' ||
    raw === 'avatarLocal' ||
    raw === 'avatarRemote' ||
    raw === 'wallFill' ||
    raw === 'zoneHighlight'
  ) {
    return raw;
  }
  return 'zoneHighlight';
}

export class StageManager {
  private readonly input = new InputController();
  private app: Application | null = null;
  private worldContainer: Container | null = null;
  private gridGraphics: Graphics | null = null;
  private mapLayer: Container | null = null;
  private doorGraphics = new Map<string, Graphics>();
  private seatGraphics = new Map<string, Graphics>();
  private interactPrompt: Text | null = null;
  private cullableTiles: CullableDisplayItem[] = [];
  private tileSizePx = DEFAULT_TILE_SIZE_PX;
  private culledSprites = 0;
  private culledTiles = 0;
  private debugRadiusGraphics: Graphics | null = null;
  private showAudioRadius = false;
  private remoteLayer: Container | null = null;
  private readonly remoteAvatars = new Map<string, AvatarSprite>();
  private localAvatar: AvatarSprite | null = null;
  private remoteTextures: AvatarTextureSet | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private collisionSystem: CollisionSystem | null = null;
  private zoneManager: ZoneManager | null = null;
  private floorplan: ParsedFloorplan | null = null;
  private lockedDoorNames = new Set<string>();
  private seatedSeatId: string | null = null;
  private worldWidthPx = 0;
  private worldHeightPx = 0;
  private destroyed = false;
  private onPositionChange: PositionListener | null = null;
  private onZoneChange: ZoneChangeListener | null = null;
  private onSeatChange: SeatChangeListener | null = null;
  private lastReportedZone: string | null = null;

  private avatarX = 0;
  private avatarY = 0;

  private readonly handleInteractKey = (event: KeyboardEvent): void => {
    if (event.code !== 'KeyE' || this.destroyed) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (this.seatedSeatId) {
      this.standUp();
      return;
    }
    const nearest = this.findNearestSeat();
    if (nearest) {
      this.sitAt(nearest);
    }
  };

  private readonly handleTick = (ticker: Ticker): void => {
    if (this.destroyed || !this.localAvatar || !this.app) {
      return;
    }

    const rawDtSeconds = ticker.deltaMS / 1000;
    const dt = Math.min(Math.max(rawDtSeconds, 0), MAX_DELTA_SECONDS);

    const dir = this.input.getMovementVector();
    if (dir.x !== 0 || dir.y !== 0) {
      // Pressing any movement key while seated automatically stands the avatar up.
      if (this.seatedSeatId) {
        this.standUp();
      }

      const speed = PHYSICS_CONFIG.movementSpeed;
      const radius = PHYSICS_CONFIG.avatarRadius;
      const deltaX = dir.x * speed * dt;
      const deltaY = dir.y * speed * dt;

      const resolved = this.collisionSystem
        ? this.collisionSystem.resolveMove(this.avatarX, this.avatarY, deltaX, deltaY, radius)
        : {
            x: Math.min(Math.max(this.avatarX + deltaX, radius), Math.max(radius, this.worldWidthPx - radius)),
            y: Math.min(Math.max(this.avatarY + deltaY, radius), Math.max(radius, this.worldHeightPx - radius)),
          };

      if (resolved.x !== this.avatarX || resolved.y !== this.avatarY) {
        this.avatarX = resolved.x;
        this.avatarY = resolved.y;
        this.localAvatar.setTargetPosition(this.avatarX, this.avatarY);
        this.debugRadiusGraphics?.position.set(this.avatarX, this.avatarY);
        this.onPositionChange?.(this.avatarX, this.avatarY);
      }
    }

    // Update nearby interactable seat prompt.
    if (this.interactPrompt) {
      if (this.seatedSeatId) {
        this.interactPrompt.visible = true;
        this.interactPrompt.text = 'Seated · WASD or E to stand';
        this.interactPrompt.position.set(this.avatarX, this.avatarY - 38);
      } else {
        const nearest = this.findNearestSeat();
        if (nearest) {
          this.interactPrompt.visible = true;
          this.interactPrompt.text = `Press E · Sit (${nearest.label})`;
          this.interactPrompt.position.set(nearest.x, nearest.y - 34);
        } else {
          this.interactPrompt.visible = false;
        }
      }
    }

    this.updateCamera();

    const localVad = spatialAudioEngine.sampleLocalVad();
    this.localAvatar.update(dt, localVad.level, localVad.isSpeaking);

    for (const [peerId, avatar] of this.remoteAvatars) {
      const peerVad = spatialAudioEngine.samplePeerVad(peerId);
      avatar.update(dt, peerVad.level, peerVad.isSpeaking);
    }

    this.updateViewportCulling();
    telemetryCollector.recordFrame();

    const activeZone = spatialAudioEngine.refreshZoneIsolation();
    if (activeZone !== this.lastReportedZone) {
      this.lastReportedZone = activeZone;
      this.onZoneChange?.(activeZone, this.zoneManager?.getZoneLabel(activeZone) ?? null);
    }
  };

  async init(
    container: HTMLElement,
    shouldAbort: () => boolean,
    onPositionChange?: PositionListener,
    onZoneChange?: ZoneChangeListener,
    onFloorplanLoaded?: (floorplan: ParsedFloorplan | null) => void,
    onSeatChange?: SeatChangeListener,
    initialSpawnOverride?: { readonly x: number; readonly y: number } | null,
  ): Promise<void> {
    this.onPositionChange = onPositionChange ?? null;
    this.onZoneChange = onZoneChange ?? null;
    this.onSeatChange = onSeatChange ?? null;

    const bgHex = resolveThemeColor('canvasBg');
    const app = new Application();
    await app.init({
      background: bgHex,
      resizeTo: container,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });

    if (this.destroyed || shouldAbort()) {
      app.destroy(true, { children: true });
      return;
    }

    const [floorplan, localTextures, remoteTextures] = await Promise.all([
      loadTiledMap(ASSETS_MANIFEST.tilemaps.officeFloor.path).catch(() => null),
      loadAvatarTextures(true),
      loadAvatarTextures(false),
    ]);

    if (this.destroyed || shouldAbort()) {
      app.destroy(true, { children: true });
      return;
    }

    this.app = app;
    this.floorplan = floorplan;
    this.remoteTextures = remoteTextures;
    container.appendChild(app.canvas);

    this.worldWidthPx = floorplan ? floorplan.widthPx : app.screen.width;
    this.worldHeightPx = floorplan ? floorplan.heightPx : app.screen.height;
    this.tileSizePx = floorplan ? floorplan.tileWidthPx : DEFAULT_TILE_SIZE_PX;

    this.worldContainer = new Container();
    app.stage.addChild(this.worldContainer);

    this.gridGraphics = new Graphics();
    this.drawGrid(this.worldWidthPx, this.worldHeightPx);
    this.worldContainer.addChild(this.gridGraphics);

    this.mapLayer = new Container();
    this.worldContainer.addChild(this.mapLayer);

    if (floorplan) {
      this.collisionSystem = new CollisionSystem(
        floorplan.walls,
        floorplan.widthPx,
        floorplan.heightPx,
      );
      this.zoneManager = new ZoneManager(floorplan.privateZones);
      this.renderFloorplan(floorplan);

      // F1.4: Validate deep-link ?x=&y= spawn coordinates against walkable tiles;
      // fall back to atrium default spawn if inside a wall or locked room.
      const preferred =
        initialSpawnOverride &&
        this.collisionSystem.isWalkable(initialSpawnOverride, PHYSICS_CONFIG.avatarRadius) &&
        this.zoneManager.getZoneKind(
          this.zoneManager.findRawZone(initialSpawnOverride)?.zoneId ?? null,
        ) !== 'private_invite'
          ? initialSpawnOverride
          : floorplan.defaultSpawn;

      const safeSpawn = this.collisionSystem.findSafeSpawn(preferred, PHYSICS_CONFIG.avatarRadius);
      this.avatarX = safeSpawn.x;
      this.avatarY = safeSpawn.y;

      spatialAudioEngine.setListenerPosition(this.avatarX, this.avatarY);
      spatialAudioEngine.attachZoneManager(this.zoneManager);
      spatialAudioEngine.setOcclusionWalls(floorplan.walls);
    } else {
      this.avatarX = app.screen.width / 2;
      this.avatarY = app.screen.height / 2;
    }

    this.remoteLayer = new Container();
    this.worldContainer.addChild(this.remoteLayer);

    this.debugRadiusGraphics = new Graphics();
    this.debugRadiusGraphics
      .circle(0, 0, PHYSICS_CONFIG.maxDistance)
      .stroke({ color: resolveThemeColor('avatarLocal'), width: 1.5, alpha: 0.45 })
      .circle(0, 0, PHYSICS_CONFIG.maxDistance)
      .fill({ color: resolveThemeColor('avatarLocal'), alpha: 0.05 })
      .circle(0, 0, PHYSICS_CONFIG.refDistance)
      .stroke({ color: resolveThemeColor('zoneHighlight'), width: 1.5, alpha: 0.7 });
    this.debugRadiusGraphics.position.set(this.avatarX, this.avatarY);
    this.debugRadiusGraphics.visible = this.showAudioRadius;
    this.worldContainer.addChild(this.debugRadiusGraphics);

    this.localAvatar = new AvatarSprite({
      isLocal: true,
      textures: localTextures,
      initialX: this.avatarX,
      initialY: this.avatarY,
    });
    this.worldContainer.addChild(this.localAvatar.view);

    this.interactPrompt = new Text({
      text: '',
      style: {
        fill: '#f8fafc',
        fontSize: 12,
        fontWeight: '600',
        stroke: { color: resolveThemeColor('canvasBg'), width: 4 },
      },
    });
    this.interactPrompt.anchor.set(0.5, 1);
    this.interactPrompt.visible = false;
    this.worldContainer.addChild(this.interactPrompt);

    registerEjectionHandler((x, y) => {
      this.forcePosition(x, y);
    });

    onFloorplanLoaded?.(floorplan);
    this.onPositionChange?.(this.avatarX, this.avatarY);
    const initialZone = spatialAudioEngine.getListenerZone();
    this.lastReportedZone = initialZone;
    this.onZoneChange?.(initialZone, this.zoneManager?.getZoneLabel(initialZone) ?? null);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed || !this.app) return;
      this.updateCamera();
      this.updateViewportCulling();
    });
    this.resizeObserver.observe(container);

    window.addEventListener('keydown', this.handleInteractKey);
    this.input.attach();
    registerCullingStatsProvider(() => this.getCullingStats());
    this.updateCamera();
    this.updateViewportCulling();
    app.ticker.add(this.handleTick);
  }

  private updateCamera(): void {
    if (!this.app || !this.worldContainer) return;
    const vw = this.app.screen.width;
    const vh = this.app.screen.height;

    const offsetX =
      this.worldWidthPx <= vw
        ? (vw - this.worldWidthPx) / 2
        : Math.min(0, Math.max(vw - this.worldWidthPx, vw / 2 - this.avatarX));
    const offsetY =
      this.worldHeightPx <= vh
        ? (vh - this.worldHeightPx) / 2
        : Math.min(0, Math.max(vh - this.worldHeightPx, vh / 2 - this.avatarY));

    this.worldContainer.position.set(Math.round(offsetX), Math.round(offsetY));
  }

  private getCurrentViewport(): ViewportBounds {
    if (!this.app || !this.worldContainer) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    return {
      x: -this.worldContainer.position.x,
      y: -this.worldContainer.position.y,
      width: this.app.screen.width,
      height: this.app.screen.height,
    };
  }

  private findNearestSeat(): InteractableSeat | null {
    if (!this.floorplan) return null;
    let best: InteractableSeat | null = null;
    let bestDist = SEAT_INTERACT_DISTANCE_PX;
    for (const seat of this.floorplan.interactables) {
      const dist = Math.hypot(seat.x - this.avatarX, seat.y - this.avatarY);
      if (dist <= bestDist) {
        best = seat;
        bestDist = dist;
      }
    }
    return best;
  }

  private sitAt(seat: InteractableSeat): void {
    this.seatedSeatId = seat.id;
    this.avatarX = seat.x;
    this.avatarY = seat.y;
    this.localAvatar?.setTargetPosition(this.avatarX, this.avatarY);
    this.debugRadiusGraphics?.position.set(this.avatarX, this.avatarY);
    this.onPositionChange?.(this.avatarX, this.avatarY);
    this.onSeatChange?.(seat.id);
  }

  private standUp(): void {
    if (!this.seatedSeatId) return;
    this.seatedSeatId = null;
    this.onSeatChange?.(null);
  }

  /**
   * Moves the local avatar immediately (used by MiniMap waypoints and server
   * private-room doorway clamping).
   */
  forcePosition(x: number, y: number): void {
    if (this.destroyed) return;
    this.standUp();
    const safe = this.collisionSystem
      ? this.collisionSystem.findSafeSpawn({ x, y }, PHYSICS_CONFIG.avatarRadius)
      : { x, y };
    this.avatarX = safe.x;
    this.avatarY = safe.y;
    this.localAvatar?.setTargetPosition(this.avatarX, this.avatarY);
    this.debugRadiusGraphics?.position.set(this.avatarX, this.avatarY);
    this.updateCamera();
    this.onPositionChange?.(this.avatarX, this.avatarY);
  }

  /**
   * Updates locked private-room `doorCollider`s enforced on the local avatar.
   */
  setLockedDoorNames(lockedNames: ReadonlySet<string>): void {
    this.lockedDoorNames = new Set(lockedNames);
    if (!this.floorplan || !this.collisionSystem) return;

    const activeLockedRects = this.floorplan.doors.filter((d) =>
      this.lockedDoorNames.has(d.name),
    );
    this.collisionSystem.setLockedDoors(activeLockedRects);

    for (const [doorName, graphic] of this.doorGraphics) {
      graphic.visible = this.lockedDoorNames.has(doorName);
    }
  }

  getCullingStats(): CullingStats {
    return {
      culledSprites: this.culledSprites,
      totalSprites: this.remoteAvatars.size,
      culledTiles: this.culledTiles,
      totalTiles: this.cullableTiles.length,
    };
  }

  private updateViewportCulling(): void {
    if (!this.app) return;
    const viewport = this.getCurrentViewport();
    const paddingPx = CULL_PADDING_TILES * this.tileSizePx;

    let culledTiles = 0;
    for (const item of this.cullableTiles) {
      const visible = isRectVisibleInViewport(item.bounds, viewport, paddingPx);
      item.displayObject.renderable = visible;
      if (!visible) culledTiles += 1;
    }
    this.culledTiles = culledTiles;

    const avatarSize = PHYSICS_CONFIG.avatarRadius * 2;
    let culledSprites = 0;
    for (const avatar of this.remoteAvatars.values()) {
      const visible = isRectVisibleInViewport(
        {
          x: avatar.x - PHYSICS_CONFIG.avatarRadius,
          y: avatar.y - PHYSICS_CONFIG.avatarRadius,
          width: avatarSize,
          height: avatarSize,
        },
        viewport,
        paddingPx,
      );
      // WHY: Audio-vs-visual decoupling keeps HRTF audio active for culled peers in range.
      avatar.view.renderable = visible;
      if (!visible) culledSprites += 1;
    }
    this.culledSprites = culledSprites;
  }

  private renderFloorplan(floorplan: ParsedFloorplan): void {
    const layer = this.mapLayer;
    if (!layer) return;

    const wallColor = resolveThemeColor('wallFill');
    this.cullableTiles = [];
    this.doorGraphics.clear();
    this.seatGraphics.clear();

    for (const floor of floorplan.floors) {
      const floorGraphic = new Graphics()
        .rect(floor.x, floor.y, floor.width, floor.height)
        .stroke({ color: wallColor, width: GRID_LINE_WIDTH_PX, alpha: 0.45 });
      layer.addChild(floorGraphic);
      this.cullableTiles.push({ displayObject: floorGraphic, bounds: floor });
    }

    const labelNodes: CullableDisplayItem[] = [];
    for (const zone of floorplan.privateZones) {
      const color = resolveThemeColor(asColorKey(zone.themeKey));
      const flatPoints: number[] = [];
      for (const pt of zone.polygon) {
        flatPoints.push(pt.x, pt.y);
      }
      if (flatPoints.length >= 6) {
        const zoneGraphic = new Graphics()
          .poly(flatPoints, true)
          .fill({ color, alpha: zone.kind === 'open' ? 0.08 : ZONE_FILL_ALPHA })
          .stroke({
            color,
            width: zone.kind === 'private_invite' ? 3 : ZONE_STROKE_WIDTH_PX,
            alpha: ZONE_STROKE_ALPHA,
          });
        layer.addChild(zoneGraphic);
        this.cullableTiles.push({ displayObject: zoneGraphic, bounds: zone.bounds });
      }

      const tagSuffix =
        zone.kind === 'private_invite'
          ? ' [Private]'
          : zone.kind === 'video_call'
            ? ' [Video]'
            : '';
      const label = new Text({
        text: `${zone.label}${tagSuffix}`,
        style: {
          fill: color,
          fontSize: 13,
          fontWeight: '600',
        },
      });
      label.position.set(zone.bounds.x + 14, zone.bounds.y + 12);
      labelNodes.push({ displayObject: label, bounds: zone.bounds });
    }

    for (const item of labelNodes) {
      layer.addChild(item.displayObject);
      this.cullableTiles.push(item);
    }

    for (const wall of floorplan.walls) {
      const wallGraphic = new Graphics()
        .rect(wall.x, wall.y, wall.width, wall.height)
        .fill({ color: wallColor });
      layer.addChild(wallGraphic);
      this.cullableTiles.push({ displayObject: wallGraphic, bounds: wall });
    }

    // Dynamic locked-door bars rendered across vault doorways.
    for (const door of floorplan.doors) {
      const doorGraphic = new Graphics()
        .rect(door.x, door.y, door.width, door.height)
        .fill({ color: '#ef4444', alpha: 0.45 })
        .stroke({ color: '#fca5a5', width: 2, alpha: 0.9 });
      doorGraphic.visible = this.lockedDoorNames.has(door.name);
      layer.addChild(doorGraphic);
      this.doorGraphics.set(door.name, doorGraphic);
    }

    // Clickable sittable seats/sofas/benches.
    for (const seat of floorplan.interactables) {
      const w = seat.kind === 'chair' ? 24 : 44;
      const h = seat.kind === 'chair' ? 24 : 20;
      const seatGraphic = new Graphics()
        .roundRect(seat.x - w / 2, seat.y - h / 2, w, h, 6)
        .fill({ color: resolveThemeColor('zoneHighlight'), alpha: 0.25 })
        .stroke({ color: resolveThemeColor('zoneHighlight'), width: 1.5, alpha: 0.8 });
      seatGraphic.eventMode = 'static';
      seatGraphic.cursor = 'pointer';
      seatGraphic.on('pointertap', () => {
        if (Math.hypot(seat.x - this.avatarX, seat.y - this.avatarY) <= SEAT_INTERACT_DISTANCE_PX * 2) {
          this.sitAt(seat);
        }
      });
      layer.addChild(seatGraphic);
      this.seatGraphics.set(seat.id, seatGraphic);
      this.cullableTiles.push({
        displayObject: seatGraphic,
        bounds: { x: seat.x - w / 2, y: seat.y - h / 2, width: w, height: h },
      });
    }
  }

  private drawGrid(width: number, height: number): void {
    const grid = this.gridGraphics;
    if (!grid) return;
    grid.clear();
    for (let x = 0; x <= width; x += GRID_SPACING_PX) {
      grid.moveTo(x, 0).lineTo(x, height);
    }
    for (let y = 0; y <= height; y += GRID_SPACING_PX) {
      grid.moveTo(0, y).lineTo(width, y);
    }
    grid.stroke({ color: resolveThemeColor('wallFill'), width: GRID_LINE_WIDTH_PX, alpha: GRID_ALPHA });
  }

  syncRemotePeers(peers: Record<string, RemotePeerState>): void {
    const layer = this.remoteLayer;
    if (this.destroyed || !layer) return;

    for (const [peerId, avatar] of this.remoteAvatars) {
      if (!(peerId in peers)) {
        layer.removeChild(avatar.view);
        avatar.destroy();
        this.remoteAvatars.delete(peerId);
      }
    }

    for (const peer of Object.values(peers)) {
      let avatar = this.remoteAvatars.get(peer.userId);
      if (!avatar) {
        avatar = new AvatarSprite({
          isLocal: false,
          textures: this.remoteTextures,
          initialX: peer.x,
          initialY: peer.y,
        });
        layer.addChild(avatar.view);
        this.remoteAvatars.set(peer.userId, avatar);
      } else {
        avatar.setTargetPosition(peer.x, peer.y);
      }
    }
  }

  setShowAudioRadius(visible: boolean): void {
    this.showAudioRadius = visible;
    if (this.debugRadiusGraphics) {
      this.debugRadiusGraphics.visible = visible;
    }
  }

  setLocalAvatarTint(hex: string): void {
    this.localAvatar?.setTint(hex);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('keydown', this.handleInteractKey);
    registerEjectionHandler(null);
    this.input.detach();
    spatialAudioEngine.attachZoneManager(null);
    spatialAudioEngine.setOcclusionWalls(null);
    this.collisionSystem = null;
    this.zoneManager = null;
    this.floorplan = null;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.remoteLayer) {
      this.remoteLayer.removeChildren();
    }
    for (const avatar of this.remoteAvatars.values()) {
      avatar.destroy();
    }
    this.remoteAvatars.clear();
    this.doorGraphics.clear();
    this.seatGraphics.clear();
    this.cullableTiles = [];
    this.culledSprites = 0;
    this.culledTiles = 0;
    registerCullingStatsProvider(() => ({
      culledSprites: 0,
      totalSprites: 0,
      culledTiles: 0,
      totalTiles: 0,
    }));
    this.remoteLayer = null;
    this.mapLayer = null;
    this.interactPrompt?.destroy();
    this.interactPrompt = null;
    this.debugRadiusGraphics?.destroy();
    this.debugRadiusGraphics = null;
    this.remoteTextures = null;

    if (this.localAvatar) {
      this.worldContainer?.removeChild(this.localAvatar.view);
      this.localAvatar.destroy();
      this.localAvatar = null;
    }

    if (this.app) {
      this.app.ticker.remove(this.handleTick);
      this.app.destroy(true, { children: true });
      this.app = null;
    }

    this.worldContainer = null;
    this.gridGraphics = null;
    this.onPositionChange = null;
    this.onZoneChange = null;
    this.onSeatChange = null;
  }
}
