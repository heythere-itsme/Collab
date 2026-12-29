/**
 * @fileoverview Vitest unit test suite covering F1.1 expanded 80x56 campus
 * spatial physics invariants:
 * - Tiled JSON v1.10+ parsing (`2560x1792`), all 8 typed zones, door colliders,
 *   14 sittable interactable seats, and `(x, y)` polygon origin offsets.
 * - Collision-free default spawn, dynamic locked `doorCollider` blocking,
 *   split-axis AABB wall sliding, and deep-link walkability checks.
 * - Even-odd ray-casting point-in-polygon detection (including chamfered
 *   `video-stage-se`), boundary hysteresis, exit debounce, and open-vs-private
 *   zone acoustic isolation rules.
 * - 2D Liang-Barsky/slab wall occlusion with parallel and zero-length ray guards.
 * - Exponential damping frame-rate independence and >250px teleport snap.
 * @module @collab/web/tests/unit/physics
 * @see Step 3.4 & F1.1–F1.2
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PHYSICS_CONFIG } from '../../src/config/physics.config';
import {
  AVATAR_DAMPING_LAMBDA,
  computeExponentialDampingAlpha,
  shouldSnapTeleport,
  TELEPORT_SNAP_DISTANCE_PX,
} from '../../src/engine/canvas/AvatarSprite';
import { CollisionSystem } from '../../src/engine/physics/CollisionSystem';
import {
  isLineOfSightOccluded,
  segmentIntersectsAABB,
} from '../../src/engine/physics/RaycastOcclusion';
import { parseTiledMap, type ParsedFloorplan } from '../../src/engine/physics/TiledMapParser';
import { isPointInPolygon, ZoneManager } from '../../src/engine/physics/ZoneManager';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FLOORPLAN_PATH = path.resolve(
  __dirname,
  '../../public/assets/maps/office-floorplan.json',
);

function loadOfficeFloorplan(): ParsedFloorplan {
  const raw: unknown = JSON.parse(fs.readFileSync(FLOORPLAN_PATH, 'utf8'));
  return parseTiledMap(raw);
}

describe('TiledMapParser (F1.1 80x56 campus)', () => {
  it('parses all 8 named rooms, door colliders, seats, and polygon origin offsets', () => {
    const map = loadOfficeFloorplan();

    expect(map.widthPx).toBe(2560);
    expect(map.heightPx).toBe(1792);
    expect(map.tileWidthPx).toBe(32);
    expect(map.privateZones).toHaveLength(10);
    expect(map.doors).toHaveLength(4);
    expect(map.gateTriggers).toHaveLength(4);
    expect(map.interactables.length).toBeGreaterThanOrEqual(24);

    const expectedZones = [
      'atrium-lobby',
      'cubicle-west',
      'cafeteria-ne',
      'lounge-sw',
      'private-pod-1',
      'private-pod-2',
      'private-pod-3',
      'private-pod-4',
      'video-stage-se',
      'video-pod-se',
    ];
    for (const zoneId of expectedZones) {
      expect(map.privateZones.some((z) => z.zoneId === zoneId)).toBe(true);
    }

    const pod1 = map.privateZones.find((z) => z.zoneId === 'private-pod-1')!;
    expect(pod1.kind).toBe('private_invite');
    expect(pod1.capacity).toBe(4);
    expect(pod1.doorCollider?.name).toBe('door_private_pod_1');
    expect(pod1.gateTrigger?.name).toBe('trigger_private_pod_1');
    expect(pod1.polygon[0]).toEqual({ x: 64, y: 64 });
    expect(pod1.polygon[2]).toEqual({ x: 320, y: 224 });

    const stage = map.privateZones.find((z) => z.zoneId === 'video-stage-se')!;
    expect(stage.kind).toBe('video_call');
    expect(stage.label).toBe('Town Hall Stage');
  });
});

describe('CollisionSystem (wall sliding, spawn safety, locked doors)', () => {
  const map = loadOfficeFloorplan();
  const radius = PHYSICS_CONFIG.avatarRadius;

  it('guarantees default spawn and every seat never intersect walls, and relocates blocked spawns', () => {
    const collision = new CollisionSystem(map.walls, map.widthPx, map.heightPx);
    expect(collision.isWalkable(map.defaultSpawn, radius)).toBe(true);

    for (const seat of map.interactables) {
      expect(collision.isWalkable({ x: seat.x, y: seat.y }, radius)).toBe(true);
    }

    // Center of atrium_reception_desk (x:1184..1376, y:704..752)
    const relocated = collision.findSafeSpawn({ x: 1280, y: 728 }, radius);
    expect(collision.isWalkable(relocated, radius)).toBe(true);
  });

  it('slides smoothly along vertical/horizontal walls and blocks locked doorColliders', () => {
    const collision = new CollisionSystem(map.walls, map.widthPx, map.heightPx);
    const desk = map.walls.find((w) => w.name === 'atrium_reception_desk')!;
    const slideH = collision.resolveMove(1280, 682, 40, 20, radius);
    expect(slideH.x).toBe(1320);
    expect(slideH.y).toBe(desk.y - radius);

    const pod1Door = map.doors.find((d) => d.name === 'door_private_pod_1')!;
    // Unlocked: can walk straight into doorway (x: 160..224, y: 224..256)
    const unlockedMove = collision.resolveMove(192, 280, 0, -80, radius);
    expect(unlockedMove.y).toBe(200);

    // Locked: blocked flush below doorCollider
    collision.setLockedDoors([pod1Door]);
    const lockedMove = collision.resolveMove(192, 280, 0, -80, radius);
    expect(lockedMove.y).toBe(pod1Door.y + pod1Door.height + radius);
  });
});

describe('ZoneManager (ray-casting, hysteresis, debounce, open-vs-private isolation)', () => {
  const map = loadOfficeFloorplan();
  const pod1 = map.privateZones.find((z) => z.zoneId === 'private-pod-1')!;
  const stage = map.privateZones.find((z) => z.zoneId === 'video-stage-se')!;

  it('handles ray-casting on rectangular and chamfered polygons', () => {
    expect(isPointInPolygon({ x: 192, y: 144 }, pod1.polygon)).toBe(true);
    expect(isPointInPolygon({ x: 1280, y: 896 }, pod1.polygon)).toBe(false);

    // NW chamfer corner of video-stage-se: origin (1760, 800), chamfer (1824,800)-(1760,864)
    expect(isPointInPolygon({ x: 1765, y: 805 }, stage.polygon)).toBe(false);
    expect(isPointInPolygon({ x: 2000, y: 1000 }, stage.polygon)).toBe(true);
  });

  it('prevents edge flicker with spatial hysteresis and temporal exit debounce', () => {
    let clockMs = 1000;
    const zm = new ZoneManager(map.privateZones, {
      hysteresisPx: 8,
      debounceMs: 180,
      now: () => clockMs,
    });

    expect(zm.updateEntityPosition('alice', { x: 192, y: 144 })).toBe('private-pod-1');
    // 4px past right edge (324 vs 320) stays sticky inside hysteresis band
    clockMs += 500;
    expect(zm.updateEntityPosition('alice', { x: 324, y: 144 })).toBe('private-pod-1');
    // Clearly outside waits for full 180ms debounce
    expect(zm.updateEntityPosition('alice', { x: 400, y: 300 })).toBe('private-pod-1');
    clockMs += 100;
    expect(zm.updateEntityPosition('alice', { x: 400, y: 300 })).toBe('private-pod-1');
    clockMs += 100;
    expect(zm.updateEntityPosition('alice', { x: 400, y: 300 })).toBeNull();
  });

  it('isolates private_invite rooms strictly while letting open zones blend', () => {
    const zm = new ZoneManager(map.privateZones);
    expect(zm.getIsolationGain('private-pod-1', 'private-pod-1')).toBe(1);
    expect(zm.getIsolationGain('private-vault-a', 'private-pod-1')).toBe(1);
    expect(zm.getIsolationGain('private-pod-1', 'private-pod-2')).toBe(0);
    expect(zm.getIsolationGain('private-pod-1', 'atrium-lobby')).toBe(0);
    expect(zm.getIsolationGain('atrium-lobby', 'cubicle-west')).toBe(1);
    expect(zm.getIsolationGain('atrium-lobby', null)).toBe(1);
  });
});

describe('RaycastOcclusion (2D Liang-Barsky/slab)', () => {
  const map = loadOfficeFloorplan();
  const desk = map.walls.find((w) => w.name === 'atrium_reception_desk')!;

  it('detects hits, misses, and guards zero-length rays', () => {
    expect(segmentIntersectsAABB({ x: 1280, y: 650 }, { x: 1280, y: 820 }, desk)).toBe(true);
    expect(segmentIntersectsAABB({ x: 1280, y: 820 }, { x: 1280, y: 650 }, desk)).toBe(true);
    expect(segmentIntersectsAABB({ x: 1100, y: 650 }, { x: 1100, y: 820 }, desk)).toBe(false);
    expect(segmentIntersectsAABB({ x: 1280, y: 720 }, { x: 1280, y: 720 }, desk)).toBe(false);
    expect(isLineOfSightOccluded({ x: 1280, y: 650 }, { x: 1280, y: 820 }, map.walls)).toBe(true);
    expect(isLineOfSightOccluded({ x: 1280, y: 720 }, { x: 1280, y: 720 }, map.walls)).toBe(false);
  });
});

describe('AvatarSprite motion helpers', () => {
  it('damps exponentially at identical speed across 30/60/120fps and snaps >250px', () => {
    const integrate = (fps: number, duration = 0.2): number => {
      const steps = Math.round(fps * duration);
      const dt = duration / steps;
      let x = 0;
      for (let i = 0; i < steps; i += 1) {
        x += (100 - x) * computeExponentialDampingAlpha(dt);
      }
      return x;
    };
    const expected = 100 * (1 - Math.exp(-AVATAR_DAMPING_LAMBDA * 0.2));
    expect(integrate(30)).toBeCloseTo(expected, 8);
    expect(integrate(60)).toBeCloseTo(expected, 8);
    expect(integrate(120)).toBeCloseTo(expected, 8);
    expect(shouldSnapTeleport(0, 0, TELEPORT_SNAP_DISTANCE_PX, 0)).toBe(false);
    expect(shouldSnapTeleport(0, 0, TELEPORT_SNAP_DISTANCE_PX + 1, 0)).toBe(true);
  });
});
