/**
 * @fileoverview Manages the PixiJS v8 `Application` lifecycle, grid background
 * rendering, local and remote avatar circles, and delta-time ticker movement loop.
 * @module @collab/web/engine/canvas/StageManager
 * @see Step 1.2 — PixiJS v8 stage initialization and delta-time local movement
 * @see Step 1.4 — 20Hz DataChannel avatar sync and LiveKit audio
 */

import { Application, Container, Graphics, type Ticker } from 'pixi.js';
import { COLORS } from '../../config/colors.config';
import { PHYSICS_CONFIG } from '../../config/physics.config';
import type { RemotePeerState } from '../../store/useRoomStore';
import { InputController } from './InputController';

/** Spacing between rendered world grid lines (unit: pixels). */
const GRID_SPACING_PX = 64;

/** Maximum allowed simulation delta per frame (unit: seconds). */
const MAX_DELTA_SECONDS = 0.1;

/** Subtle line stroke alpha for background grid lines (unit: dimensionless 0..1). */
const GRID_ALPHA = 0.45;

/** Stroke width for background grid lines (unit: pixels). */
const GRID_LINE_WIDTH_PX = 1;

/** Callback invoked whenever the local avatar's position changes. */
export type PositionListener = (x: number, y: number) => void;

/**
 * Owns a single PixiJS v8 stage instance and encapsulates StrictMode-safe
 * async initialization, resize handling, and full WebGL teardown.
 */
export class StageManager {
  private readonly input = new InputController();
  private app: Application | null = null;
  private gridGraphics: Graphics | null = null;
  private remoteLayer: Container | null = null;
  private readonly remoteAvatars = new Map<string, Graphics>();
  private avatarGraphics: Graphics | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private destroyed = false;
  private onPositionChange: PositionListener | null = null;

  private avatarX = 0;
  private avatarY = 0;

  private readonly handleTick = (ticker: Ticker): void => {
    if (this.destroyed || !this.avatarGraphics || !this.app) {
      return;
    }

    const rawDtSeconds = ticker.deltaMS / 1000;
    // WHY: Clamping dt to <= 0.1s prevents massive position teleports when the
    // browser resumes from a backgrounded tab, debugger pause, or frame stall.
    const dt = Math.min(Math.max(rawDtSeconds, 0), MAX_DELTA_SECONDS);

    const dir = this.input.getMovementVector();
    if (dir.x === 0 && dir.y === 0) {
      return;
    }

    const speed = PHYSICS_CONFIG.movementSpeed;
    const radius = PHYSICS_CONFIG.avatarRadius;
    const maxW = this.app.screen.width;
    const maxH = this.app.screen.height;

    const nextX = Math.min(Math.max(this.avatarX + dir.x * speed * dt, radius), Math.max(radius, maxW - radius));
    const nextY = Math.min(Math.max(this.avatarY + dir.y * speed * dt, radius), Math.max(radius, maxH - radius));

    if (nextX !== this.avatarX || nextY !== this.avatarY) {
      this.avatarX = nextX;
      this.avatarY = nextY;
      this.avatarGraphics.position.set(this.avatarX, this.avatarY);
      this.onPositionChange?.(this.avatarX, this.avatarY);
    }
  };

  /**
   * Asynchronously initializes PixiJS v8 inside `container`, guarding against
   * unmount/abort during `await app.init()` (e.g. React 19 StrictMode).
   */
  async init(
    container: HTMLElement,
    shouldAbort: () => boolean,
    onPositionChange?: PositionListener,
  ): Promise<void> {
    this.onPositionChange = onPositionChange ?? null;

    const app = new Application();
    await app.init({
      background: COLORS.canvasBg.hex,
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

    this.app = app;
    container.appendChild(app.canvas);

    this.gridGraphics = new Graphics();
    this.drawGrid(app.screen.width, app.screen.height);
    app.stage.addChild(this.gridGraphics);

    this.remoteLayer = new Container();
    app.stage.addChild(this.remoteLayer);

    this.avatarX = app.screen.width / 2;
    this.avatarY = app.screen.height / 2;

    this.avatarGraphics = new Graphics();
    this.avatarGraphics
      .circle(0, 0, PHYSICS_CONFIG.avatarRadius)
      .fill({ color: COLORS.avatarLocal.hex });
    this.avatarGraphics.position.set(this.avatarX, this.avatarY);
    app.stage.addChild(this.avatarGraphics);

    this.onPositionChange?.(this.avatarX, this.avatarY);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed || !this.app) {
        return;
      }
      this.drawGrid(this.app.screen.width, this.app.screen.height);
    });
    this.resizeObserver.observe(container);

    this.input.attach();
    app.ticker.add(this.handleTick);
  }

  /**
   * Redraws the background grid strictly using palette tokens from `colors.config.ts`.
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
      color: COLORS.wallFill.hex,
      width: GRID_LINE_WIDTH_PX,
      alpha: GRID_ALPHA,
    });
  }

  /**
   * Synchronizes rendered remote avatar circles with the latest room peer map.
   */
  syncRemotePeers(peers: Record<string, RemotePeerState>): void {
    const layer = this.remoteLayer;
    if (this.destroyed || !layer) {
      return;
    }

    // Remove disconnected avatars and destroy their GPU geometry.
    for (const [peerId, graphic] of this.remoteAvatars) {
      if (!(peerId in peers)) {
        layer.removeChild(graphic);
        graphic.destroy();
        this.remoteAvatars.delete(peerId);
      }
    }

    // Create or reposition active remote peer avatar circles.
    for (const peer of Object.values(peers)) {
      let graphic = this.remoteAvatars.get(peer.userId);
      if (!graphic) {
        graphic = new Graphics();
        graphic
          .circle(0, 0, PHYSICS_CONFIG.avatarRadius)
          .fill({ color: COLORS.avatarRemote.hex });
        layer.addChild(graphic);
        this.remoteAvatars.set(peer.userId, graphic);
      }
      graphic.position.set(peer.x, peer.y);
    }
  }

  /**
   * Tears down listeners, observers, ticker callbacks, and the PixiJS v8
   * WebGL renderer/context without leaking GPU resources.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.input.detach();

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    this.remoteAvatars.clear();
    this.remoteLayer = null;

    if (this.app) {
      this.app.ticker.remove(this.handleTick);
      this.app.destroy(true, { children: true });
      this.app = null;
    }

    this.gridGraphics = null;
    this.avatarGraphics = null;
    this.onPositionChange = null;
  }
}
