/**
 * @fileoverview Axis-aligned bounding box (AABB) collision resolver with
 * independent X/Y split-axis resolution for smooth wall sliding and guaranteed
 * collision-free spawn placement.
 * @module @collab/web/engine/physics/CollisionSystem
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 */

import { PHYSICS_CONFIG } from '../../config/physics.config';
import type { WorldPoint2D, WorldRect } from './TiledMapParser';

/** Search step used when locating a safe fallback spawn point (unit: pixels). */
const SPAWN_SEARCH_STEP_PX = PHYSICS_CONFIG.avatarRadius * 2;

/**
 * Returns true if an avatar box centered at `(cx, cy)` with `halfExtent`
 * strictly overlaps `rect` (touching flush on an edge does not count as overlap).
 */
function overlapsRect(cx: number, cy: number, halfExtent: number, rect: WorldRect): boolean {
  const minX = cx - halfExtent;
  const maxX = cx + halfExtent;
  const minY = cy - halfExtent;
  const maxY = cy + halfExtent;

  return (
    maxX > rect.x &&
    minX < rect.x + rect.width &&
    maxY > rect.y &&
    minY < rect.y + rect.height
  );
}

/**
 * Performs AABB collision checks and split-axis wall-sliding movement resolution
 * against a static list of wall rectangles within bounded world dimensions.
 */
export class CollisionSystem {
  private readonly walls: readonly WorldRect[];
  private readonly worldWidthPx: number;
  private readonly worldHeightPx: number;

  constructor(walls: readonly WorldRect[], worldWidthPx: number, worldHeightPx: number) {
    this.walls = walls;
    this.worldWidthPx = worldWidthPx;
    this.worldHeightPx = worldHeightPx;
  }

  /**
   * Checks whether an avatar box centered at `(x, y)` intersects any wall or
   * extends outside the map boundaries.
   */
  intersectsWall(
    x: number,
    y: number,
    halfExtent: number = PHYSICS_CONFIG.avatarRadius,
  ): boolean {
    if (
      x - halfExtent < 0 ||
      x + halfExtent > this.worldWidthPx ||
      y - halfExtent < 0 ||
      y + halfExtent > this.worldHeightPx
    ) {
      return true;
    }

    for (const wall of this.walls) {
      if (overlapsRect(x, y, halfExtent, wall)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Resolves a proposed displacement `(deltaX, deltaY)` starting from
   * `(currentX, currentY)` using independent X-then-Y split-axis AABB checks.
   */
  resolveMove(
    currentX: number,
    currentY: number,
    deltaX: number,
    deltaY: number,
    halfExtent: number = PHYSICS_CONFIG.avatarRadius,
  ): WorldPoint2D {
    const maxW = Math.max(halfExtent, this.worldWidthPx - halfExtent);
    const maxH = Math.max(halfExtent, this.worldHeightPx - halfExtent);

    // Split-axis wall sliding (Step 1: X axis independently):
    // Testing horizontal movement before vertical movement isolates collisions
    // per axis. When walking diagonally into a vertical wall, only X is snapped
    // flush to the wall face so the subsequent Y step continues sliding smoothly
    // instead of halting the entire movement vector.
    let nextX = Math.min(Math.max(currentX + deltaX, halfExtent), maxW);
    if (deltaX !== 0) {
      for (const wall of this.walls) {
        if (overlapsRect(nextX, currentY, halfExtent, wall)) {
          if (deltaX > 0) {
            nextX = Math.min(nextX, wall.x - halfExtent);
          } else {
            nextX = Math.max(nextX, wall.x + wall.width + halfExtent);
          }
        }
      }
    }

    // Split-axis wall sliding (Step 2: Y axis independently using resolved `nextX`):
    // Testing Y with the already-resolved `nextX` guarantees diagonal movement
    // slides freely along horizontal walls and never tunnels into wall corners.
    let nextY = Math.min(Math.max(currentY + deltaY, halfExtent), maxH);
    if (deltaY !== 0) {
      for (const wall of this.walls) {
        if (overlapsRect(nextX, nextY, halfExtent, wall)) {
          if (deltaY > 0) {
            nextY = Math.min(nextY, wall.y - halfExtent);
          } else {
            nextY = Math.max(nextY, wall.y + wall.height + halfExtent);
          }
        }
      }
    }

    return { x: nextX, y: nextY };
  }

  /**
   * Returns `preferred` when clear of all walls; otherwise searches outward in
   * expanding square rings to guarantee the spawn point never intersects a wall.
   */
  findSafeSpawn(
    preferred: WorldPoint2D,
    halfExtent: number = PHYSICS_CONFIG.avatarRadius,
  ): WorldPoint2D {
    const clampedX = Math.min(
      Math.max(preferred.x, halfExtent),
      Math.max(halfExtent, this.worldWidthPx - halfExtent),
    );
    const clampedY = Math.min(
      Math.max(preferred.y, halfExtent),
      Math.max(halfExtent, this.worldHeightPx - halfExtent),
    );

    if (!this.intersectsWall(clampedX, clampedY, halfExtent)) {
      return { x: clampedX, y: clampedY };
    }

    const maxRings = Math.ceil(
      Math.max(this.worldWidthPx, this.worldHeightPx) / SPAWN_SEARCH_STEP_PX,
    );

    for (let ring = 1; ring <= maxRings; ring += 1) {
      const offset = ring * SPAWN_SEARCH_STEP_PX;
      for (let gx = -ring; gx <= ring; gx += 1) {
        for (let gy = -ring; gy <= ring; gy += 1) {
          if (Math.abs(gx) !== ring && Math.abs(gy) !== ring) {
            continue;
          }
          const candidateX = clampedX + gx * SPAWN_SEARCH_STEP_PX;
          const candidateY = clampedY + gy * SPAWN_SEARCH_STEP_PX;
          if (!this.intersectsWall(candidateX, candidateY, halfExtent)) {
            return { x: candidateX, y: candidateY };
          }
        }
      }
      if (offset > Math.max(this.worldWidthPx, this.worldHeightPx)) {
        break;
      }
    }

    throw new Error('Unable to locate a collision-free spawn point inside the floorplan.');
  }
}
