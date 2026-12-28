/**
 * @fileoverview Vitest unit tests verifying R1.5 bidirectional mutual block:
 * - Blocking `A -> B` severs LiveKit SFU subscriptions BOTH ways (`A <-> B`).
 * - `B` CANNOT remove `A`'s initiated block; only `A` may lift it.
 * - If both block each other, lifting `A`'s keeps the barrier until `B` lifts too.
 * @module @collab/web/tests/unit/mutual-block
 * @see R1.5 — Universal personal mutual mute/block
 */

import { describe, expect, it } from 'vitest';
import { computeSubscriptionUpdates } from '../../../server/src/services/livekitIsolation';
import { createMutualBlockRelay, makeBlockPairKey } from '../../../server/src/sockets/block.socket';

describe('MutualBlockRelay & SFU isolation (R1.5)', () => {
  const fakeIo = { to: () => ({ emit: () => {} }) } as never;

  it('enforces symmetric bidirectional block and prevents target from unblocking initiator', () => {
    const memberships = new Map();
    const relay = createMutualBlockRelay(fakeIo, memberships);

    expect(makeBlockPairKey('alice', 'bob')).toBe(makeBlockPairKey('bob', 'alice'));
    expect(relay.addBlock('hq', 'alice', 'bob').ok).toBe(true);
    expect(relay.isMutuallyBlocked('hq', 'alice', 'bob')).toBe(true);
    expect(relay.isMutuallyBlocked('hq', 'bob', 'alice')).toBe(true);

    // Bob CANNOT lift Alice's initiated block!
    expect(relay.removeBlock('hq', 'bob', 'alice').ok).toBe(false);
    expect(relay.isMutuallyBlocked('hq', 'alice', 'bob')).toBe(true);

    // If Bob ALSO blocks Alice, Alice lifting hers keeps the mutual barrier active.
    relay.addBlock('hq', 'bob', 'alice');
    relay.removeBlock('hq', 'alice', 'bob');
    expect(relay.isMutuallyBlocked('hq', 'alice', 'bob')).toBe(true);

    // Barrier clears only once Bob removes his block too.
    relay.removeBlock('hq', 'bob', 'alice');
    expect(relay.isMutuallyBlocked('hq', 'alice', 'bob')).toBe(false);
  });

  it('unsubscribes LiveKit audio/video tracks in BOTH directions for mutually blocked pairs', () => {
    const updates = computeSubscriptionUpdates(
      [
        { identity: 'alice', privateZoneId: null, isAuthorizedInZone: true, publishedTrackSids: ['tA'] },
        { identity: 'bob', privateZoneId: null, isAuthorizedInZone: true, publishedTrackSids: ['tB'] },
        { identity: 'carol', privateZoneId: null, isAuthorizedInZone: true, publishedTrackSids: ['tC'] },
      ],
      (u1, u2) =>
        (u1 === 'alice' && u2 === 'bob') || (u1 === 'bob' && u2 === 'alice'),
    );

    const aliceDeny = updates.find((u) => u.subscriberIdentity === 'alice' && !u.subscribe);
    const bobDeny = updates.find((u) => u.subscriberIdentity === 'bob' && !u.subscribe);
    const carolAllow = updates.find((u) => u.subscriberIdentity === 'carol' && u.subscribe);

    expect(aliceDeny?.trackSids).toEqual(['tB']);
    expect(bobDeny?.trackSids).toEqual(['tA']);
    expect(carolAllow?.trackSids).toEqual(['tA', 'tB']);
  });
});
