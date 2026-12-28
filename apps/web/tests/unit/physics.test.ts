/**
 * @fileoverview Vitest unit test suite covering spatial physics invariants:
 * - Tiled JSON v1.10+ parsing and `(x, y)` polygon origin offsets.
 * - Collision-free spawn guarantees and split-axis AABB wall sliding.
 * - Even-odd ray-casting point-in-polygon detection (including chamfered walls),
 *   boundary hysteresis, and exit debounce.
 * - 2D Liang-Barsky/slab wall occlusion with parallel and zero-length ray guards.
 * - Frame-rate-independent exponential damping and >250px teleport snapping.
 * @module @collab/web/tests/unit/physics
 * @see Step 3.4 — Vitest unit tests, Playwright E2E, Docker, and GitHub Actions CI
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

describe('TiledMapParser', () => {
  it('parses floor, walls, and private_zones layers and offsets polygon vertices by (x, y)', () => {
    const map = loadOfficeFloorplan();

    expect(map.widthPx).toBe(1280);
    expect(map.heightPx).toBe(800);
    expect(map.floors.length).toBeGreaterThanOrEqual(1);
    expect(map.walls.length).toBeGreaterThanOrEqual(4);
    expect(map.privateZones.length).toBe(3);

    const boothA = map.privateZones.find((z) => z.name === 'focus_booth_a');
    expect(boothA).toBeDefined();
    expect(boothA?.polygon[0]).toEqual({ x: 40, y: 40 });
    expect(boothA?.polygon[2]).toEqual({ x: 344, y: 296 });

    const conf = map.privateZones.find((z) => z.name === 'conference_room');
    expect(conf).toBeDefined();
    expect(conf?.polygon[3]).toEqual({ x: 976, y: 312 });
    expect(conf?.polygon[4]).toEqual({ x: 896, y: 232 });
  });
});

describe('CollisionSystem (AABB wall sliding & spawn safety)', () => {
  const map = loadOfficeFloorplan();
  const collision = new CollisionSystem(map.walls, map.widthPx, map.heightPx);
  const radius = PHYSICS_CONFIG.avatarRadius;

  it('guarantees the default spawn never intersects a wall and relocates blocked spawns', () => {
    expect(collision.intersectsWall(map.defaultSpawn.x, map.defaultSpawn.y, radius)).toBe(false);

    // Center of divider_lounge_pillar (x:528..752, y:544..568)
    const relocated = collision.findSafeSpawn({ x: 640, y: 556 }, radius);
    expect(collision.intersectsWall(relocated.x, relocated.y, radius)).toBe(false);
  });

  it('slides smoothly along vertical and horizontal walls using independent X/Y resolution', () => {
    // Vertical wall divider_booth_a_east: x:352..376, y:32..224
    const slideV = collision.resolveMove(330, 100, 20, 30, radius);
    expect(slideV.x).toBe(352 - radius);
    expect(slideV.y).toBe(130);

    // Horizontal wall divider_booth_a_south: x:32..240, y:304..328
    const slideH = collision.resolveMove(120, 282, 40, 20, radius);
    expect(slideH.x).toBe(160);
    expect(slideH.y).toBe(304 - radius);

    // Inner NW corner (x >= 32, y >= 32)
    const corner = collision.resolveMove(52, 52, -30, -30, radius);
    expect(corner).toEqual({ x: 32 + radius, y: 32 + radius });
  });
});

describe('ZoneManager (ray-casting, hysteresis, debounce, isolation)', () => {
  const map = loadOfficeFloorplan();
  const boothA = map.privateZones.find((z) => z.name === 'focus_booth_a')!;
  const conf = map.privateZones.find((z) => z.name === 'conference_room')!;

  it('handles ray-casting accurately on rectangular and chamfered polygons', () => {
    expect(isPointInPolygon({ x: 150, y: 150 }, boothA.polygon)).toBe(true);
    expect(isPointInPolygon({ x: 500, y: 400 }, boothA.polygon)).toBe(false);

    // Inside conference_room AABB bounds [896..1240, 40..312], outside chamfer triangle
    expect(isPointInPolygon({ x: 905, y: 300 }, conf.polygon)).toBe(false);
    expect(isPointInPolygon({ x: 960, y: 250 }, conf.polygon)).toBe(true);
  });

  it('prevents edge flicker with spatial hysteresis and temporal exit debounce', () => {
    let clockMs = 1000;
    const zm = new ZoneManager(map.privateZones, {
      hysteresisPx: 8,
      debounceMs: 180,
      now: () => clockMs,
    });

    expect(zm.updateEntityPosition('alice', { x: 200, y: 150 })).toBe('focus_booth_a');
    // 4px outside edge (348 vs 344) remains sticky inside hysteresis band
    clockMs += 500;
    expect(zm.updateEntityPosition('alice', { x: 348, y: 150 })).toBe('focus_booth_a');
    // Moving clearly outside waits for full 180ms debounce
    expect(zm.updateEntityPosition('alice', { x: 380, y: 150 })).toBe('focus_booth_a');
    clockMs += 100;
    expect(zm.updateEntityPosition('alice', { x: 380, y: 150 })).toBe('focus_booth_a');
    // Flickering back resets debounce timer
    clockMs += 30;
    expect(zm.updateEntityPosition('alice', { x: 340, y: 150 })).toBe('focus_booth_a');
    // Sustained exit commits to open floor (null)
    clockMs += 50;
    expect(zm.updateEntityPosition('alice', { x: 380, y: 150 })).toBe('focus_booth_a');
    clockMs += 180;
    expect(zm.updateEntityPosition('alice', { x: 380, y: 150 })).toBeNull();
  });

  it('isolates audio gain strictly to exact matching zones', () => {
    const zm = new ZoneManager(map.privateZones);
    expect(zm.getIsolationGain('focus_booth_a', 'focus_booth_a')).toBe(1);
    expect(zm.getIsolationGain('focus_booth_a', 'focus_booth_b')).toBe(0);
    expect(zm.getIsolationGain('focus_booth_a', null)).toBe(0);
    expect(zm.getIsolationGain(null, null)).toBe(1);
  });
});

describe('RaycastOcclusion (2D Liang-Barsky/slab)', () => {
  const map = loadOfficeFloorplan();
  const pillar = map.walls.find((w) => w.name === 'divider_lounge_pillar')!;

  it('detects vertical, horizontal, diagonal, and reverse intersections and misses', () => {
    expect(segmentIntersectsAABB({ x: 600, y: 400 }, { x: 600, y: 650 }, pillar)).toBe(true);
    expect(segmentIntersectsAABB({ x: 600, y: 650 }, { x: 600, y: 400 }, pillar)).toBe(true);
    expect(segmentIntersectsAABB({ x: 450, y: 556 }, { x: 800, y: 556 }, pillar)).toBe(true);
    expect(segmentIntersectsAABB({ x: 450, y: 480 }, { x: 800, y: 630 }, pillar)).toBe(true);
    expect(segmentIntersectsAABB({ x: 450, y: 450 }, { x: 800, y: 450 }, pillar)).toBe(false);
    expect(segmentIntersectsAABB({ x: 600, y: 400 }, { x: 600, y: 530 }, pillar)).toBe(false);
    expect(isLineOfSightOccluded({ x: 600, y: 400 }, { x: 600, y: 650 }, map.walls)).toBe(true);
    expect(isLineOfSightOccluded({ x: 450, y: 400 }, { x: 450, y: 650 }, map.walls)).toBe(false);
  });

  it('guards zero-length rays without returning true or NaN', () => {
    expect(segmentIntersectsAABB({ x: 600, y: 556 }, { x: 600, y: 556 }, pillar)).toBe(false);
    expect(isLineOfSightOccluded({ x: 600, y: 556 }, { x: 600, y: 556 }, map.walls)).toBe(false);
  });
});

describe('AvatarSprite motion helpers', () => {
  it('damps exponentially at identical speed across 30/60/120fps', () => {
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
  });

  it('snaps teleports strictly when distance exceeds 250px', () => {
    expect(shouldSnapTeleport(0, 0, TELEPORT_SNAP_DISTANCE_PX, 0)).toBe(false);
    expect(shouldSnapTeleport(0, 0, TELEPORT_SNAP_DISTANCE_PX + 1, 0)).toBe(true);
  });
});
