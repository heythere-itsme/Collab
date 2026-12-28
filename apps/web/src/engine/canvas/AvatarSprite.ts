/**
 * @fileoverview Manifest-driven PixiJS v8 avatar sprite supporting
 * `AnimatedSprite` walk cycles, frame-rate-independent exponential damping,
 * tab-sleep teleport snapping (> 250px), procedural `Graphics` fallback, and
 * glowing VAD speaking rings.
 * @module @collab/web/engine/canvas/AvatarSprite
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 */

import { AnimatedSprite, Assets, Container, Graphics, Rectangle, Texture } from 'pixi.js';
import { ASSETS_MANIFEST } from '../../config/assets.manifest';
import { COLORS } from '../../config/colors.config';
import { PHYSICS_CONFIG } from '../../config/physics.config';

/** Exponential damping stiffness constant for remote avatar smoothing (unit: inverse seconds, s^-1). */
export const AVATAR_DAMPING_LAMBDA = 14;

/** Maximum delta distance before snapping immediately instead of damping (unit: pixels). */
export const TELEPORT_SNAP_DISTANCE_PX = 250;

/** Number of frames packed horizontally in `avatar-walk-cycle.png` (unit: frames). */
const WALK_FRAME_COUNT = 4;

/** Frame width and height inside the walk-cycle sheet (unit: pixels). */
const WALK_FRAME_SIZE_PX = 32;

/** Playback speed of the walk-cycle `AnimatedSprite` (unit: frames per Pixi 60fps tick). */
const WALK_ANIMATION_SPEED = 0.14;

/** Minimum frame displacement treated as walking vs. idle (unit: pixels). */
const WALK_VELOCITY_EPSILON_PX = 0.25;

/**
 * Computes the frame-rate-independent exponential damping factor for timestep `dt`.
 *
 * Exponential damping vs. fixed lerp:
 * A fixed lerp like `pos += (target - pos) * 0.2` moves twice as fast on a
 * 120Hz monitor as on a 60Hz monitor and stutters after frame drops. Computing
 * `alpha = 1 - Math.exp(-lambda * dt)` integrates the true continuous decay
 * curve so motion speed matches identically across all refresh rates.
 */
export function computeExponentialDampingAlpha(
  dtSeconds: number,
  lambda: number = AVATAR_DAMPING_LAMBDA,
): number {
  const safeDt = Math.max(0, dtSeconds);
  return 1 - Math.exp(-lambda * safeDt);
}

/**
 * Returns `true` when the delta between current and target coordinates exceeds
 * `TELEPORT_SNAP_DISTANCE_PX` (e.g. resuming after browser tab sleep).
 */
export function shouldSnapTeleport(
  currentX: number,
  currentY: number,
  targetX: number,
  targetY: number,
  thresholdPx: number = TELEPORT_SNAP_DISTANCE_PX,
): boolean {
  return Math.hypot(targetX - currentX, targetY - currentY) > thresholdPx;
}

/** Loaded texture bundle for an avatar role (null signals procedural fallback). */
export interface AvatarTextureSet {
  readonly idleTexture: Texture;
  readonly walkFrames: readonly Texture[];
}

const textureCache = new Map<'local' | 'remote', Promise<AvatarTextureSet | null>>();

/**
 * Loads manifest-defined idle and walk-cycle textures once via PixiJS v8
 * `Assets.load()`. Returns `null` on failure so avatars gracefully fall back
 * to procedural `Graphics` circles.
 */
export async function loadAvatarTextures(isLocal: boolean): Promise<AvatarTextureSet | null> {
  const cacheKey = isLocal ? 'local' : 'remote';
  const existing = textureCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const pending = (async (): Promise<AvatarTextureSet | null> => {
    try {
      const idleEntry = isLocal
        ? ASSETS_MANIFEST.sprites.avatarLocalIdle
        : ASSETS_MANIFEST.sprites.avatarRemoteIdle;
      const walkEntry = ASSETS_MANIFEST.sprites.avatarWalkCycle;

      const [idleTexture, walkSheet] = await Promise.all([
        Assets.load<Texture>(idleEntry.path),
        Assets.load<Texture>(walkEntry.path),
      ]);

      const frameSize =
        walkSheet.width >= WALK_FRAME_COUNT * WALK_FRAME_SIZE_PX
          ? WALK_FRAME_SIZE_PX
          : Math.max(1, Math.floor(walkSheet.width / WALK_FRAME_COUNT));
      const frameHeight = Math.max(1, Math.min(walkSheet.height, frameSize));

      const walkFrames: Texture[] = [];
      for (let i = 0; i < WALK_FRAME_COUNT; i += 1) {
        walkFrames.push(
          new Texture({
            source: walkSheet.source,
            frame: new Rectangle(i * frameSize, 0, frameSize, frameHeight),
          }),
        );
      }

      return { idleTexture, walkFrames };
    } catch {
      // Clear failed cache entry or leave null so procedural fallback stays active.
      return null;
    }
  })();

  textureCache.set(cacheKey, pending);
  return pending;
}

/** Options controlling `AvatarSprite` creation and visual styling. */
export interface AvatarSpriteOptions {
  readonly isLocal: boolean;
  readonly textures: AvatarTextureSet | null;
  readonly initialX: number;
  readonly initialY: number;
}

/**
 * Displays a local or remote avatar with manifest-driven `AnimatedSprite` walk
 * animation, procedural `Graphics` fallback, smooth exponential damping, and a
 * glowing Voice Activity Detection (VAD) ring.
 */
export class AvatarSprite {
  readonly view: Container;
  readonly isLocal: boolean;
  readonly usingFallback: boolean;

  private readonly vadRing: Graphics;
  private readonly animatedSprite: AnimatedSprite | null;
  private readonly fallbackCircle: Graphics | null;
  private readonly accentHex: string;

  private currentX: number;
  private currentY: number;
  private targetX: number;
  private targetY: number;
  private localMovedSinceTick = false;
  private smoothedVadLevel = 0;
  private destroyed = false;

  constructor(options: AvatarSpriteOptions) {
    this.isLocal = options.isLocal;
    this.currentX = options.initialX;
    this.currentY = options.initialY;
    this.targetX = options.initialX;
    this.targetY = options.initialY;
    this.accentHex = options.isLocal ? COLORS.avatarLocal.hex : COLORS.avatarRemote.hex;

    this.view = new Container();
    this.view.position.set(this.currentX, this.currentY);

    // Pre-built glowing VAD ring drawn behind the avatar sprite; updated via
    // scale/alpha properties each frame without redrawing geometry.
    this.vadRing = new Graphics();
    this.vadRing
      .circle(0, 0, PHYSICS_CONFIG.avatarRadius + 7)
      .stroke({ color: COLORS.zoneHighlight.hex, width: 3, alpha: 0.9 })
      .circle(0, 0, PHYSICS_CONFIG.avatarRadius + 4)
      .fill({ color: COLORS.zoneHighlight.hex, alpha: 0.22 });
    this.vadRing.alpha = 0;
    this.vadRing.visible = false;
    this.view.addChild(this.vadRing);

    if (options.textures && options.textures.walkFrames.length > 0) {
      this.usingFallback = false;
      this.fallbackCircle = null;

      const sprite = new AnimatedSprite([...options.textures.walkFrames]);
      sprite.anchor.set(0.5);
      sprite.width = PHYSICS_CONFIG.avatarRadius * 2;
      sprite.height = PHYSICS_CONFIG.avatarRadius * 2;
      sprite.animationSpeed = WALK_ANIMATION_SPEED;
      sprite.tint = this.accentHex;
      sprite.gotoAndStop(0);
      this.animatedSprite = sprite;
      this.view.addChild(sprite);
    } else {
      // Procedural Pixi Graphics fallback when manifest sprites fail to load.
      this.usingFallback = true;
      this.animatedSprite = null;

      const circle = new Graphics();
      circle.circle(0, 0, PHYSICS_CONFIG.avatarRadius).fill({ color: this.accentHex });
      this.fallbackCircle = circle;
      this.view.addChild(circle);
    }
  }

  /**
   * Updates the avatar tint color live (e.g. when selecting a preset in the lobby).
   */
  setTint(hex: string): void {
    if (this.destroyed) {
      return;
    }
    if (this.animatedSprite) {
      this.animatedSprite.tint = hex;
    }
    if (this.fallbackCircle) {
      this.fallbackCircle.clear();
      this.fallbackCircle.circle(0, 0, PHYSICS_CONFIG.avatarRadius).fill({ color: hex });
    }
  }

  /**
   * Returns the avatar's currently rendered X position (unit: pixels).
   */
  get x(): number {
    return this.currentX;
  }

  /**
   * Returns the avatar's currently rendered Y position (unit: pixels).
   */
  get y(): number {
    return this.currentY;
  }

  /**
   * Updates the target world position (damped smoothly for remote peers or
   * snapped when distance exceeds `TELEPORT_SNAP_DISTANCE_PX`).
   */
  setTargetPosition(x: number, y: number): void {
    const moved = Math.hypot(x - this.currentX, y - this.currentY);
    this.targetX = x;
    this.targetY = y;

    if (this.isLocal) {
      if (moved > WALK_VELOCITY_EPSILON_PX) {
        this.localMovedSinceTick = true;
      }
      this.currentX = this.targetX;
      this.currentY = this.targetY;
      this.view.position.set(this.currentX, this.currentY);
      return;
    }

    if (shouldSnapTeleport(this.currentX, this.currentY, this.targetX, this.targetY)) {
      this.currentX = this.targetX;
      this.currentY = this.targetY;
      this.view.position.set(this.currentX, this.currentY);
    }
  }

  /**
   * Advances sprite interpolation, walk-cycle animation, and VAD glow ring.
   */
  update(dtSeconds: number, vadLevel: number, isSpeaking: boolean): void {
    if (this.destroyed) {
      return;
    }

    const prevX = this.currentX;
    const prevY = this.currentY;

    if (!this.isLocal) {
      if (shouldSnapTeleport(this.currentX, this.currentY, this.targetX, this.targetY)) {
        // Snap immediately after huge deltas (e.g. returning from tab sleep).
        this.currentX = this.targetX;
        this.currentY = this.targetY;
      } else {
        const alpha = computeExponentialDampingAlpha(dtSeconds);
        this.currentX += (this.targetX - this.currentX) * alpha;
        this.currentY += (this.targetY - this.currentY) * alpha;
      }
      this.view.position.set(this.currentX, this.currentY);
    }

    const displacement = this.isLocal
      ? this.localMovedSinceTick
        ? 1
        : 0
      : Math.hypot(this.currentX - prevX, this.currentY - prevY);
    this.localMovedSinceTick = false;

    if (this.animatedSprite) {
      if (displacement > WALK_VELOCITY_EPSILON_PX) {
        if (!this.animatedSprite.playing) {
          this.animatedSprite.play();
        }
      } else if (this.animatedSprite.playing) {
        this.animatedSprite.gotoAndStop(0);
      }
    }

    // Smooth the VAD ring visually using the same frame-rate-independent decay.
    const targetGlow = isSpeaking ? Math.max(0.35, vadLevel) : 0;
    const glowAlpha = computeExponentialDampingAlpha(dtSeconds, 18);
    this.smoothedVadLevel += (targetGlow - this.smoothedVadLevel) * glowAlpha;

    if (this.smoothedVadLevel > 0.02) {
      this.vadRing.visible = true;
      this.vadRing.alpha = Math.min(1, this.smoothedVadLevel);
      const scale = 1 + this.smoothedVadLevel * 0.28;
      this.vadRing.scale.set(scale);
    } else {
      this.vadRing.visible = false;
      this.vadRing.alpha = 0;
      this.vadRing.scale.set(1);
    }
  }

  /**
   * Destroys this avatar's Pixi container and owned graphics without destroying
   * shared textures held in `textureCache`.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.vadRing.destroy();
    this.fallbackCircle?.destroy();
    this.animatedSprite?.destroy({ texture: false, textureSource: false });
    this.view.destroy({ children: false });
  }
}
