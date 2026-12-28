/**
 * @fileoverview 2D Liang-Barsky / slab line-segment vs. AABB intersection test
 * used to determine whether walls occlude audio line-of-sight between two
 * avatars. Includes parallel-ray handling and zero-length segment guards.
 * @module @collab/web/engine/physics/RaycastOcclusion
 * @see Step 2.3 — 2D raycast wall occlusion with BiquadFilterNode
 */

import type { WorldPoint2D, WorldRect } from './TiledMapParser';

/** Epsilon threshold treating tiny ray components as zero/parallel (unit: pixels). */
const RAY_EPSILON = 1e-6;

/**
 * Tests whether the finite 2D line segment from `start` to `end` intersects an
 * axis-aligned bounding box `rect` using the Liang-Barsky slab method.
 */
export function segmentIntersectsAABB(
  start: WorldPoint2D,
  end: WorldPoint2D,
  rect: WorldRect,
): boolean {
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  // Zero-length ray guard:
  // When two avatars occupy identical (or near-identical) coordinates, `dx` and
  // `dy` are both ~0. Returning `false` immediately prevents divide-by-zero /
  // `NaN` propagation and treats co-located speakers as completely unobstructed.
  if (Math.abs(dx) < RAY_EPSILON && Math.abs(dy) < RAY_EPSILON) {
    return false;
  }

  // Liang-Barsky / slab method:
  // Parameterize the segment as P(t) = start + t * (end - start) for t in [0, 1].
  // Track the tightest overlapping parameter interval [tMin, tMax] across both
  // the X slab [rect.x, rect.x + rect.width] and Y slab [rect.y, rect.y + rect.height].
  let tMin = 0;
  let tMax = 1;

  // X-axis slab intersection test.
  if (Math.abs(dx) < RAY_EPSILON) {
    // Ray is parallel to vertical wall edges; miss unless start.x sits inside X slab.
    if (start.x < rect.x || start.x > rect.x + rect.width) {
      return false;
    }
  } else {
    const invDx = 1 / dx;
    let t1 = (rect.x - start.x) * invDx;
    let t2 = (rect.x + rect.width - start.x) * invDx;
    // Ensure t1 is the entry parameter and t2 is the exit parameter when moving left.
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) {
      return false;
    }
  }

  // Y-axis slab intersection test.
  if (Math.abs(dy) < RAY_EPSILON) {
    // Ray is parallel to horizontal wall edges; miss unless start.y sits inside Y slab.
    if (start.y < rect.y || start.y > rect.y + rect.height) {
      return false;
    }
  } else {
    const invDy = 1 / dy;
    let t1 = (rect.y - start.y) * invDy;
    let t2 = (rect.y + rect.height - start.y) * invDy;
    // Ensure t1 is the entry parameter and t2 is the exit parameter when moving up.
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) {
      return false;
    }
  }

  // Non-empty intersection interval inside [0, 1] confirms the segment hits the wall.
  return tMax >= tMin && tMax >= 0 && tMin <= 1;
}

/**
 * Returns `true` if any wall AABB intersects the direct line of sight between
 * `listenerPos` and `peerPos`. Exits early on the first blocking wall.
 */
export function isLineOfSightOccluded(
  listenerPos: WorldPoint2D,
  peerPos: WorldPoint2D,
  walls: readonly WorldRect[],
): boolean {
  if (walls.length === 0) {
    return false;
  }

  const dx = peerPos.x - listenerPos.x;
  const dy = peerPos.y - listenerPos.y;
  if (Math.abs(dx) < RAY_EPSILON && Math.abs(dy) < RAY_EPSILON) {
    return false;
  }

  for (const wall of walls) {
    if (segmentIntersectsAABB(listenerPos, peerPos, wall)) {
      return true;
    }
  }

  return false;
}
