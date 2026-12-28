/**
 * @fileoverview Manages the PixiJS v8 `Application` lifecycle, Tiled floorplan
 * rendering (grid, floors, walls, private zones), manifest-driven `AvatarSprite`
 * instances with exponential damping and VAD rings, and split-axis collisions.
 * @module @collab/web/engine/canvas/StageManager
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 * @see Step 2.3 — 2D raycast wall occlusion with BiquadFilterNode
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.1 — Glassmorphic HUD, CSS variable theme bridge, and pre-join lobby
 * @see Step 3.3 — Padded viewport culling and throttled FPS/RTT telemetry HUD
 */

import { Application, Container, Graphics, Text, type Ticker } from 'pixi.js';
import { ASSETS_MANIFEST } from '../../config/assets.manifest';
import { COLORS } from '../../config/colors.config';
import { PHYSICS_CONFIG } from '../../config/physics.config';
import {
  registerCullingStatsProvider,
  type CullingStats,
} from '../../network/StatsCollector';
import type { RemotePeerState } from '../../store/useRoomStore';
import { telemetryCollector } from '../../ui/TelemetryHud';
import { spatialAudioEngine } from '../audio/SpatialAudioEngine';
import { CollisionSystem } from '../physics/CollisionSystem';
import { loadTiledMap, type ParsedFloorplan, type WorldRect } from '../physics/TiledMapParser';
import { ZoneManager } from '../physics/ZoneManager';
import {
  AvatarSprite,
  loadAvatarTextures,
  type AvatarTextureSet,
} from './AvatarSprite';
import { InputController } from './InputController';
import { resolveThemeColor } from '../../config/themeBridge';

/** Extra viewport padding before culling tiles/sprites (unit: tiles). */
export const CULL_PADDING_TILES = 2;

/** Default tile width used for culling margin when no map is loaded (unit: pixels). */
const DEFAULT_TILE_SIZE_PX = 32;

/** Bounding rectangle describing the visible camera viewport (unit: pixels). */
export interface ViewportBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Tests whether a world-space rectangle overlaps the active viewport expanded
 * by `paddingPx` on every edge.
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

/** Spacing between rendered world grid lines (unit: pixels). */
const GRID_SPACING_PX = 64;

/** Maximum allowed simulation delta per frame (unit: seconds). */
const MAX_DELTA_SECONDS = 0.1;

/** Subtle line stroke alpha for background grid lines (unit: dimensionless 0..1). */
const GRID_ALPHA = 0.35;

/** Stroke width for background grid lines (unit: pixels). */
const GRID_LINE_WIDTH_PX = 1;

/** Translucent fill alpha for private zone polygons (unit: dimensionless 0..1). */
const ZONE_FILL_ALPHA = 0.14;

/** Border stroke alpha for private zone polygons (unit: dimensionless 0..1). */
const ZONE_STROKE_ALPHA = 0.85;

/** Border stroke width for private zone polygons (unit: pixels). */
const ZONE_STROKE_WIDTH_PX = 2;

/** Callback invoked whenever the local avatar's position changes. */
export type PositionListener = (x: number, y: number) => void;

/** Callback invoked whenever the local avatar's stabilized private zone changes. */
export type ZoneChangeListener = (zoneName: string | null, zoneLabel: string | null) => void;

/**
 * Owns a single PixiJS v8 stage instance and encapsulates StrictMode-safe
 * async initialization, Tiled map loading, collisions, zones, and teardown.
 */
export class StageManager {
  private readonly input = new InputController();
  private app: Application | null = null;
  private gridGraphics: Graphics | null = null;
  private mapLayer: Container | null = null;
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
  private worldWidthPx = 0;
  private worldHeightPx = 0;
  private destroyed = false;
  private onPositionChange: PositionListener | null = null;
  private onZoneChange: ZoneChangeListener | null = null;
  private lastReportedZone: string | null = null;

  private avatarX = 0;
  private avatarY = 0;

  private readonly handleTick = (ticker: Ticker): void => {
    if (this.destroyed || !this.localAvatar || !this.app) {
      return;
    }

    const rawDtSeconds = ticker.deltaMS / 1000;
    // WHY: Clamping dt to <= 0.1s prevents massive position teleports when the
    // browser resumes from a backgrounded tab, debugger pause, or frame stall.
    const dt = Math.min(Math.max(rawDtSeconds, 0), MAX_DELTA_SECONDS);

    const dir = this.input.getMovementVector();
    if (dir.x !== 0 || dir.y !== 0) {
      const speed = PHYSICS_CONFIG.movementSpeed;
      const radius = PHYSICS_CONFIG.avatarRadius;
      const deltaX = dir.x * speed * dt;
      const deltaY = dir.y * speed * dt;

      let nextX: number;
      let nextY: number;

      if (this.collisionSystem) {
        const resolved = this.collisionSystem.resolveMove(
          this.avatarX,
          this.avatarY,
          deltaX,
          deltaY,
          radius,
        );
        nextX = resolved.x;
        nextY = resolved.y;
      } else {
        const maxW = this.app.screen.width;
        const maxH = this.app.screen.height;
        nextX = Math.min(Math.max(this.avatarX + deltaX, radius), Math.max(radius, maxW - radius));
        nextY = Math.min(Math.max(this.avatarY + deltaY, radius), Math.max(radius, maxH - radius));
      }

      if (nextX !== this.avatarX || nextY !== this.avatarY) {
        this.avatarX = nextX;
        this.avatarY = nextY;
        this.localAvatar.setTargetPosition(this.avatarX, this.avatarY);
        this.debugRadiusGraphics?.position.set(this.avatarX, this.avatarY);
        this.onPositionChange?.(this.avatarX, this.avatarY);
      }
    }

    // Update local avatar walk-cycle animation and live VAD ring.
    const localVad = spatialAudioEngine.sampleLocalVad();
    this.localAvatar.update(dt, localVad.level, localVad.isSpeaking);

    // Smoothly interpolate all 20Hz remote peers to 60fps+ with exponential damping
    // and update each peer's VAD speaking ring using pre-allocated buffers.
    for (const [peerId, avatar] of this.remoteAvatars) {
      const peerVad = spatialAudioEngine.samplePeerVad(peerId);
      avatar.update(dt, peerVad.level, peerVad.isSpeaking);
    }

    // Apply 2-tile padded viewport culling to tiles and remote sprites.
    this.updateViewportCulling();
    telemetryCollector.recordFrame();

    // Always tick zone debounce even when stationary so leaving a booth commits cleanly.
    const activeZone = spatialAudioEngine.refreshZoneIsolation();
    if (activeZone !== this.lastReportedZone) {
      this.lastReportedZone = activeZone;
      this.onZoneChange?.(activeZone, this.zoneManager?.getZoneLabel(activeZone) ?? null);
    }
  };

  /**
   * Asynchronously initializes PixiJS v8 inside `container`, loads the Tiled
   * floorplan, guarantees a collision-free spawn, and guards against
   * unmount/abort during async setup (e.g. React 19 StrictMode).
   */
  async init(
    container: HTMLElement,
    shouldAbort: () => boolean,
    onPositionChange?: PositionListener,
    onZoneChange?: ZoneChangeListener,
    onFloorplanLoaded?: (floorplan: ParsedFloorplan | null) => void,
  ): Promise<void> {
    this.onPositionChange = onPositionChange ?? null;
    this.onZoneChange = onZoneChange ?? null;

    const bgHex = resolveThemeColor('canvasBg');
    const app = new Application();
    await app.init({
      background: bgHex,
      resizeTo: container,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });

    // WHY: React 19 StrictMode mounts, unmounts, and remounts effects in dev.
    // If cleanup ran while `await app.init()` was pending, we must immediately
    // destroy this orphaned Application and WebGL context instead of appending
    // a leaked canvas or double-subscribing to the ticker.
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

    this.remoteTextures = remoteTextures;

    this.app = app;
    container.appendChild(app.canvas);

    this.worldWidthPx = floorplan ? floorplan.widthPx : app.screen.width;
    this.worldHeightPx = floorplan ? floorplan.heightPx : app.screen.height;
    this.tileSizePx = floorplan ? floorplan.tileWidthPx : DEFAULT_TILE_SIZE_PX;

    this.gridGraphics = new Graphics();
    this.drawGrid(Math.max(app.screen.width, this.worldWidthPx), Math.max(app.screen.height, this.worldHeightPx));
    app.stage.addChild(this.gridGraphics);

    this.mapLayer = new Container();
    app.stage.addChild(this.mapLayer);

    if (floorplan) {
      this.renderFloorplan(floorplan);
      this.collisionSystem = new CollisionSystem(
        floorplan.walls,
        floorplan.widthPx,
        floorplan.heightPx,
      );
      this.zoneManager = new ZoneManager(floorplan.privateZones);
      const safeSpawn = this.collisionSystem.findSafeSpawn(
        floorplan.defaultSpawn,
        PHYSICS_CONFIG.avatarRadius,
      );
      this.avatarX = safeSpawn.x;
      this.avatarY = safeSpawn.y;
      // Seed listener position before attaching ZoneManager/occlusion walls so spawn state commits immediately.
      spatialAudioEngine.setListenerPosition(this.avatarX, this.avatarY);
      spatialAudioEngine.attachZoneManager(this.zoneManager);
      spatialAudioEngine.setOcclusionWalls(floorplan.walls);
    } else {
      this.avatarX = app.screen.width / 2;
      this.avatarY = app.screen.height / 2;
    }

    this.remoteLayer = new Container();
    app.stage.addChild(this.remoteLayer);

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
    app.stage.addChild(this.debugRadiusGraphics);

    this.localAvatar = new AvatarSprite({
      isLocal: true,
      textures: localTextures,
      initialX: this.avatarX,
      initialY: this.avatarY,
    });
    app.stage.addChild(this.localAvatar.view);

    onFloorplanLoaded?.(floorplan);
    this.onPositionChange?.(this.avatarX, this.avatarY);
    const initialZone = spatialAudioEngine.getListenerZone();
    this.lastReportedZone = initialZone;
    this.onZoneChange?.(initialZone, this.zoneManager?.getZoneLabel(initialZone) ?? null);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed || !this.app) {
        return;
      }
      this.drawGrid(
        Math.max(this.app.screen.width, this.worldWidthPx),
        Math.max(this.app.screen.height, this.worldHeightPx),
      );
    });
    this.resizeObserver.observe(container);

    this.input.attach();
    registerCullingStatsProvider(() => this.getCullingStats());
    this.updateViewportCulling();
    app.ticker.add(this.handleTick);
  }

  /**
   * Returns current viewport-culling statistics for `TelemetryHud`.
   */
  getCullingStats(): CullingStats {
    return {
      culledSprites: this.culledSprites,
      totalSprites: this.remoteAvatars.size,
      culledTiles: this.culledTiles,
      totalTiles: this.cullableTiles.length,
    };
  }

  /**
   * Updates `renderable` flags across map objects and remote avatar sprites
   * using a 2-tile padding margin outside the active viewport bounds.
   */
  private updateViewportCulling(): void {
    if (!this.app) {
      return;
    }

    const viewport: ViewportBounds = {
      x: 0,
      y: 0,
      width: this.app.screen.width,
      height: this.app.screen.height,
    };
    const paddingPx = CULL_PADDING_TILES * this.tileSizePx;

    let culledTiles = 0;
    for (const item of this.cullableTiles) {
      const visible = isRectVisibleInViewport(item.bounds, viewport, paddingPx);
      item.displayObject.renderable = visible;
      if (!visible) {
        culledTiles += 1;
      }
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
      // WHY: Audio-vs-visual decoupling — setting `renderable = false` skips
      // PixiJS WebGL draw calls for off-screen avatars WITHOUT touching their
      // `SpatialAudioEngine` graphs, so peers still within `maxDistance`
      // remain smoothly spatialized and audible from off-screen.
      avatar.view.renderable = visible;
      if (!visible) {
        culledSprites += 1;
      }
    }
    this.culledSprites = culledSprites;
  }

  /**
   * Renders parsed Tiled `floor`, `walls`, and `private_zones` layers strictly
   * using palette tokens from `colors.config.ts`.
   */
  private renderFloorplan(floorplan: ParsedFloorplan): void {
    const layer = this.mapLayer;
    if (!layer) {
      return;
    }

    const wallColor = resolveThemeColor('wallFill');
    const zoneColor = resolveThemeColor('zoneHighlight');
    this.cullableTiles = [];

    for (const floor of floorplan.floors) {
      const floorGraphic = new Graphics()
        .rect(floor.x, floor.y, floor.width, floor.height)
        .stroke({ color: wallColor, width: GRID_LINE_WIDTH_PX, alpha: 0.5 });
      layer.addChild(floorGraphic);
      this.cullableTiles.push({ displayObject: floorGraphic, bounds: floor });
    }

    const labelNodes: CullableDisplayItem[] = [];
    for (const zone of floorplan.privateZones) {
      const flatPoints: number[] = [];
      for (const pt of zone.polygon) {
        flatPoints.push(pt.x, pt.y);
      }
      if (flatPoints.length >= 6) {
        const zoneGraphic = new Graphics()
          .poly(flatPoints, true)
          .fill({ color: zoneColor, alpha: ZONE_FILL_ALPHA })
          .stroke({
            color: zoneColor,
            width: ZONE_STROKE_WIDTH_PX,
            alpha: ZONE_STROKE_ALPHA,
          });
        layer.addChild(zoneGraphic);
        this.cullableTiles.push({ displayObject: zoneGraphic, bounds: zone.bounds });
      }

      const label = new Text({
        text: zone.label,
        style: {
          fill: zoneColor,
          fontSize: 13,
          fontWeight: '600',
        },
      });
      label.position.set(zone.bounds.x + 12, zone.bounds.y + 10);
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
  }

  /**
   * Redraws the background grid strictly using theme-bridged palette tokens.
   */
  private drawGrid(width: number, height: number): void {
    const grid = this.gridGraphics;
    if (!grid) {
      return;
    }

    grid.clear();

    for (let x = 0; x <= width; x += GRID_SPACING_PX) {
      grid.moveTo(x, 0).lineTo(x, height);
    }

    for (let y = 0; y <= height; y += GRID_SPACING_PX) {
      grid.moveTo(0, y).lineTo(width, y);
    }

    grid.stroke({
      color: resolveThemeColor('wallFill'),
      width: GRID_LINE_WIDTH_PX,
      alpha: GRID_ALPHA,
    });
  }

  /**
   * Synchronizes rendered remote `AvatarSprite` targets with the latest room peer map.
   * Positions are exponentially damped to 60fps+ inside `handleTick` (or snapped if > 250px).
   */
  syncRemotePeers(peers: Record<string, RemotePeerState>): void {
    const layer = this.remoteLayer;
    if (this.destroyed || !layer) {
      return;
    }

    // Remove disconnected avatars and destroy their owned display objects.
    for (const [peerId, avatar] of this.remoteAvatars) {
      if (!(peerId in peers)) {
        layer.removeChild(avatar.view);
        avatar.destroy();
        this.remoteAvatars.delete(peerId);
      }
    }

    // Create or update target positions for active remote peers.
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

  /**
   * Shows or hides the spatial audio `refDistance` / `maxDistance` debug rings.
   */
  setShowAudioRadius(visible: boolean): void {
    this.showAudioRadius = visible;
    if (this.debugRadiusGraphics) {
      this.debugRadiusGraphics.visible = visible;
    }
  }

  /**
   * Updates the local avatar's tint color from the selected lobby preset.
   */
  setLocalAvatarTint(hex: string): void {
    this.localAvatar?.setTint(hex);
  }

  /**
   * Tears down listeners, observers, ticker callbacks, zone bindings, and the
   * PixiJS v8 WebGL renderer/context without leaking GPU resources.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.input.detach();
    spatialAudioEngine.attachZoneManager(null);
    spatialAudioEngine.setOcclusionWalls(null);
    this.collisionSystem = null;
    this.zoneManager = null;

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
    this.debugRadiusGraphics?.destroy();
    this.debugRadiusGraphics = null;
    this.remoteTextures = null;

    if (this.localAvatar) {
      this.app?.stage.removeChild(this.localAvatar.view);
      this.localAvatar.destroy();
      this.localAvatar = null;
    }

    if (this.app) {
      this.app.ticker.remove(this.handleTick);
      this.app.destroy(true, { children: true });
      this.app = null;
    }

    this.gridGraphics = null;
    this.onPositionChange = null;
    this.onZoneChange = null;
  }
}
