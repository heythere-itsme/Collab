/**
 * @fileoverview Vitest unit tests verifying F1.2 private-room SFU subscription
 * isolation matrices and F1.4 signed deep-link invite token security invariants.
 * @module @collab/web/tests/unit/private-room-acl
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 * @see F1.4 — Unified Share button & signed deep-link invites
 */

import { describe, expect, it } from 'vitest';
import { createInviteStore } from '../../../server/src/routes/invite.route';
import { computeSubscriptionUpdates } from '../../../server/src/services/livekitIsolation';
import { loadServerFloorplanZones } from '../../../server/src/sockets/privateRoom.socket';

describe('F1.2 SFU-level private-room subscription isolation', () => {
  it('blocks unauthorized outsiders from subscribing to locked private-room tracks', () => {
    const updates = computeSubscriptionUpdates([
      {
        identity: 'owner',
        privateZoneId: 'private-vault-a',
        isAuthorizedInZone: true,
        publishedTrackSids: ['TR_OWNER_AUDIO'],
      },
      {
        identity: 'guest',
        privateZoneId: 'private-vault-a',
        isAuthorizedInZone: true,
        publishedTrackSids: ['TR_GUEST_AUDIO'],
      },
      {
        identity: 'outsider',
        privateZoneId: null,
        isAuthorizedInZone: true,
        publishedTrackSids: ['TR_OUT_AUDIO'],
      },
    ]);

    const outsiderDeny = updates.find(
      (u) => u.subscriberIdentity === 'outsider' && u.subscribe === false,
    );
    expect(outsiderDeny?.trackSids).toEqual(['TR_OWNER_AUDIO', 'TR_GUEST_AUDIO']);

    const ownerAllow = updates.find(
      (u) => u.subscriberIdentity === 'owner' && u.subscribe === true,
    );
    expect(ownerAllow?.trackSids).toEqual(['TR_GUEST_AUDIO']);
    const ownerDeny = updates.find(
      (u) => u.subscriberIdentity === 'owner' && u.subscribe === false,
    );
    expect(ownerDeny?.trackSids).toEqual(['TR_OUT_AUDIO']);
  });

  it('loads private_invite pods, doorColliders, and gateTriggers from the expanded 80x56 floorplan', () => {
    const zones = loadServerFloorplanZones();
    const pod1 = zones.find((z) => z.zoneId === 'private-pod-1');
    expect(pod1?.kind).toBe('private_invite');
    expect(pod1?.doorCollider?.name).toBe('door_private_pod_1');
    expect(pod1?.gateTrigger?.name).toBe('trigger_private_pod_1');
  });
});

describe('F1.4 Signed deep-link invite tokens', () => {
  it('validates HMAC signatures, expiry, max-use limits, revocation, and rejects tampering', () => {
    let clock = 10_000;
    const granted: Array<{ room: string; zone: string; user: string }> = [];
    const store = createInviteStore('super-secret-signing-key-1234', {
      now: () => clock,
      onGrantAccess: (room, zone, user) => granted.push({ room, zone, user }),
    });

    const created = store.create({
      roomName: 'hq',
      zoneId: 'private-vault-a',
      createdBy: 'owner',
      expiresInSeconds: 300,
      maxUses: 1,
    });

    // Valid token validates cleanly
    expect(store.validate(created.token, 'hq', 'private-vault-a').valid).toBe(true);
    // Tampered token rejected
    expect(store.validate(`${created.token}x`, 'hq', 'private-vault-a').valid).toBe(false);
    // Wrong room/zone rejected
    expect(store.validate(created.token, 'other', 'private-vault-a').valid).toBe(false);
    // Raw unsigned token rejected
    expect(store.validate('private=true', 'hq', 'private-vault-a').valid).toBe(false);

    // Single-use redemption grants ACL and exhausts token
    expect(store.redeem(created.token, 'alice', 'hq', 'private-vault-a').valid).toBe(true);
    expect(granted).toEqual([{ room: 'hq', zone: 'private-vault-a', user: 'alice' }]);
    expect(store.redeem(created.token, 'bob', 'hq', 'private-vault-a').valid).toBe(false);

    // Expiry check
    const timed = store.create({
      roomName: 'hq',
      zoneId: 'private-vault-b',
      createdBy: 'owner',
      expiresInSeconds: 60,
    });
    clock += 61_000;
    expect(store.validate(timed.token, 'hq', 'private-vault-b').valid).toBe(false);

    // Revocation check
    const revocable = store.create({
      roomName: 'hq',
      zoneId: 'private-vault-a',
      createdBy: 'owner',
      expiresInSeconds: 3600,
    });
    expect(store.revoke(revocable.token)).toBe(true);
    expect(store.validate(revocable.token, 'hq', 'private-vault-a').valid).toBe(false);
  });
});
