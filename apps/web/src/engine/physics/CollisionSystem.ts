/**
 * @fileoverview Axis-aligned bounding box (AABB) collision resolver with
 * independent X/Y split-axis resolution for smooth wall sliding, dynamic
 * private-room `doorCollider` blocking, walkability checks, and guaranteed
 * collision-free spawn placement.
 * @module @collab/web/engine/physics/CollisionSystem
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 * @see F1.1 — Expanded multi-room map topology & zone metadata
 * @see F1.2 — Invite-only private rooms with strict doorCollider access control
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
 * against static walls plus dynamically toggled locked-room `doorCollider`s.
 */
export class CollisionSystem {
  private readonly walls: readonly WorldRect[];
  private lockedDoors: readonly WorldRect[] = [];
  private readonly worldWidthPx: number;
  private readonly worldHeightPx: number;

  constructor(walls: readonly WorldRect[], worldWidthPx: number, worldHeightPx: number) {
    this.walls = walls;
    this.worldWidthPx = worldWidthPx;
    this.worldHeightPx = worldHeightPx;
  }

  /**
   * Updates the active locked `doorCollider` rectangles enforced on the local
   * avatar (unlocked rooms or rooms where the user is owner/invited are omitted).
   */
  setLockedDoors(doors: readonly WorldRect[]): void {
    // WHY: Separating dynamic door colliders from static walls lets invited
    // peers and owners walk straight into locked private vaults while blocking
    // uninvited peers client-side (backed authoritatively by the server).
    this.lockedDoors = doors;
  }

  /**
   * Checks whether an avatar box centered at `(x, y)` intersects any wall,
   * locked door collider, or extends outside the map boundaries.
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

    for (const door of this.lockedDoors) {
      if (overlapsRect(x, y, halfExtent, door)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Convenience alias verifying whether `point` is walkable for deep-link spawns.
   */
  isWalkable(point: WorldPoint2D, halfExtent: number = PHYSICS_CONFIG.avatarRadius): boolean {
    return !this.intersectsWall(point.x, point.y, halfExtent);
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
    return this.resolveMoveWithDetails(currentX, currentY, deltaX, deltaY, halfExtent).position;
  }

  /**
   * Same split-axis AABB solver as `resolveMove`, also returning the first
   * locked `doorCollider` that blocked movement so approaching a closed pod
   * door can open the passcode gate dialog instantaneously (0ms lag).
   */
  resolveMoveWithDetails(
    currentX: number,
    currentY: number,
    deltaX: number,
    deltaY: number,
    halfExtent: number = PHYSICS_CONFIG.avatarRadius,
  ): { readonly position: WorldPoint2D; readonly blockedDoor: WorldRect | null } {
    const maxW = Math.max(halfExtent, this.worldWidthPx - halfExtent);
    const maxH = Math.max(halfExtent, this.worldHeightPx - halfExtent);
    let blockedDoor: WorldRect | null = null;

    // Split-axis wall sliding with swept substepping:
    // Testing X before Y lets diagonal movement slide smoothly along walls.
    // Substepping each axis by at most `halfExtent` prevents fast moves or
    // lag-spike deltas from tunneling straight past thin 32px walls or locked
    // private-room doorColliders.
    const resolveSweptAxis = (
      startX: number,
      startY: number,
      delta: number,
      axis: 'x' | 'y',
    ): number => {
      const boundMax = axis === 'x' ? maxW : maxH;
      const start = axis === 'x' ? startX : startY;
      if (delta === 0) {
        return Math.min(Math.max(start, halfExtent), boundMax);
      }

      const maxStep = Math.max(1, halfExtent);
      const steps = Math.max(1, Math.ceil(Math.abs(delta) / maxStep));
      const stepDelta = delta / steps;
      let pos = Math.min(Math.max(start, halfExtent), boundMax);

      for (let i = 0; i < steps; i += 1) {
        const rawTarget = i === steps - 1 ? start + delta : start + stepDelta * (i + 1);
        const target = Math.min(Math.max(rawTarget, halfExtent), boundMax);
        let resolved = target;
        const collide = (rect: WorldRect, isDoor: boolean): void => {
          const checkX = axis === 'x' ? resolved : startX;
          const checkY = axis === 'y' ? resolved : startY;
          if (overlapsRect(checkX, checkY, halfExtent, rect)) {
            if (isDoor && !blockedDoor) {
              blockedDoor = rect;
            }
            if (axis === 'x') {
              resolved =
                delta > 0
                  ? Math.min(resolved, rect.x - halfExtent)
                  : Math.max(resolved, rect.x + rect.width + halfExtent);
            } else {
              resolved =
                delta > 0
                  ? Math.min(resolved, rect.y - halfExtent)
                  : Math.max(resolved, rect.y + rect.height + halfExtent);
            }
          }
        };
        for (const wall of this.walls) collide(wall, false);
        for (const door of this.lockedDoors) collide(door, true);
        pos = resolved;
        if (Math.abs(pos - target) > 1e-6) {
          break;
        }
      }

      return pos;
    };

    const nextX = resolveSweptAxis(currentX, currentY, deltaX, 'x');
    const nextY = resolveSweptAxis(nextX, currentY, deltaY, 'y');

    return { position: { x: nextX, y: nextY }, blockedDoor };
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
