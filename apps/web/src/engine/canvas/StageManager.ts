/**
 * @fileoverview Manages the PixiJS v8 `Application` lifecycle for the semi-3D
 * (2.5D oblique) pixel-office campus across 6 depth-ordered layers, snapped
 * crisp zoom steps (`1x`, `1.5x`, `2x`, `3x`), 4-tile viewport culling margins
 * sized for extruded wall caps/lamps, dynamic locked `doorCollider`s, frosted
 * vault privacy veils, sittable `interactables`, and blocky `AvatarSprite`s.
 * @module @collab/web/engine/canvas/StageManager
 * @see Step 1.2–3.3 — PixiJS v8 stage, physics, occlusion, sprites, culling
 * @see F1.1–F1.2 — Expanded 80x56 campus, seats, locked private rooms
 * @see D2.1–D2.4 — Crisp pixel pipeline, 2.5D Y-sorting, blocky sprites, room props
 */

import type { BillboardSlot, InteractableSeat, PosterItem } from '@collab/shared';
import { Application, Container, Graphics, Text, type Ticker } from 'pixi.js';
import { ASSETS_MANIFEST } from '../../config/assets.manifest';
import { COLORS } from '../../config/colors.config';
import { PHYSICS_CONFIG } from '../../config/physics.config';
import { resolveThemeColor } from '../../config/themeBridge';
import { registerEjectionHandler } from '../../network/SocketClient';
import {
  registerCullingStatsProvider,
  type CullingStats,
} from '../../network/StatsCollector';
import type { RemotePeerState } from '../../store/useRoomStore';
import { telemetryCollector } from '../../ui/TelemetryHud';
import { spatialAudioEngine } from '../audio/SpatialAudioEngine';
import {
  CollisionSystem,
} from '../physics/CollisionSystem';
import {
  GateTriggerController,
  type GateTriggerPodStatus,
} from '../physics/GateTriggerController';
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
import { buildBillboardViews, type BillboardViewHandle } from './BillboardRenderer';
import {
  DEFAULT_LOCAL_APPEARANCE,
  DEFAULT_REMOTE_APPEARANCE,
  type AvatarAppearance,
} from './BlockyAvatarFactory';
import { InputController } from './InputController';
import {
  buildPixelOfficeScene,
  updateOfficeAmbientAnimations,
  updateVaultVisuals,
  type OfficeSceneLayers,
  type VaultVisualState,
} from './PixelOfficeRenderer';
import { PrivateFogRenderer, type PodFogState } from './PrivateFogRenderer';
import { loadPropTextures } from './PixelPropTextures';

/** Extra viewport padding before culling tiles/sprites (unit: tiles; sized for 2.5D wall caps/lamps). */
export const CULL_PADDING_TILES = 4;

/** Discrete pixel-crisp zoom steps to eliminate sub-pixel shimmer while panning. */
export const ZOOM_STEPS = [1, 1.5, 2, 3] as const;
export type ZoomStep = (typeof ZOOM_STEPS)[number];

const DEFAULT_TILE_SIZE_PX = 32;
const MAX_DELTA_SECONDS = 0.1;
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
 * WHY (D2.2): 2.5D extruded wall caps and overhead pendant lamps extend upward
 * beyond their floor collision footprint; a 4-tile margin keeps tall caps from
 * popping out prematurely at screen edges.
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

export type PositionListener = (x: number, y: number) => void;
export type ZoneChangeListener = (zoneName: string | null, zoneLabel: string | null) => void;
export type SeatChangeListener = (seatId: string | null) => void;

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export class StageManager {
  private readonly input = new InputController();
  private app: Application | null = null;
  private worldContainer: Container | null = null;
  private sceneLayers: OfficeSceneLayers | null = null;
  private privateFogRenderer: PrivateFogRenderer | null = null;
  private readonly gateTrigger = new GateTriggerController();
  private podStatuses: Record<string, GateTriggerPodStatus> = {};
  private activeTriggerZoneId: string | null = null;
  private onGateTriggerOpen: ((zoneId: string) => void) | null = null;
  private shouldSuppressGatePrompt: (() => boolean) | null = null;
  private billboardViews: BillboardViewHandle | null = null;
  private onSelectBillboard: ((slot: BillboardSlot) => void) | null = null;
  private onSelectPeer: ((userId: string, displayName: string, clientX: number, clientY: number) => void) | null = null;
  private memberRoleBadges = new Map<string, { readonly name: string; readonly colorHex: string }>();
  private peerDisplayNames = new Map<string, string>();
  private interactPrompt: Text | null = null;
  private tileSizePx = DEFAULT_TILE_SIZE_PX;
  private culledSprites = 0;
  private culledTiles = 0;
  private debugRadiusGraphics: Graphics | null = null;
  private showAudioRadius = false;
  private readonly remoteAvatars = new Map<string, AvatarSprite>();
  private localAvatar: AvatarSprite | null = null;
  private localAppearance: AvatarAppearance = { ...DEFAULT_LOCAL_APPEARANCE };
  private remoteTextures: AvatarTextureSet | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private collisionSystem: CollisionSystem | null = null;
  private zoneManager: ZoneManager | null = null;
  private floorplan: ParsedFloorplan | null = null;
  private lockedDoorNames = new Set<string>();
  private readonly doorCloseProgress = new Map<string, number>();
  private seatedSeatId: string | null = null;
  private cameraZoom: ZoomStep = 1;
  private isVideoCallActive = false;
  private elapsedSec = 0;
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
    if (this.activeTriggerZoneId && !(this.shouldSuppressGatePrompt?.() ?? false)) {
      this.onGateTriggerOpen?.(this.activeTriggerZoneId);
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
    this.elapsedSec += dt;

    const dir = this.input.getMovementVector();
    if (dir.x !== 0 || dir.y !== 0) {
      if (this.seatedSeatId) {
        this.standUp();
      }

      const speed = PHYSICS_CONFIG.movementSpeed;
      const radius = PHYSICS_CONFIG.avatarRadius;
      const deltaX = dir.x * speed * dt;
      const deltaY = dir.y * speed * dt;

      let blockedDoor: WorldRect | null = null;
      const resolved = this.collisionSystem
        ? (() => {
            const step = this.collisionSystem.resolveMoveWithDetails(
              this.avatarX,
              this.avatarY,
              deltaX,
              deltaY,
              radius,
            );
            blockedDoor = step.blockedDoor;
            return step.position;
          })()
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

      // Immediate 0ms prompt if user walks right into a closed pod shutter door.
      if (blockedDoor && this.floorplan) {
        const hitDoorName = (blockedDoor as WorldRect).name;
        const zone = this.floorplan.privateZones.find(
          (z) => z.doorCollider?.name === hitDoorName,
        );
        if (
          zone &&
          this.gateTrigger.triggerOnDoorContact(
            zone.zoneId,
            Date.now(),
            (this.shouldSuppressGatePrompt?.() ?? false) || this.isVideoCallActive,
          )
        ) {
          this.onGateTriggerOpen?.(zone.zoneId);
        }
      }
    }

    if (this.floorplan) {
      const triggerResult = this.gateTrigger.update({
        position: { x: this.avatarX, y: this.avatarY },
        nowMs: Date.now(),
        zones: this.floorplan.privateZones,
        podStatuses: this.podStatuses,
        isSuppressed:
          (this.shouldSuppressGatePrompt?.() ?? false) || this.isVideoCallActive,
      });
      this.activeTriggerZoneId = triggerResult.activeTriggerZoneId;
      this.privateFogRenderer?.setViewerTriggerZone(triggerResult.activeTriggerZoneId);
      if (triggerResult.shouldOpenZoneId) {
        this.onGateTriggerOpen?.(triggerResult.shouldOpenZoneId);
      }
    }

    if (this.interactPrompt) {
      if (this.seatedSeatId) {
        this.interactPrompt.visible = true;
        this.interactPrompt.text = 'SEATED · WASD OR E TO STAND';
        this.interactPrompt.position.set(Math.round(this.avatarX), Math.round(this.avatarY - 66));
      } else if (this.activeTriggerZoneId) {
        const z = this.zoneManager?.getZone(this.activeTriggerZoneId);
        this.interactPrompt.visible = true;
        this.interactPrompt.text = `[E] ENTER CODE · ${(z?.label ?? this.activeTriggerZoneId).toUpperCase()}`;
        this.interactPrompt.position.set(Math.round(this.avatarX), Math.round(this.avatarY - 66));
      } else {
        const nearest = this.findNearestSeat();
        if (nearest) {
          this.interactPrompt.visible = true;
          this.interactPrompt.text = `[E] SIT · ${nearest.label.toUpperCase()}`;
          this.interactPrompt.position.set(Math.round(nearest.x), Math.round(nearest.y - 36));
        } else {
          this.interactPrompt.visible = false;
        }
      }
    }

    this.updateCamera();

    const reducedMotion = readReducedMotion();
    const localVad = spatialAudioEngine.sampleLocalVad();
    this.localAvatar.update(dt, localVad.level, localVad.isSpeaking, reducedMotion);

    for (const [peerId, avatar] of this.remoteAvatars) {
      const peerVad = spatialAudioEngine.samplePeerVad(peerId);
      avatar.update(dt, peerVad.level, peerVad.isSpeaking, reducedMotion);
    }

    if (this.sceneLayers) {
      updateOfficeAmbientAnimations(
        this.sceneLayers,
        this.elapsedSec,
        reducedMotion,
        this.isVideoCallActive,
      );
    }

    this.privateFogRenderer?.update(dt, this.elapsedSec, reducedMotion);

    // Smooth sliding security shutter animation (~160ms close/open, instant under reduced motion).
    if (this.sceneLayers) {
      const shutterRate = reducedMotion ? 1 : Math.min(1, dt / 0.16 * 2.5);
      for (const [doorName, graphic] of this.sceneLayers.doorGraphics) {
        const target = this.lockedDoorNames.has(doorName) ? 1 : 0;
        const prev = this.doorCloseProgress.get(doorName) ?? 0;
        const next =
          Math.abs(target - prev) < 0.01 ? target : prev + (target - prev) * shutterRate;
        this.doorCloseProgress.set(doorName, next);
        graphic.scale.set(1, Math.max(0, Math.min(1, next)));
        graphic.visible = next > 0.01;
      }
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
    onSelectBillboard?: (slot: BillboardSlot) => void,
    onSelectPeer?: (userId: string, displayName: string, clientX: number, clientY: number) => void,
    onGateTriggerOpen?: (zoneId: string) => void,
    shouldSuppressGatePrompt?: () => boolean,
  ): Promise<void> {
    this.onPositionChange = onPositionChange ?? null;
    this.onZoneChange = onZoneChange ?? null;
    this.onSeatChange = onSeatChange ?? null;
    this.onSelectBillboard = onSelectBillboard ?? null;
    this.onSelectPeer = onSelectPeer ?? null;
    this.onGateTriggerOpen = onGateTriggerOpen ?? null;
    this.shouldSuppressGatePrompt = shouldSuppressGatePrompt ?? null;

    const bgHex = resolveThemeColor('canvasBg');
    const app = new Application();
    await app.init({
      background: bgHex,
      resizeTo: container,
      // WHY (D2.1): Disabling WebGL antialias + enabling roundPixels keeps
      // blocky pixel art razor crisp across 1x/1.5x/2x/3x zoom steps.
      antialias: false,
      roundPixels: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });

    if (this.destroyed || shouldAbort()) {
      app.destroy(true, { children: true });
      return;
    }

    const [floorplan, localTextures, remoteTextures, propTextures] = await Promise.all([
      loadTiledMap(ASSETS_MANIFEST.tilemaps.officeFloor.path).catch(() => null),
      loadAvatarTextures(true),
      loadAvatarTextures(false),
      loadPropTextures(),
    ]);

    if (this.destroyed || shouldAbort()) {
      app.destroy(true, { children: true });
      return;
    }

    this.app = app;
    this.floorplan = floorplan;
    this.remoteTextures = remoteTextures;
    app.canvas.classList.add('pixelated');
    container.appendChild(app.canvas);

    this.worldWidthPx = floorplan ? floorplan.widthPx : app.screen.width;
    this.worldHeightPx = floorplan ? floorplan.heightPx : app.screen.height;
    this.tileSizePx = floorplan ? floorplan.tileWidthPx : DEFAULT_TILE_SIZE_PX;

    this.worldContainer = new Container();
    app.stage.addChild(this.worldContainer);

    if (floorplan) {
      this.collisionSystem = new CollisionSystem(
        floorplan.walls,
        floorplan.widthPx,
        floorplan.heightPx,
      );
      this.zoneManager = new ZoneManager(floorplan.privateZones);

      const layers = buildPixelOfficeScene(floorplan, propTextures);
      this.sceneLayers = layers;
      // WHY (P1.3): Mount `PrivateFogLayer` strictly ABOVE `YSortedWorldLayer`
      // and `OverheadCanopyLayer` (obscuring furniture/sprites/speaking halos)
      // and BELOW `WorldHudLayer` (keeping pod labels, lock icons & LEDs crisp).
      this.privateFogRenderer = new PrivateFogRenderer(floorplan.privateZones);
      this.worldContainer.addChild(
        layers.floorLayer,
        layers.decalLayer,
        layers.shadowLayer,
        layers.ySortedLayer,
        layers.overheadLayer,
        this.privateFogRenderer.container,
        layers.worldHudLayer,
      );

      for (const zone of floorplan.privateZones) {
        if (zone.kind !== 'private_invite' || !zone.doorCollider) continue;
        const bar = layers.doorGraphics.get(zone.doorCollider.name);
        if (bar) {
          bar.eventMode = 'static';
          bar.cursor = 'pointer';
          bar.on('pointertap', () => {
            this.onGateTriggerOpen?.(zone.zoneId);
          });
        }
      }

      for (const seat of floorplan.interactables) {
        const cushion = layers.seatGraphics.get(seat.id);
        cushion?.on('pointertap', () => {
          if (Math.hypot(seat.x - this.avatarX, seat.y - this.avatarY) <= SEAT_INTERACT_DISTANCE_PX * 2) {
            this.sitAt(seat);
          }
        });
      }

      this.billboardViews = buildBillboardViews(
        floorplan.billboardSlots,
        layers.ySortedLayer,
        layers.worldHudLayer,
        (slot) => this.onSelectBillboard?.(slot),
      );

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

    this.debugRadiusGraphics = new Graphics();
    this.debugRadiusGraphics
      .circle(0, 0, PHYSICS_CONFIG.maxDistance)
      .stroke({ color: resolveThemeColor('avatarLocal'), width: 2, alpha: 0.55 })
      .circle(0, 0, PHYSICS_CONFIG.maxDistance)
      .fill({ color: resolveThemeColor('avatarLocal'), alpha: 0.06 })
      .circle(0, 0, PHYSICS_CONFIG.refDistance)
      .stroke({ color: resolveThemeColor('zoneHighlight'), width: 2, alpha: 0.8 });
    this.debugRadiusGraphics.position.set(this.avatarX, this.avatarY);
    this.debugRadiusGraphics.visible = this.showAudioRadius;
    if (this.sceneLayers) {
      this.sceneLayers.decalLayer.addChild(this.debugRadiusGraphics);
    } else {
      this.worldContainer.addChild(this.debugRadiusGraphics);
    }

    this.localAvatar = new AvatarSprite({
      isLocal: true,
      textures: localTextures,
      initialX: this.avatarX,
      initialY: this.avatarY,
      appearance: this.localAppearance,
      meta: { displayName: 'You' },
    });
    this.localAvatar.view.eventMode = 'static';
    this.localAvatar.view.cursor = 'pointer';
    this.localAvatar.view.on('pointertap', (ev) => {
      this.onSelectPeer?.('__self__', 'You', ev.clientX, ev.clientY);
    });
    this.mountAvatar(this.localAvatar);

    this.interactPrompt = new Text({
      text: '',
      style: {
        fill: COLORS.uiText.hex,
        fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
        fontSize: 10,
        fontWeight: '700',
        stroke: { color: COLORS.wallOutline.hex, width: 4 },
      },
    });
    this.interactPrompt.anchor.set(0.5, 1);
    this.interactPrompt.visible = false;
    (this.sceneLayers?.worldHudLayer ?? this.worldContainer).addChild(this.interactPrompt);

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

  private mountAvatar(avatar: AvatarSprite): void {
    if (this.sceneLayers) {
      this.sceneLayers.shadowLayer.addChild(avatar.shadowView);
      this.sceneLayers.ySortedLayer.addChild(avatar.view);
      this.sceneLayers.worldHudLayer.addChild(avatar.hudView);
    } else if (this.worldContainer) {
      this.worldContainer.addChild(avatar.shadowView, avatar.view, avatar.hudView);
    }
  }

  private unmountAvatar(avatar: AvatarSprite): void {
    avatar.shadowView.parent?.removeChild(avatar.shadowView);
    avatar.view.parent?.removeChild(avatar.view);
    avatar.hudView.parent?.removeChild(avatar.hudView);
  }

  private updateCamera(): void {
    if (!this.app || !this.worldContainer) return;
    const vw = this.app.screen.width;
    const vh = this.app.screen.height;
    const z = this.cameraZoom;
    const scaledW = this.worldWidthPx * z;
    const scaledH = this.worldHeightPx * z;

    this.worldContainer.scale.set(z);

    const offsetX =
      scaledW <= vw
        ? (vw - scaledW) / 2
        : Math.min(0, Math.max(vw - scaledW, vw / 2 - this.avatarX * z));
    const offsetY =
      scaledH <= vh
        ? (vh - scaledH) / 2
        : Math.min(0, Math.max(vh - scaledH, vh / 2 - this.avatarY * z));

    // Snap camera translation to integer CSS pixels to prevent sub-pixel shimmer.
    this.worldContainer.position.set(Math.round(offsetX), Math.round(offsetY));
  }

  private getCurrentViewport(): ViewportBounds {
    if (!this.app || !this.worldContainer) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const z = this.cameraZoom;
    return {
      x: -this.worldContainer.position.x / z,
      y: -this.worldContainer.position.y / z,
      width: this.app.screen.width / z,
      height: this.app.screen.height / z,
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
    this.localAvatar?.setSeated(true);
    this.localAvatar?.setTargetPosition(this.avatarX, this.avatarY);
    this.debugRadiusGraphics?.position.set(this.avatarX, this.avatarY);
    this.onPositionChange?.(this.avatarX, this.avatarY);
    this.onSeatChange?.(seat.id);
  }

  private standUp(): void {
    if (!this.seatedSeatId) return;
    this.seatedSeatId = null;
    this.localAvatar?.setSeated(false);
    this.onSeatChange?.(null);
  }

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

  setCameraZoom(zoom: ZoomStep): void {
    this.cameraZoom = zoom;
    this.updateCamera();
    this.updateViewportCulling();
  }

  setVideoCallActive(active: boolean): void {
    this.isVideoCallActive = active;
  }

  setVaultVisualStates(states: ReadonlyMap<string, VaultVisualState>): void {
    if (this.sceneLayers) {
      updateVaultVisuals(this.sceneLayers, states);
    }
  }

  setPodFogStates(states: ReadonlyMap<string, PodFogState>): void {
    this.privateFogRenderer?.setPodStates(states);
  }

  setPodStatuses(statuses: Readonly<Record<string, GateTriggerPodStatus>>): void {
    this.podStatuses = { ...statuses };
  }

  dismissGateTrigger(zoneId: string): void {
    this.gateTrigger.dismiss(zoneId, Date.now());
  }

  clearGateTriggerZone(zoneId: string): void {
    this.gateTrigger.clearZone(zoneId);
  }

  getActiveTriggerZoneId(): string | null {
    return this.activeTriggerZoneId;
  }

  updateBillboards(posters: readonly PosterItem[], placeMode: boolean): void {
    this.billboardViews?.updatePosters(posters, placeMode);
  }

  triggerLocalWave(): void {
    this.localAvatar?.triggerWave();
  }

  setLocalAppearance(appearance: AvatarAppearance): void {
    this.localAppearance = appearance;
    this.localAvatar?.setAppearance(appearance);
  }

  setLocalMeta(
    displayName: string,
    isOwner: boolean,
    isMuted: boolean,
    inVideoCall: boolean,
    roleBadge?: { readonly name: string; readonly colorHex: string } | null,
  ): void {
    this.localAvatar?.setMeta({
      displayName,
      isOwner,
      isMuted,
      inVideoCall,
      ...(roleBadge ? { roleBadgeName: roleBadge.name, roleBadgeColor: roleBadge.colorHex } : {}),
    });
  }

  setMemberRoleBadges(
    badges: ReadonlyMap<string, { readonly name: string; readonly colorHex: string }>,
  ): void {
    this.memberRoleBadges = new Map(badges);
    for (const [peerId, avatar] of this.remoteAvatars) {
      const displayName = this.peerDisplayNames.get(peerId) ?? peerId;
      const badge = this.memberRoleBadges.get(peerId);
      avatar.setMeta({
        displayName,
        ...(badge ? { roleBadgeName: badge.name, roleBadgeColor: badge.colorHex } : {}),
      });
    }
  }

  setLockedDoorNames(lockedNames: ReadonlySet<string>): void {
    this.lockedDoorNames = new Set(lockedNames);
    if (!this.floorplan || !this.collisionSystem) return;

    const activeLockedRects = this.floorplan.doors.filter((d) =>
      this.lockedDoorNames.has(d.name),
    );
    this.collisionSystem.setLockedDoors(activeLockedRects);

    if (this.sceneLayers) {
      for (const [doorName, graphic] of this.sceneLayers.doorGraphics) {
        if (!this.doorCloseProgress.has(doorName)) {
          this.doorCloseProgress.set(doorName, this.lockedDoorNames.has(doorName) ? 1 : 0);
        }
        // Let the per-tick shutter animation slide the door smoothly closed/open.
        if (readReducedMotion()) {
          const closed = this.lockedDoorNames.has(doorName);
          this.doorCloseProgress.set(doorName, closed ? 1 : 0);
          graphic.scale.set(1, closed ? 1 : 0);
          graphic.visible = closed;
        }
      }
    }
  }

  getCullingStats(): CullingStats {
    return {
      culledSprites: this.culledSprites,
      totalSprites: this.remoteAvatars.size,
      culledTiles: this.culledTiles,
      totalTiles: this.sceneLayers?.cullables.length ?? 0,
    };
  }

  private updateViewportCulling(): void {
    if (!this.app) return;
    const viewport = this.getCurrentViewport();
    const paddingPx = CULL_PADDING_TILES * this.tileSizePx;

    let culledTiles = 0;
    if (this.sceneLayers) {
      for (const item of this.sceneLayers.cullables) {
        const visible = isRectVisibleInViewport(item.bounds, viewport, paddingPx);
        item.displayObject.renderable = visible;
        if (!visible) culledTiles += 1;
      }
    }
    if (this.privateFogRenderer) {
      for (const item of this.privateFogRenderer.cullables) {
        const visible = isRectVisibleInViewport(item.bounds, viewport, paddingPx);
        item.displayObject.renderable = visible;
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
      // WHY: Audio-vs-visual decoupling keeps HRTF audio active for culled peers.
      // Defense-in-depth (P1.3): Also hide remote sprite + WorldHudLayer nameplate
      // when an avatar sits inside a locked pod the local viewer cannot enter (e.g. Solo Demo).
      let hiddenInLockedPod = false;
      if (this.floorplan) {
        for (const zone of this.floorplan.privateZones) {
          if (zone.kind !== 'private_invite') continue;
          const status = this.podStatuses[zone.zoneId];
          if (!status?.isLocked || status.canEnter) continue;
          if (
            avatar.x >= zone.bounds.x &&
            avatar.x <= zone.bounds.x + zone.bounds.width &&
            avatar.y >= zone.bounds.y &&
            avatar.y <= zone.bounds.y + zone.bounds.height
          ) {
            hiddenInLockedPod = true;
            break;
          }
        }
      }
      avatar.setRenderable(visible && !hiddenInLockedPod);
      avatar.hudView.visible = !hiddenInLockedPod;
      if (!visible) culledSprites += 1;
    }
    this.culledSprites = culledSprites;
  }

  syncRemotePeers(peers: Record<string, RemotePeerState>): void {
    if (this.destroyed || !this.worldContainer) return;

    for (const [peerId, avatar] of this.remoteAvatars) {
      if (!(peerId in peers)) {
        this.unmountAvatar(avatar);
        avatar.destroy();
        this.remoteAvatars.delete(peerId);
        this.peerDisplayNames.delete(peerId);
      }
    }

    const remotePalette = [
      COLORS.avatarRemote.hex,
      COLORS.rugCoral.hex,
      COLORS.rugTeal.hex,
      COLORS.rugGold.hex,
    ];

    for (const peer of Object.values(peers)) {
      this.peerDisplayNames.set(peer.userId, peer.displayName);
      const badge = this.memberRoleBadges.get(peer.userId);
      let avatar = this.remoteAvatars.get(peer.userId);
      if (!avatar) {
        const hash = Math.abs(
          peer.userId.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7),
        );
        avatar = new AvatarSprite({
          isLocal: false,
          textures: this.remoteTextures,
          initialX: peer.x,
          initialY: peer.y,
          appearance: {
            ...DEFAULT_REMOTE_APPEARANCE,
            shirtColor: remotePalette[hash % remotePalette.length] ?? COLORS.avatarRemote.hex,
            accessory: hash % 3 === 0 ? 'glasses' : hash % 3 === 1 ? 'cap' : 'none',
          },
          meta: {
            displayName: peer.displayName,
            ...(badge ? { roleBadgeName: badge.name, roleBadgeColor: badge.colorHex } : {}),
          },
        });
        avatar.view.eventMode = 'static';
        avatar.view.cursor = 'pointer';
        avatar.view.on('pointertap', (ev) => {
          this.onSelectPeer?.(peer.userId, peer.displayName, ev.clientX, ev.clientY);
        });
        this.mountAvatar(avatar);
        this.remoteAvatars.set(peer.userId, avatar);
      } else {
        avatar.setTargetPosition(peer.x, peer.y);
        avatar.setMeta({
          displayName: peer.displayName,
          ...(badge ? { roleBadgeName: badge.name, roleBadgeColor: badge.colorHex } : {}),
        });
      }
      avatar.setSeated(Boolean(peer.seatId));
    }
  }

  setShowAudioRadius(visible: boolean): void {
    this.showAudioRadius = visible;
    if (this.debugRadiusGraphics) {
      this.debugRadiusGraphics.visible = visible;
    }
  }

  setLocalAvatarTint(hex: string): void {
    this.localAppearance = { ...this.localAppearance, shirtColor: hex };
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

    for (const avatar of this.remoteAvatars.values()) {
      this.unmountAvatar(avatar);
      avatar.destroy();
    }
    this.remoteAvatars.clear();

    if (this.localAvatar) {
      this.unmountAvatar(this.localAvatar);
      this.localAvatar.destroy();
      this.localAvatar = null;
    }

    this.billboardViews?.destroy();
    this.billboardViews = null;

    this.privateFogRenderer?.destroy();
    this.privateFogRenderer = null;
    this.gateTrigger.reset();
    this.activeTriggerZoneId = null;

    if (this.sceneLayers) {
      for (const tex of this.sceneLayers.ownedTextures) {
        tex.destroy(true);
      }
      this.sceneLayers = null;
    }

    this.culledSprites = 0;
    this.culledTiles = 0;
    registerCullingStatsProvider(() => ({
      culledSprites: 0,
      totalSprites: 0,
      culledTiles: 0,
      totalTiles: 0,
    }));
    this.interactPrompt?.destroy();
    this.interactPrompt = null;
    this.debugRadiusGraphics?.destroy();
    this.debugRadiusGraphics = null;
    this.remoteTextures = null;

    if (this.app) {
      this.app.ticker.remove(this.handleTick);
      this.app.destroy(true, { children: true });
      this.app = null;
    }

    this.worldContainer = null;
    this.onPositionChange = null;
    this.onZoneChange = null;
    this.onSeatChange = null;
  }
}
