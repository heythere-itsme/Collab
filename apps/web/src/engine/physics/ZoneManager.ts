/**
 * @fileoverview Private-zone containment tracker using ray-casting
 * point-in-polygon detection with spatial boundary hysteresis and temporal
 * exit debounce to prevent audio flickering on zone edges. Supports F1.1
 * typed zone kinds (`open`, `private_invite`, `video_call`).
 * @module @collab/web/engine/physics/ZoneManager
 * @see Step 2.2 — Tiled JSON parser, AABB wall-sliding collisions, and private zones
 * @see F1.1 — Expanded multi-room map topology & zone metadata
 * @see F1.2 — Invite-only private rooms with strict acoustic isolation
 * @see P1.1 — Legacy vault ID migration to compact private pods
 */

import { normalizeZoneId, type ZoneKind } from '@collab/shared';
import type { PrivateZone, WorldPoint2D, WorldRect } from './TiledMapParser';

/** Spatial margin outside a polygon edge before an occupant is treated as leaving (unit: pixels). */
export const DEFAULT_ZONE_HYSTERESIS_PX = 8;

/** Stability delay required before committing a zone exit or switch (unit: milliseconds). */
export const DEFAULT_ZONE_DEBOUNCE_MS = 180;

/** Configuration options for `ZoneManager`. */
export interface ZoneManagerOptions {
  readonly hysteresisPx?: number | undefined;
  readonly debounceMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

interface EntityZoneState {
  activeZoneName: string | null;
  pendingZoneName: string | null;
  pendingSinceMs: number;
}

/**
 * Computes the shortest distance from point `p` to line segment `ab`.
 */
function pointToSegmentDistance(p: WorldPoint2D, a: WorldPoint2D, b: WorldPoint2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;

  if (lengthSq === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }

  const t = Math.min(Math.max(((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq, 0), 1);
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/**
 * Computes the minimum Euclidean distance from `point` to any edge of `polygon`.
 */
export function distanceToPolygonBoundary(
  point: WorldPoint2D,
  polygon: readonly WorldPoint2D[],
): number {
  let minDistance = Number.POSITIVE_INFINITY;
  const count = polygon.length;

  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const a = polygon[j];
    const b = polygon[i];
    if (!a || !b) continue;
    const d = pointToSegmentDistance(point, a, b);
    if (d < minDistance) {
      minDistance = d;
    }
  }

  return minDistance;
}

function isInsideBounds(point: WorldPoint2D, bounds: WorldRect, margin: number): boolean {
  return (
    point.x >= bounds.x - margin &&
    point.x <= bounds.x + bounds.width + margin &&
    point.y >= bounds.y - margin &&
    point.y <= bounds.y + bounds.height + margin
  );
}

/**
 * Tests whether `point` lies inside `polygon` using the even-odd ray-casting
 * algorithm (casting a horizontal ray from `point` toward `+Infinity`).
 */
export function isPointInPolygon(point: WorldPoint2D, polygon: readonly WorldPoint2D[]): boolean {
  const count = polygon.length;
  if (count < 3) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const vi = polygon[i];
    const vj = polygon[j];
    if (!vi || !vj) continue;

    // Ray-casting equation (even-odd rule):
    // For each polygon edge `(vi -> vj)`, test whether the horizontal ray
    // `y = point.y` straddles the edge's vertical span with half-open logic
    // to prevent double-counting shared vertices and skip horizontal edges.
    const straddlesY = (vi.y > point.y) !== (vj.y > point.y);
    if (!straddlesY) {
      continue;
    }

    const intersectionX = vi.x + ((point.y - vi.y) * (vj.x - vi.x)) / (vj.y - vi.y);
    if (point.x < intersectionX) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Tracks private-zone membership for the local listener and remote peers with
 * spatial hysteresis and exit debounce so audio never flickers along zone edges.
 */
export class ZoneManager {
  private readonly zones: readonly PrivateZone[];
  private readonly zoneByName = new Map<string, PrivateZone>();
  private readonly hysteresisPx: number;
  private readonly debounceMs: number;
  private readonly now: () => number;

  private readonly entityStates = new Map<string, EntityZoneState>();

  constructor(zones: readonly PrivateZone[], options: ZoneManagerOptions = {}) {
    this.zones = zones;
    for (const zone of zones) {
      this.zoneByName.set(zone.name, zone);
      this.zoneByName.set(zone.zoneId, zone);
    }
    this.hysteresisPx = options.hysteresisPx ?? DEFAULT_ZONE_HYSTERESIS_PX;
    this.debounceMs = options.debounceMs ?? DEFAULT_ZONE_DEBOUNCE_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Returns all configured zones for rendering or HUD inspection.
   */
  getZones(): readonly PrivateZone[] {
    return this.zones;
  }

  /**
   * Looks up a zone definition by `zoneId` (normalizing legacy vault IDs).
   */
  getZone(zoneId: string | null): PrivateZone | null {
    if (!zoneId) {
      return null;
    }
    const normalized = normalizeZoneId(zoneId);
    return this.zoneByName.get(zoneId) ?? this.zoneByName.get(normalized) ?? null;
  }

  /**
   * Returns the typed `ZoneKind` for a zone ID (`null` when in unzoned corridor).
   */
  getZoneKind(zoneId: string | null): ZoneKind | null {
    if (!zoneId) {
      return null;
    }
    const zone = this.getZone(zoneId);
    if (!zone) {
      return null;
    }
    // WHY: Legacy unit fixtures / Tiled maps created before F1.1 omit `kind`
    // and expect private-booth isolation by default.
    return zone.kind ?? 'private_invite';
  }

  /**
   * Returns the display label for a named zone, or `null` for unzoned open floor.
   */
  getZoneLabel(zoneName: string | null): string | null {
    if (!zoneName) {
      return null;
    }
    return this.getZone(zoneName)?.label ?? zoneName;
  }

  /**
   * Returns the center coordinate of a named zone for waypoint teleporting.
   */
  getZoneCenter(zoneId: string): WorldPoint2D | null {
    const zone = this.getZone(zoneId);
    if (!zone) {
      return null;
    }
    return {
      x: zone.bounds.x + zone.bounds.width / 2,
      y: zone.bounds.y + zone.bounds.height / 2,
    };
  }

  /**
   * Returns the raw (non-debounced) zone containing `point`, or `null`.
   */
  findRawZone(point: WorldPoint2D): PrivateZone | null {
    for (const zone of this.zones) {
      if (!isInsideBounds(point, zone.bounds, 0)) {
        continue;
      }
      if (isPointInPolygon(point, zone.polygon)) {
        return zone;
      }
    }
    return null;
  }

  /**
   * Updates and returns the stabilized (hysteresis + debounced) zone ID for
   * an entity (`'__listener__'` or remote `peerId`), or `null` when unzoned.
   */
  updateEntityPosition(entityId: string, point: WorldPoint2D): string | null {
    const rawZone = this.findRawZone(point);
    const rawZoneName = rawZone?.name ?? null;
    const timestamp = this.now();

    const existing = this.entityStates.get(entityId);
    if (!existing) {
      this.entityStates.set(entityId, {
        activeZoneName: rawZoneName,
        pendingZoneName: null,
        pendingSinceMs: timestamp,
      });
      return rawZoneName;
    }

    let candidateZoneName = rawZoneName;
    if (existing.activeZoneName !== null && rawZoneName === null) {
      const currentZone = this.zoneByName.get(existing.activeZoneName);
      if (
        currentZone &&
        isInsideBounds(point, currentZone.bounds, this.hysteresisPx) &&
        distanceToPolygonBoundary(point, currentZone.polygon) <= this.hysteresisPx
      ) {
        candidateZoneName = existing.activeZoneName;
      }
    }

    if (candidateZoneName === existing.activeZoneName) {
      existing.pendingZoneName = null;
      existing.pendingSinceMs = timestamp;
      return existing.activeZoneName;
    }

    if (existing.pendingZoneName !== candidateZoneName) {
      existing.pendingZoneName = candidateZoneName;
      existing.pendingSinceMs = timestamp;
      return existing.activeZoneName;
    }

    if (timestamp - existing.pendingSinceMs >= this.debounceMs) {
      existing.activeZoneName = candidateZoneName;
      existing.pendingZoneName = null;
      existing.pendingSinceMs = timestamp;
    }

    return existing.activeZoneName;
  }

  /**
   * Returns the currently committed zone ID for an entity, or `null` if unknown.
   */
  getActiveZone(entityId: string): string | null {
    return this.entityStates.get(entityId)?.activeZoneName ?? null;
  }

  /**
   * Evaluates audio isolation gain multiplier (`1` audible, `0` isolated)
   * between listener and peer:
   * - WHY: `private_invite` rooms strictly isolate both ways (even at close
   *   range), whereas `open` zones (e.g., Atrium <-> Cubicles) blend seamlessly
   *   via distance attenuation so walking across open-office thresholds never
   *   abruptly mutes coworkers standing nearby.
   */
  getIsolationGain(listenerZone: string | null, peerZone: string | null): number {
    const listenerKind = this.getZoneKind(listenerZone);
    const peerKind = this.getZoneKind(peerZone);
    const listenerPrivate = listenerKind === 'private_invite';
    const peerPrivate = peerKind === 'private_invite';

    if (listenerPrivate || peerPrivate) {
      const normA = listenerZone ? normalizeZoneId(listenerZone) : null;
      const normB = peerZone ? normalizeZoneId(peerZone) : null;
      return normA === normB ? 1 : 0;
    }

    return 1;
  }

  /**
   * Clears cached hysteresis/debounce state when a remote peer leaves.
   */
  removeEntity(entityId: string): void {
    this.entityStates.delete(entityId);
  }

  /**
   * Clears all tracked entity states (e.g. when leaving a room).
   */
  clear(): void {
    this.entityStates.clear();
  }
}
