/**
 * @fileoverview Semi-3D blocky pixel-character sprite supporting 4-directional
 * facing (`south`, `north`, `east`, `west`), `idle`/`blink`/`speak`/`walk`/`sit`/`wave`
 * poses, nearest-neighbor scaling, `roundPixels`, exponential remote damping,
 * tab-sleep teleport snapping (> 250px), soft oval foot shadows, vibrant VAD
 * speaking halos, and floating crisp pixel nameplates with role icons.
 * @module @collab/web/engine/canvas/AvatarSprite
 * @see Step 2.4 — Manifest-driven sprites, exponential damping, and VAD rings
 * @see D2.1 — Crisp pixel art pipeline & color discipline
 * @see D2.3 — Original blocky Roblox-inspired pixel character sprites
 */

import { AnimatedSprite, Assets, Container, Graphics, Rectangle, Sprite, Text, Texture } from 'pixi.js';
import { ASSETS_MANIFEST } from '../../config/assets.manifest';
import { COLORS } from '../../config/colors.config';
import { PHYSICS_CONFIG } from '../../config/physics.config';
import {
  bakeBlockyAvatarTextures,
  BLOCKY_SPRITE_HEIGHT,
  BLOCKY_SPRITE_WIDTH,
  DEFAULT_LOCAL_APPEARANCE,
  DEFAULT_REMOTE_APPEARANCE,
  destroyBlockyAvatarTextures,
  type AvatarAppearance,
  type AvatarDirection,
  type AvatarPose,
  type BlockyDirectionalTextures,
} from './BlockyAvatarFactory';

/** Exponential damping stiffness constant for remote avatar smoothing (unit: inverse seconds, s^-1). */
export const AVATAR_DAMPING_LAMBDA = 14;

/** Maximum delta distance before snapping immediately instead of damping (unit: pixels). */
export const TELEPORT_SNAP_DISTANCE_PX = 250;

/** Number of frames packed horizontally in `avatar-walk-cycle.png` (unit: frames). */
const WALK_FRAME_COUNT = 4;

/** Frame width and height inside the walk-cycle sheet (unit: pixels). */
const WALK_FRAME_SIZE_PX = 32;

/** Playback speed of the legacy `AnimatedSprite` walk cycle (unit: frames per 60fps tick). */
const WALK_ANIMATION_SPEED = 0.14;

/** Minimum frame displacement treated as walking vs. idle (unit: pixels). */
const WALK_VELOCITY_EPSILON_PX = 0.25;

/** Seconds per walk-cycle toggle frame (unit: seconds). */
const BLOCKY_WALK_FRAME_S = 0.16;

/** Duration of the greeting `wave` animation (unit: seconds). */
const WAVE_DURATION_S = 1.6;

/** Pixel scale multiplier applied to the 32x40 blocky character sprite (unit: ratio). */
const BLOCKY_SCALE = 1.25;

/**
 * Computes the frame-rate-independent exponential damping factor for timestep `dt`.
 *
 * WHY: A fixed lerp moves twice as fast at 120Hz vs. 60Hz. Exponential damping
 * `1 - Math.exp(-lambda * dt)` maintains identical speed across refresh rates.
 */
export function computeExponentialDampingAlpha(
  dtSeconds: number,
  lambda: number = AVATAR_DAMPING_LAMBDA,
): number {
  const safeDt = Math.max(0, dtSeconds);
  return 1 - Math.exp(-lambda * safeDt);
}

/**
 * Returns `true` when delta exceeds `TELEPORT_SNAP_DISTANCE_PX` (e.g. tab sleep return).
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
 * Loads manifest-defined idle and walk-cycle PNGs once via PixiJS v8
 * `Assets.load()`, forcing `scaleMode = 'nearest'` for razor-sharp pixels.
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

      // WHY (D2.1): Disable bilinear blur on loaded pixel-art avatar PNGs.
      idleTexture.source.scaleMode = 'nearest';
      walkSheet.source.scaleMode = 'nearest';

      const frameSize =
        walkSheet.width >= WALK_FRAME_COUNT * WALK_FRAME_SIZE_PX
          ? WALK_FRAME_SIZE_PX
          : Math.max(1, Math.floor(walkSheet.width / WALK_FRAME_COUNT));
      const frameHeight = Math.max(1, Math.min(walkSheet.height, frameSize));

      const walkFrames: Texture[] = [];
      for (let i = 0; i < WALK_FRAME_COUNT; i += 1) {
        const frameTex = new Texture({
          source: walkSheet.source,
          frame: new Rectangle(i * frameSize, 0, frameSize, frameHeight),
        });
        frameTex.source.scaleMode = 'nearest';
        walkFrames.push(frameTex);
      }

      return { idleTexture, walkFrames };
    } catch {
      return null;
    }
  })();

  textureCache.set(cacheKey, pending);
  return pending;
}

/** Optional metadata rendered inside the floating pixel nameplate pill. */
export interface AvatarNameplateMeta {
  readonly displayName: string;
  readonly isOwner?: boolean | undefined;
  readonly isMuted?: boolean | undefined;
  readonly inVideoCall?: boolean | undefined;
  readonly roleBadgeName?: string | undefined;
  readonly roleBadgeColor?: string | undefined;
}

/** Options controlling `AvatarSprite` creation and visual styling. */
export interface AvatarSpriteOptions {
  readonly isLocal: boolean;
  readonly textures: AvatarTextureSet | null;
  readonly initialX: number;
  readonly initialY: number;
  readonly appearance?: AvatarAppearance | undefined;
  readonly meta?: AvatarNameplateMeta | undefined;
}

/**
 * Displays a chunky semi-3D pixel character with separate body (`view`),
 * ground shadow (`shadowView`), and floating nameplate (`hudView`) layers so
 * depth sorting and readability remain crisp around tall walls and desks.
 */
export class AvatarSprite {
  readonly view: Container;
  readonly shadowView: Graphics;
  readonly hudView: Container;
  readonly isLocal: boolean;
  readonly usingFallback: boolean;

  private readonly vadRing: Graphics;
  private readonly blockySprite: Sprite | null;
  private readonly animatedSprite: AnimatedSprite | null;
  private readonly fallbackCircle: Graphics | null;
  private readonly nameplateBg: Graphics;
  private readonly nameplateText: Text;
  private readonly roleBadgeBg: Graphics;
  private readonly roleBadgeText: Text;
  private readonly roleDot: Graphics;

  private blockyTextures: BlockyDirectionalTextures | null = null;
  private appearance: AvatarAppearance;
  private direction: AvatarDirection = 'south';
  private isSeated = false;
  private waveTimerS = 0;
  private walkAnimTimerS = 0;
  private walkToggle = false;
  private blinkTimerS = 2.5 + Math.random() * 2.5;
  private isBlinking = false;
  private blinkDurationS = 0;

  private currentX: number;
  private currentY: number;
  private targetX: number;
  private targetY: number;
  private localMovedSinceTick = false;
  private localMoveDx = 0;
  private localMoveDy = 0;
  private smoothedVadLevel = 0;
  private destroyed = false;
  private lastMetaKey = '';

  constructor(options: AvatarSpriteOptions) {
    this.isLocal = options.isLocal;
    this.currentX = options.initialX;
    this.currentY = options.initialY;
    this.targetX = options.initialX;
    this.targetY = options.initialY;
    this.appearance = options.appearance ?? (options.isLocal ? DEFAULT_LOCAL_APPEARANCE : DEFAULT_REMOTE_APPEARANCE);

    this.view = new Container();
    this.view.position.set(Math.round(this.currentX), Math.round(this.currentY));
    this.view.zIndex = this.currentY + PHYSICS_CONFIG.avatarRadius;

    // Ground oval pixel shadow rendered on `ShadowLayer` under feet & props.
    this.shadowView = new Graphics();
    this.shadowView
      .ellipse(0, 12, 13, 5)
      .fill({ color: COLORS.shadowInk.hex, alpha: 0.36 });
    this.shadowView.position.set(Math.round(this.currentX), Math.round(this.currentY));

    // Vibrant animated floor halo ring under speaking avatars.
    this.vadRing = new Graphics();
    this.vadRing
      .ellipse(0, 11, PHYSICS_CONFIG.avatarRadius + 7, 10)
      .stroke({ color: COLORS.zoneHighlight.hex, width: 3, alpha: 0.92 })
      .ellipse(0, 11, PHYSICS_CONFIG.avatarRadius + 4, 8)
      .fill({ color: COLORS.zoneHighlight.hex, alpha: 0.24 });
    this.vadRing.alpha = 0;
    this.vadRing.visible = false;
    this.view.addChild(this.vadRing);

    const canBakeCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';

    if (canBakeCanvas) {
      this.usingFallback = false;
      this.blockyTextures = bakeBlockyAvatarTextures(this.appearance);
      const sprite = new Sprite(this.blockyTextures.south.idle);
      sprite.anchor.set(0.5, 0.9);
      sprite.scale.set(BLOCKY_SCALE);
      sprite.roundPixels = true;
      sprite.position.set(0, 14);
      this.blockySprite = sprite;
      this.animatedSprite = null;
      this.fallbackCircle = null;
      this.view.addChild(sprite);
    } else if (options.textures && options.textures.walkFrames.length > 0) {
      this.usingFallback = false;
      this.blockySprite = null;
      this.fallbackCircle = null;

      const sprite = new AnimatedSprite([...options.textures.walkFrames]);
      sprite.anchor.set(0.5);
      sprite.width = PHYSICS_CONFIG.avatarRadius * 2;
      sprite.height = PHYSICS_CONFIG.avatarRadius * 2;
      sprite.roundPixels = true;
      sprite.animationSpeed = WALK_ANIMATION_SPEED;
      sprite.tint = this.appearance.shirtColor;
      sprite.gotoAndStop(0);
      this.animatedSprite = sprite;
      this.view.addChild(sprite);
    } else {
      // Procedural Pixi Graphics fallback (e.g. headless Node unit tests).
      this.usingFallback = true;
      this.blockySprite = null;
      this.animatedSprite = null;

      const circle = new Graphics();
      circle.circle(0, 0, PHYSICS_CONFIG.avatarRadius).fill({ color: this.appearance.shirtColor });
      this.fallbackCircle = circle;
      this.view.addChild(circle);
    }

    // Crisp pixel nameplate pill rendered on `WorldHudLayer` above tall walls.
    this.hudView = new Container();
    this.hudView.position.set(Math.round(this.currentX), Math.round(this.currentY));

    this.nameplateBg = new Graphics();
    this.roleBadgeBg = new Graphics();
    this.roleBadgeText = new Text({
      text: '',
      style: {
        fill: COLORS.uiPanel.hex,
        fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
        fontSize: 8,
        fontWeight: '700',
      },
    });
    this.roleBadgeText.anchor.set(0.5, 0.5);
    this.roleDot = new Graphics();
    this.nameplateText = new Text({
      text: '',
      style: {
        fill: COLORS.uiText.hex,
        fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
        fontSize: 10,
        fontWeight: '700',
      },
    });
    this.nameplateText.anchor.set(0.5, 0.5);
    this.nameplateText.position.set(0, -40);
    this.hudView.addChild(
      this.nameplateBg,
      this.roleDot,
      this.nameplateText,
      this.roleBadgeBg,
      this.roleBadgeText,
    );
    this.setMeta(
      options.meta ?? {
        displayName: options.isLocal ? 'You' : 'Peer',
      },
    );
  }

  /**
   * Re-bakes the blocky character textures when appearance customization changes.
   */
  setAppearance(next: AvatarAppearance): void {
    if (this.destroyed) return;
    const same =
      this.appearance.skinTone === next.skinTone &&
      this.appearance.shirtColor === next.shirtColor &&
      this.appearance.pantsColor === next.pantsColor &&
      this.appearance.hairColor === next.hairColor &&
      this.appearance.hairStyle === next.hairStyle &&
      this.appearance.accessory === next.accessory;
    if (same) return;

    this.appearance = next;
    if (this.blockySprite) {
      const old = this.blockyTextures;
      this.blockyTextures = bakeBlockyAvatarTextures(next);
      this.blockySprite.texture = this.blockyTextures[this.direction].idle;
      if (old) {
        destroyBlockyAvatarTextures(old);
      }
    } else if (this.animatedSprite) {
      this.animatedSprite.tint = next.shirtColor;
    } else if (this.fallbackCircle) {
      this.fallbackCircle.clear();
      this.fallbackCircle.circle(0, 0, PHYSICS_CONFIG.avatarRadius).fill({ color: next.shirtColor });
    }
  }

  /**
   * Updates shirt color tint live (preserves Lobby preset color API).
   */
  setTint(hex: string): void {
    if (this.destroyed) return;
    this.setAppearance({ ...this.appearance, shirtColor: hex });
  }

  setSeated(seated: boolean): void {
    this.isSeated = seated;
    if (seated) {
      this.direction = 'south';
    }
  }

  setDirection(dir: AvatarDirection): void {
    this.direction = dir;
  }

  triggerWave(): void {
    this.waveTimerS = WAVE_DURATION_S;
  }

  /**
   * Updates the crisp pixel nameplate pill with a separate color-coded role tag
   * pill above the name (plus owner crown, muted mic-off badge, in-video dot).
   */
  setMeta(meta: AvatarNameplateMeta): void {
    const key = `${meta.displayName}|${meta.isOwner ? 1 : 0}|${meta.isMuted ? 1 : 0}|${meta.inVideoCall ? 1 : 0}|${meta.roleBadgeName ?? ''}|${meta.roleBadgeColor ?? ''}`;
    if (key === this.lastMetaKey || this.destroyed) return;
    this.lastMetaKey = key;

    const prefix = meta.isOwner ? '★ ' : '';
    const suffix = meta.isMuted ? ' [M]' : '';
    const label = `${prefix}${meta.displayName}${suffix}`;
    this.nameplateText.text = label;

    const hasDot = Boolean(meta.inVideoCall);
    const textW = Math.max(28, label.length * 6.4);
    const pillW = Math.ceil(textW + (hasDot ? 18 : 10));
    const pillH = 16;
    const pillY = -48;

    this.nameplateBg.clear();
    this.nameplateBg
      .roundRect(-pillW / 2 - 1, pillY - 1, pillW + 2, pillH + 2, 4)
      .fill({ color: COLORS.wallOutline.hex, alpha: 0.92 })
      .roundRect(-pillW / 2, pillY, pillW, pillH, 3)
      .fill({ color: COLORS.uiPanel.hex, alpha: 0.88 });

    this.roleDot.clear();
    if (hasDot) {
      this.roleDot
        .circle(-pillW / 2 + 7, pillY + pillH / 2, 3)
        .fill({ color: COLORS.zoneHighlight.hex });
      this.nameplateText.position.set(4, pillY + pillH / 2);
    } else {
      this.nameplateText.position.set(0, pillY + pillH / 2);
    }

    this.roleBadgeBg.clear();
    if (meta.roleBadgeName) {
      const badgeLabel = meta.roleBadgeName.toUpperCase();
      this.roleBadgeText.text = badgeLabel;
      this.roleBadgeText.visible = true;
      const bw = Math.max(26, Math.ceil(badgeLabel.length * 5.6 + 8));
      const bh = 12;
      const by = pillY - bh - 3;
      this.roleBadgeBg
        .roundRect(-bw / 2 - 1, by - 1, bw + 2, bh + 2, 3)
        .fill({ color: COLORS.wallOutline.hex, alpha: 0.95 })
        .roundRect(-bw / 2, by, bw, bh, 2)
        .fill({ color: meta.roleBadgeColor ?? COLORS.avatarRemote.hex, alpha: 0.96 });
      this.roleBadgeText.position.set(0, by + bh / 2);
    } else {
      this.roleBadgeText.visible = false;
    }
  }

  get x(): number {
    return this.currentX;
  }

  get y(): number {
    return this.currentY;
  }

  setTargetPosition(x: number, y: number): void {
    const dx = x - this.currentX;
    const dy = y - this.currentY;
    const moved = Math.hypot(dx, dy);
    this.targetX = x;
    this.targetY = y;

    if (this.isLocal) {
      if (moved > WALK_VELOCITY_EPSILON_PX) {
        this.localMovedSinceTick = true;
        this.localMoveDx = dx;
        this.localMoveDy = dy;
      }
      this.currentX = this.targetX;
      this.currentY = this.targetY;
      this.syncTransforms();
      return;
    }

    if (shouldSnapTeleport(this.currentX, this.currentY, this.targetX, this.targetY)) {
      this.currentX = this.targetX;
      this.currentY = this.targetY;
      this.syncTransforms();
    }
  }

  private syncTransforms(): void {
    const rx = Math.round(this.currentX);
    const ry = Math.round(this.currentY);
    this.view.position.set(rx, ry);
    this.shadowView.position.set(rx, ry);
    this.hudView.position.set(rx, ry);
    // Strict footY sorting so avatars walk behind tall desks/north walls and in front of south walls.
    this.view.zIndex = this.currentY + PHYSICS_CONFIG.avatarRadius;
  }

  private updateDirectionFromDelta(dx: number, dy: number): void {
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) return;
    if (Math.abs(dx) >= Math.abs(dy)) {
      this.direction = dx > 0 ? 'east' : 'west';
    } else {
      this.direction = dy > 0 ? 'south' : 'north';
    }
  }

  update(dtSeconds: number, vadLevel: number, isSpeaking: boolean, reducedMotion = false): void {
    if (this.destroyed) return;

    const prevX = this.currentX;
    const prevY = this.currentY;

    if (!this.isLocal) {
      if (shouldSnapTeleport(this.currentX, this.currentY, this.targetX, this.targetY)) {
        this.currentX = this.targetX;
        this.currentY = this.targetY;
      } else {
        const alpha = computeExponentialDampingAlpha(dtSeconds);
        this.currentX += (this.targetX - this.currentX) * alpha;
        this.currentY += (this.targetY - this.currentY) * alpha;
      }
      this.syncTransforms();
    }

    const dx = this.isLocal ? this.localMoveDx : this.currentX - prevX;
    const dy = this.isLocal ? this.localMoveDy : this.currentY - prevY;
    const displacement = this.isLocal
      ? this.localMovedSinceTick
        ? 1
        : 0
      : Math.hypot(dx, dy);
    const isMoving = displacement > WALK_VELOCITY_EPSILON_PX;
    if (isMoving) {
      this.updateDirectionFromDelta(dx, dy);
    }
    this.localMovedSinceTick = false;
    this.localMoveDx = 0;
    this.localMoveDy = 0;

    if (this.waveTimerS > 0) {
      this.waveTimerS = Math.max(0, this.waveTimerS - dtSeconds);
    }

    // Periodic blink timer
    if (this.isBlinking) {
      this.blinkDurationS -= dtSeconds;
      if (this.blinkDurationS <= 0) {
        this.isBlinking = false;
        this.blinkTimerS = 3.2 + Math.random() * 2.4;
      }
    } else {
      this.blinkTimerS -= dtSeconds;
      if (this.blinkTimerS <= 0) {
        this.isBlinking = true;
        this.blinkDurationS = 0.14;
      }
    }

    if (this.blockySprite && this.blockyTextures) {
      let pose: AvatarPose = 'idle';
      if (this.waveTimerS > 0) {
        pose = 'wave';
      } else if (this.isSeated) {
        pose = isSpeaking ? 'speak' : this.isBlinking ? 'blink' : 'sit';
      } else if (isMoving) {
        this.walkAnimTimerS += dtSeconds;
        if (this.walkAnimTimerS >= BLOCKY_WALK_FRAME_S) {
          this.walkAnimTimerS = 0;
          this.walkToggle = !this.walkToggle;
        }
        pose = this.walkToggle ? 'walk1' : 'walk2';
      } else if (isSpeaking) {
        pose = 'speak';
      } else if (this.isBlinking) {
        pose = 'blink';
      }
      this.blockySprite.texture = this.blockyTextures[this.direction][pose];
    } else if (this.animatedSprite) {
      if (isMoving) {
        if (!this.animatedSprite.playing) {
          this.animatedSprite.play();
        }
      } else if (this.animatedSprite.playing) {
        this.animatedSprite.gotoAndStop(0);
      }
    }

    // Smooth the VAD floor halo ring using frame-rate-independent decay.
    const targetGlow = isSpeaking ? Math.max(0.4, vadLevel) : 0;
    const glowAlpha = computeExponentialDampingAlpha(dtSeconds, 18);
    this.smoothedVadLevel += (targetGlow - this.smoothedVadLevel) * glowAlpha;

    if (this.smoothedVadLevel > 0.02) {
      this.vadRing.visible = true;
      this.vadRing.alpha = Math.min(1, this.smoothedVadLevel);
      const scale = reducedMotion ? 1.05 : 1 + this.smoothedVadLevel * 0.25;
      this.vadRing.scale.set(scale);
    } else {
      this.vadRing.visible = false;
      this.vadRing.alpha = 0;
      this.vadRing.scale.set(1);
    }
  }

  setRenderable(visible: boolean): void {
    this.view.renderable = visible;
    this.shadowView.renderable = visible;
    this.hudView.renderable = visible;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.vadRing.destroy();
    this.shadowView.destroy();
    this.nameplateBg.destroy();
    this.roleDot.destroy();
    this.nameplateText.destroy();
    this.fallbackCircle?.destroy();
    this.blockySprite?.destroy({ texture: false, textureSource: false });
    this.animatedSprite?.destroy({ texture: false, textureSource: false });
    if (this.blockyTextures) {
      destroyBlockyAvatarTextures(this.blockyTextures);
      this.blockyTextures = null;
    }
    this.hudView.destroy({ children: false });
    this.view.destroy({ children: false });
  }
}
