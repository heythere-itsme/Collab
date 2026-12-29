/**
 * @fileoverview Vitest unit tests verifying P1.5 avatar profile popup helpers:
 * - Hierarchy rank ordering, tie handling, Creator priority 1000, and all
 *   assigned roles returned sorted descending.
 * - Live active duration formatter (`0s`, `42s`, `4m 05s`, `2h 03m`).
 * - Activity status metadata mapped strictly to valid `COLORS` tokens.
 * - `useRoomStore` preserves `joinedAt` and `activityStatus` across 20Hz moves.
 * @module @collab/web/tests/unit/avatar-profile
 * @see P1.5 — Avatar click profile card, rank hierarchy, active time & activity status
 */

import type { RoomAccessSnapshot } from '@collab/shared';
import { describe, expect, it } from 'vitest';
import { COLORS } from '../../src/config/colors.config';
import { getMemberHierarchyProfile } from '../../src/store/usePermissions';
import { useRoomStore } from '../../src/store/useRoomStore';
import { ACTIVITY_STATUS_META, formatActiveDuration } from '../../src/ui/UserContextMenu';

describe('P1.5 Avatar profile helpers & store state', () => {
  it('computes hierarchy rank, ties, and all assigned roles sorted by priority', () => {
    const snapshot: RoomAccessSnapshot = {
      roomId: 'hq',
      creatorId: 'alice',
      roles: [
        { roleId: 'mod', name: 'Moderator', badgeColorToken: 'zoneHighlight', permissions: [], priority: 800 },
        { roleId: 'eng', name: 'Engineer', badgeColorToken: 'avatarRemote', permissions: [], priority: 500 },
        { roleId: 'role-member', name: 'Member', badgeColorToken: 'uiTextMuted', permissions: [], priority: 100 },
      ],
      members: {
        alice: {
          userId: 'alice',
          roleIds: ['eng'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 1000,
          isCreator: true,
        },
        bob: {
          userId: 'bob',
          roleIds: ['mod', 'eng'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 800,
          isCreator: false,
        },
        carol: {
          userId: 'carol',
          roleIds: ['mod'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 800,
          isCreator: false,
        },
        dave: {
          userId: 'dave',
          roleIds: ['role-member'],
          allowOverrides: [],
          denyOverrides: [],
          effectivePermissions: [],
          highestPriority: 100,
          isCreator: false,
        },
      },
      serverMuted: {},
    };

    const alice = getMemberHierarchyProfile(snapshot, 'alice');
    expect(alice.rankPosition).toBe(1);
    expect(alice.totalRanked).toBe(4);
    expect(alice.rankLabel).toBe('Creator');
    expect(alice.roles.map((r) => r.name)).toEqual(['Creator', 'Engineer']);

    const bob = getMemberHierarchyProfile(snapshot, 'bob');
    const carol = getMemberHierarchyProfile(snapshot, 'carol');
    expect(bob.rankPosition).toBe(2);
    expect(carol.rankPosition).toBe(2);
    expect(bob.roles.map((r) => r.name)).toEqual(['Moderator', 'Engineer']);

    const dave = getMemberHierarchyProfile(snapshot, 'dave');
    expect(dave.rankPosition).toBe(4);
    expect(dave.rankLabel).toBe('Member');
  });

  it('formats active duration compactly and maps all 4 activity statuses to COLORS tokens', () => {
    expect(formatActiveDuration(10_000, 10_000)).toBe('0s');
    expect(formatActiveDuration(10_000, 52_000)).toBe('42s');
    expect(formatActiveDuration(0, 245_000)).toBe('4m 05s');
    expect(formatActiveDuration(0, 7_380_000)).toBe('2h 03m');

    for (const status of ['working', 'idle', 'afk', 'dnd'] as const) {
      expect(ACTIVITY_STATUS_META[status].colorToken in COLORS).toBe(true);
    }
  });

  it('preserves joinedAt and activityStatus across 20Hz position updates', () => {
    const store = useRoomStore.getState();
    store.resetSession();
    store.upsertRemotePeer({
      userId: 'peer-1',
      displayName: 'Maya',
      x: 100,
      y: 100,
      joinedAt: 123_456,
      activityStatus: 'working',
      lastSeq: 0,
      lastTs: 1,
    });
    store.setPeerActivity('peer-1', 'dnd', 200_000);
    store.applyRemotePosition('peer-1', 150, 160, 2, 250_000);

    const peer = useRoomStore.getState().remotePeers['peer-1'];
    expect(peer?.joinedAt).toBe(123_456);
    expect(peer?.activityStatus).toBe('dnd');
    expect(peer?.x).toBe(150);
    expect(peer?.y).toBe(160);
    store.resetSession();
  });
});
