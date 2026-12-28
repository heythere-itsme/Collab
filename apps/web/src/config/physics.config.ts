/**
 * @fileoverview Core physics and spatial-audio simulation constants for the
 * canvas client. Every constant declares its physical or acoustic unit inline.
 * @module @collab/web/config/physics
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

/**
 * Immutable physics and spatial-audio configuration values.
 */
export const PHYSICS_CONFIG = {
  /** Collision and render radius of a participant avatar (unit: pixels). */
  avatarRadius: 16,
  /** Maximum linear movement speed of an avatar (unit: pixels per second). */
  movementSpeed: 180,
  /** Fixed simulation and network broadcast tick rate (unit: Hz, ticks per second). */
  tickRateHz: 20,
  /** Maximum distance for spatial audio attenuation before silence/clamp (unit: pixels). */
  maxDistance: 640,
  /** Reference distance at which spatial audio plays at full nominal volume (unit: pixels). */
  refDistance: 96,
  /** Attenuation rolloff steepness for the spatial audio distance model (unit: dimensionless ratio). */
  rolloffFactor: 1.5,
} as const;

/** Derived fixed simulation timestep duration (unit: milliseconds per tick). */
export const TICK_INTERVAL_MS = 1000 / PHYSICS_CONFIG.tickRateHz;

/** Readonly type describing the physics configuration object. */
export type PhysicsConfig = typeof PHYSICS_CONFIG;
