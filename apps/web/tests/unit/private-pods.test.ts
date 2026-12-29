/**
 * @fileoverview Vitest unit suite verifying Milestone v1.5 compact private pods:
 * - P1.1: Non-overlapping 2x2 cluster geometry, >= 3-tile cross aisles,
 *   symmetric 2-tile doors with 4-tile flanking walls, gateTrigger clearance
 *   leaving a 1.5-tile bypass lane, and 2-tile doorway spawn clearance.
 * - P1.2: `scrypt` salted passcode hashing + `timingSafeEqual`, strict default
 *   code-gating, monotonic `lockGeneration` grant invalidation on rotate/remove/
 *   auto-reset, brute-force lockout after 5 failures, and global IP throttling.
 * - P1.3: Server anti-peek redaction (no hash/salt, no outsider coordinates/IDs/
 *   knocks, optional `showNamesToOutsiders`) and `PrivateFogRenderer` opacity rules.
 * - P1.2 UX: `GateTriggerController` ~400ms dwell debounce, 10s dismiss cooldown,
 *   leave-to-rearm, and suppression while typing/in modal/in video overlay.
 * @module @collab/web/tests/unit/private-pods
 * @see P1.1–P1.4 — Compact passcode-gated private pods & fog of war
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  hashPodPasscode,
  PrivateRoomStore,
  verifyPodPasscodeHash,
} from '../../../server/src/state/privateRoomStore';
import {
  EMPTY_POD_MIST_ALPHA,
  PrivateFogRenderer,
} from '../../src/engine/canvas/PrivateFogRenderer';
import { CollisionSystem } from '../../src/engine/physics/CollisionSystem';
import {
  GATE_DISMISS_COOLDOWN_MS,
  GATE_DWELL_MS,
  GateTriggerController,
} from '../../src/engine/physics/GateTriggerController';
import { parseTiledMap, type ParsedFloorplan } from '../../src/engine/physics/TiledMapParser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FLOORPLAN_PATH = path.resolve(
  __dirname,
  '../../public/assets/maps/office-floorplan.json',
);

function loadOfficeFloorplan(): ParsedFloorplan {
  const raw: unknown = JSON.parse(fs.readFileSync(FLOORPLAN_PATH, 'utf8'));
  return parseTiledMap(raw);
}

describe('P1.1 Compact 2x2 private pod cluster geometry', () => {
  const map = loadOfficeFloorplan();
  const pods = ['private-pod-1', 'private-pod-2', 'private-pod-3', 'private-pod-4'].map((id) => {
    const z = map.privateZones.find((zone) => zone.zoneId === id);
    if (!z) throw new Error(`Missing pod ${id}`);
    return z;
  });

  it('replaces oversized vaults with 4 non-overlapping 10x7 outer / 8x5 interior pods', () => {
    expect(map.privateZones.some((z) => z.zoneId === 'private-vault-a')).toBe(false);
    expect(map.privateZones.some((z) => z.zoneId === 'private-vault-b')).toBe(false);

    for (const pod of pods) {
      expect(pod.kind).toBe('private_invite');
      expect(pod.capacity).toBe(4);
      expect(pod.bounds.width).toBe(256); // 8 tiles interior
      expect(pod.bounds.height).toBe(160); // 5 tiles interior
      expect(pod.doorCollider).toBeDefined();
      expect(pod.gateTrigger).toBeDefined();
      // Symmetric 2-tile (64px) door centered on south edge of 10-tile (320px) outer pod
      const door = pod.doorCollider!;
      expect(door.width).toBe(64);
      expect(door.height).toBe(32);
      expect(door.x + door.width / 2).toBe(pod.bounds.x + pod.bounds.width / 2);
      expect(door.y).toBe(pod.bounds.y + pod.bounds.height);
    }

    // Check pairwise non-overlap across all 4 pods (including 1-tile outer walls)
    const outers = pods.map((p) => ({
      id: p.zoneId,
      x1: p.bounds.x - 32,
      y1: p.bounds.y - 32,
      x2: p.bounds.x + p.bounds.width + 32,
      y2: p.bounds.y + p.bounds.height + 32,
    }));
    for (let i = 0; i < outers.length; i += 1) {
      for (let j = i + 1; j < outers.length; j += 1) {
        const a = outers[i]!;
        const b = outers[j]!;
        const overlapX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
        const overlapY = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
        expect(overlapX > 0 && overlapY > 0).toBe(false);
      }
    }
  });

  it('maintains >= 3-tile cross aisles, adjacent zone clearance, and 1.5-tile bypass lanes', () => {
    const [p1, p2, p3, p4] = pods as [
      (typeof pods)[0],
      (typeof pods)[0],
      (typeof pods)[0],
      (typeof pods)[0],
    ];
    // Horizontal cross aisle: row 1 outer bottom to row 2 outer top
    const hAisle = (p3.bounds.y - 32) - (p1.bounds.y + p1.bounds.height + 32);
    expect(hAisle).toBeGreaterThanOrEqual(96); // 3 tiles

    // Vertical cross aisle: col 1 outer right to col 2 outer left
    const vAisle = (p2.bounds.x - 32) - (p1.bounds.x + p1.bounds.width + 32);
    expect(vAisle).toBeGreaterThanOrEqual(96); // 3 tiles

    // gateTrigger is 3 tiles wide x 1.5 tiles deep leaving >= 1.5-tile (48px) bypass lane
    const t1 = p1.gateTrigger!;
    expect(t1.width).toBe(96);
    expect(t1.height).toBe(48);
    const bypassRow1 = (p3.bounds.y - 32) - (t1.y + t1.height);
    expect(bypassRow1).toBeGreaterThanOrEqual(48);

    const cubicle = map.privateZones.find((z) => z.zoneId === 'cubicle-west')!;
    const atrium = map.privateZones.find((z) => z.zoneId === 'atrium-lobby')!;
    const cafe = map.privateZones.find((z) => z.zoneId === 'cafeteria-ne')!;

    // South clearance to cubicle-west >= 3 tiles (96px) & bypass past row 2 gateTrigger >= 48px
    expect(cubicle.bounds.y - (p3.bounds.y + p3.bounds.height + 32)).toBeGreaterThanOrEqual(96);
    expect(cubicle.bounds.y - (p3.gateTrigger!.y + p3.gateTrigger!.height)).toBeGreaterThanOrEqual(48);
    // East clearance to atrium-lobby & cafeteria-ne >= 3 tiles (96px)
    expect(atrium.bounds.x - (p4.bounds.x + p4.bounds.width + 32)).toBeGreaterThanOrEqual(96);
    expect(cafe.bounds.x - (p2.bounds.x + p2.bounds.width + 32)).toBeGreaterThanOrEqual(96);
  });

  it('has symmetric 4-tile flanking walls on every pod south edge', () => {
    for (let i = 1; i <= 4; i += 1) {
      const southL = map.walls.find((w) => w.name === `pod_${i}_south_l`)!;
      const southR = map.walls.find((w) => w.name === `pod_${i}_south_r`)!;
      expect(southL.width).toBe(128); // 4 tiles
      expect(southR.width).toBe(128); // 4 tiles
    }
  });
});

describe('P1.2 scrypt passcodes, lockGeneration grants, brute-force lockout & auto-reset', () => {
  it('hashes passcodes with per-room random salts and verifies using timingSafeEqual', async () => {
    const h1 = await hashPodPasscode(' 4829 ');
    const h2 = await hashPodPasscode('4829');
    expect(h1.saltHex).not.toBe(h2.saltHex);
    expect(h1.hashHex).not.toBe(h2.hashHex);
    expect(h1.hashHex).not.toContain('4829');
    expect(await verifyPodPasscodeHash('4829', h1.hashHex, h1.saltHex)).toBe(true);
    expect(await verifyPodPasscodeHash(' 4829 ', h1.hashHex, h1.saltHex)).toBe(true);
    expect(await verifyPodPasscodeHash('9999', h1.hashHex, h1.saltHex)).toBe(false);
    expect(await verifyPodPasscodeHash('ab', h1.hashHex, h1.saltHex)).toBe(false);
  });

  it('enforces strict code-gating by default, invalidates unused grants on rotate, and locks out after 5 failures', async () => {
    let clock = 1_000_000;
    const store = new PrivateRoomStore({
      now: () => clock,
      maxFailures: 5,
      lockoutMs: 45_000,
      globalMaxAttempts: 20,
      emptyResetGraceMs: 25,
    });
    const record = store.getOrCreateRecord('room-1', 'private-pod-1');

    // Empty pod is open
    expect(store.canEnter(record, 'bob')).toBe(true);

    // Alice locks pod with code `1234`
    const setRes = await store.setPasscode(record, 'alice', '1234', true);
    expect(setRes.ok).toBe(true);
    expect(record.lockGeneration).toBe(1);
    expect(record.accessMode).toBe('code_locked');
    expect(record.allowBypassForOwnerOrInvite).toBe(false);

    // Even invited user cannot bypass while `allowBypassForOwnerOrInvite` is false
    store.addInvited(record, 'charlie');
    expect(store.canEnter(record, 'charlie')).toBe(false);
    expect(store.canEnter(record, 'bob')).toBe(false);

    // Enabling bypass lets invited user enter
    record.allowBypassForOwnerOrInvite = true;
    expect(store.canEnter(record, 'charlie')).toBe(true);
    record.allowBypassForOwnerOrInvite = false;
    expect(store.canEnter(record, 'charlie')).toBe(false);

    // Bob submits valid code -> receives grant bound to gen 1
    const okGrant = await store.verifyPasscode(record, 'bob', '1234', 'ip-bob');
    expect(okGrant.ok).toBe(true);
    expect(store.canEnter(record, 'bob')).toBe(true);

    // Alice rotates code to `ABCD` -> gen increments to 2, Bob's unused grant is invalidated
    const rot = await store.setPasscode(record, 'alice', 'ABCD', true);
    expect(rot.ok).toBe(true);
    expect(record.lockGeneration).toBe(2);
    expect(store.canEnter(record, 'bob')).toBe(false);
    expect(store.canEnter(record, 'alice')).toBe(true);

    // 5 consecutive wrong codes lock Bob out for 45s
    for (let i = 1; i <= 4; i += 1) {
      const fail = await store.verifyPasscode(record, 'bob', '0000', 'ip-bob');
      expect(fail.ok).toBe(false);
      expect(fail.code).toBe('INVALID_CODE');
      expect(fail.remainingAttempts).toBe(5 - i);
    }
    const fifth = await store.verifyPasscode(record, 'bob', '0000', 'ip-bob');
    expect(fifth.ok).toBe(false);
    expect(fifth.code).toBe('RATE_LIMITED');
    expect(fifth.retryAfterSec).toBe(45);

    // Even valid code is blocked during lockout
    const blocked = await store.verifyPasscode(record, 'bob', 'ABCD', 'ip-bob');
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('RATE_LIMITED');

    // After lockout expires, valid code succeeds
    clock += 46_000;
    const afterLockout = await store.verifyPasscode(record, 'bob', 'ABCD', 'ip-bob');
    expect(afterLockout.ok).toBe(true);

    // Auto-reset clears passcode, ownerId, grants, and increments lockGeneration after empty grace
    record.occupants.clear();
    store.scheduleEmptyResetIfNeeded(record);
    await new Promise((r) => setTimeout(r, 60));
    expect(record.accessMode).toBe('open');
    expect(record.ownerId).toBeNull();
    expect(record.passcodeHash).toBeNull();
    expect(record.passcodeSalt).toBeNull();
    expect(record.lockGeneration).toBe(3);
    expect(record.gateGrants.size).toBe(0);
    store.dispose();
  });

  it('never leaks passcodeHash, passcodeSalt, occupant IDs, ownerId, or knocks to outsiders (P1.3)', async () => {
    const store = new PrivateRoomStore();
    const record = store.getOrCreateRecord('room-1', 'private-pod-2');
    await store.setPasscode(record, 'alice', 'CODE99', true);
    record.pendingKnocks.set('dave', {
      zoneId: 'private-pod-2',
      requesterId: 'dave',
      requesterName: 'Dave',
      requestedAt: 100,
    });

    const names = new Map([
      ['alice', 'Alice'],
      ['bob', 'Bob'],
    ]);
    const outsiderView = store.serializeForViewer(record, 'bob', (uid) => names.get(uid));
    const json = JSON.stringify(outsiderView);
    expect(json).not.toContain('passcodeHash');
    expect(json).not.toContain('passcodeSalt');
    expect(json).not.toContain('CODE99');
    expect(outsiderView.ownerId).toBeNull();
    expect(outsiderView.occupants).toEqual([]);
    expect(outsiderView.occupantNames).toBeUndefined();
    expect(outsiderView.invitedUserIds).toEqual([]);
    expect(outsiderView.pendingKnocks).toEqual([]);
    expect(outsiderView.hasPendingKnocks).toBe(true);
    expect(outsiderView.occupantCount).toBe(1);
    expect(outsiderView.hasPasscode).toBe(true);

    // When owner explicitly enables `showNamesToOutsiders`, display names appear without IDs
    record.showNamesToOutsiders = true;
    const namedView = store.serializeForViewer(record, 'bob', (uid) => names.get(uid));
    expect(namedView.occupantNames).toEqual(['Alice']);
    expect(namedView.occupants).toEqual([]);

    // Redacted summary keeps exact minimal keys
    const summary = store.getRedactedSummary(record);
    expect(Object.keys(summary).sort()).toEqual([
      'accessMode',
      'hasPasscode',
      'isLocked',
      'occupantCount',
      'zoneId',
    ]);
    store.dispose();
  });

  it('closes occupied pods against outsiders automatically until allowWalkIns is enabled', async () => {
    const store = new PrivateRoomStore();
    const record = store.getOrCreateRecord('room-1', 'private-pod-3');
    // Empty pod is open
    expect(store.isClosedForOutsiders(record)).toBe(false);
    expect(store.canEnter(record, 'bob')).toBe(true);

    // Alice enters -> occupied pod closes shut automatically against outsiders
    record.occupants.add('alice');
    record.ownerId = 'alice';
    expect(store.isClosedForOutsiders(record)).toBe(true);
    expect(store.canEnter(record, 'bob')).toBe(false);
    expect(store.canEnter(record, 'alice')).toBe(true);
    const stateForBob = store.serializeForViewer(record, 'bob');
    expect(stateForBob.isLocked).toBe(true);
    expect(stateForBob.hasPasscode).toBe(false);
    expect(stateForBob.canEnter).toBe(false);

    // Attempting passcode verify before occupant sets a code is rejected cleanly
    const noCodeRes = await store.verifyPasscode(record, 'bob', '1234', 'ip-bob');
    expect(noCodeRes.ok).toBe(false);
    expect(noCodeRes.code).toBe('UNAUTHORIZED');

    // Explicit allowWalkIns opens the occupied pod
    record.allowWalkIns = true;
    expect(store.isClosedForOutsiders(record)).toBe(false);
    expect(store.canEnter(record, 'bob')).toBe(true);
    store.dispose();
  });
});

describe('P1.2 GateTriggerController & P1.3 PrivateFogRenderer rules', () => {
  const map = loadOfficeFloorplan();
  const podStatuses = {
    'private-pod-1': { isLocked: true, canEnter: false },
  };

  it('ignores bypass lane, debounces dwell (~400ms), enforces 10s dismiss cooldown, and respects suppression', () => {
    const controller = new GateTriggerController();
    let nowMs = 10_000;

    // Bypass lane (y = 328, south of Pod 1 gateTrigger y: 256..304) never triggers
    const bypass = controller.update({
      position: { x: 192, y: 328 },
      nowMs,
      zones: map.privateZones,
      podStatuses,
      isSuppressed: false,
    });
    expect(bypass.activeTriggerZoneId).toBeNull();
    expect(bypass.shouldOpenZoneId).toBeNull();

    // Entering gateTrigger starts dwell timer
    expect(
      controller.update({
        position: { x: 192, y: 280 },
        nowMs,
        zones: map.privateZones,
        podStatuses,
        isSuppressed: false,
      }).shouldOpenZoneId,
    ).toBeNull();

    // Before 400ms -> still suppressed
    nowMs += GATE_DWELL_MS - 10;
    expect(
      controller.update({
        position: { x: 192, y: 280 },
        nowMs,
        zones: map.privateZones,
        podStatuses,
        isSuppressed: false,
      }).shouldOpenZoneId,
    ).toBeNull();

    // If suppressed (typing / modal / video overlay), does NOT auto-open
    nowMs += 20;
    expect(
      controller.update({
        position: { x: 192, y: 280 },
        nowMs,
        zones: map.privateZones,
        podStatuses,
        isSuppressed: true,
      }).shouldOpenZoneId,
    ).toBeNull();

    // Suppression cleared past dwell -> opens!
    expect(
      controller.update({
        position: { x: 192, y: 280 },
        nowMs,
        zones: map.privateZones,
        podStatuses,
        isSuppressed: false,
      }).shouldOpenZoneId,
    ).toBe('private-pod-1');

    // Dismiss triggers 10s cooldown
    controller.dismiss('private-pod-1', nowMs);
    // Leaving and immediately re-entering within cooldown still suppressed
    controller.update({
      position: { x: 192, y: 328 },
      nowMs: nowMs + 100,
      zones: map.privateZones,
      podStatuses,
      isSuppressed: false,
    });
    controller.update({
      position: { x: 192, y: 280 },
      nowMs: nowMs + 200,
      zones: map.privateZones,
      podStatuses,
      isSuppressed: false,
    });
    expect(
      controller.update({
        position: { x: 192, y: 280 },
        nowMs: nowMs + 1000,
        zones: map.privateZones,
        podStatuses,
        isSuppressed: false,
      }).shouldOpenZoneId,
    ).toBeNull();

    // After leaving and returning past 10s cooldown -> re-armed!
    nowMs += GATE_DISMISS_COOLDOWN_MS + 100;
    controller.update({
      position: { x: 192, y: 328 },
      nowMs,
      zones: map.privateZones,
      podStatuses,
      isSuppressed: false,
    });
    controller.update({
      position: { x: 192, y: 280 },
      nowMs: nowMs + 10,
      zones: map.privateZones,
      podStatuses,
      isSuppressed: false,
    });
    expect(
      controller.update({
        position: { x: 192, y: 280 },
        nowMs: nowMs + GATE_DWELL_MS + 20,
        zones: map.privateZones,
        podStatuses,
        isSuppressed: false,
      }).shouldOpenZoneId,
    ).toBe('private-pod-1');
  });

  it('computes rounded dark fog opacity correctly for outsider vs authorized insider', () => {
    expect(
      PrivateFogRenderer.computeTargetOpacity({
        isLocked: true,
        accessMode: 'code_locked',
        occupantCount: 2,
        isInsideAndAuthorized: false,
        isViewerInTrigger: false,
      }),
    ).toEqual({ fogAlpha: 1, vignetteAlpha: 0 });

    expect(
      PrivateFogRenderer.computeTargetOpacity({
        isLocked: true,
        accessMode: 'code_locked',
        occupantCount: 2,
        isInsideAndAuthorized: true,
        isViewerInTrigger: false,
      }),
    ).toEqual({ fogAlpha: 0, vignetteAlpha: 1 });

    expect(
      PrivateFogRenderer.computeTargetOpacity({
        isLocked: false,
        accessMode: 'open',
        occupantCount: 0,
        isInsideAndAuthorized: false,
        isViewerInTrigger: false,
      }),
    ).toEqual({ fogAlpha: EMPTY_POD_MIST_ALPHA, vignetteAlpha: 0 });
  });

  it('reports blocked closed door collider and triggers passcode dialog immediately on contact', () => {
    const collision = new CollisionSystem(map.walls, map.widthPx, map.heightPx);
    const pod1Door = map.doors.find((d) => d.name === 'door_private_pod_1')!;
    collision.setLockedDoors([pod1Door]);

    const res = collision.resolveMoveWithDetails(192, 280, 0, -40, 16);
    expect(res.blockedDoor?.name).toBe('door_private_pod_1');
    expect(res.position.y).toBe(pod1Door.y + pod1Door.height + 16);

    const controller = new GateTriggerController();
    expect(controller.triggerOnDoorContact('private-pod-1', 1000, false)).toBe(true);
    // Repeated bump while already open does not spam
    expect(controller.triggerOnDoorContact('private-pod-1', 1100, false)).toBe(false);
    controller.dismiss('private-pod-1', 1200);
    expect(controller.triggerOnDoorContact('private-pod-1', 2000, false)).toBe(false);
    // Leave trigger strip and bump door again past 10s cooldown -> re-armed!
    controller.update({
      position: { x: 192, y: 328 },
      nowMs: 11_500,
      zones: map.privateZones,
      podStatuses,
      isSuppressed: false,
    });
    expect(controller.triggerOnDoorContact('private-pod-1', 12_000, false)).toBe(true);
  });
});
