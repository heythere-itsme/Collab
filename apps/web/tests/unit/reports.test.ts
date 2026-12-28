/**
 * @fileoverview Vitest unit tests verifying R1.6 universal reporting invariants:
 * - Server captures authoritative evidence snapshots (chat/poster) rather than
 *   trusting client payloads.
 * - Non-moderators cannot read the report queue.
 * - Optional `alsoBlockUser` chains cleanly into R1.5 mutual blocking.
 * @module @collab/web/tests/unit/reports
 * @see R1.6 — Universal reporting system & moderation queue
 */

import { describe, expect, it } from 'vitest';
import { createMutualBlockRelay } from '../../../server/src/sockets/block.socket';
import { createReportsRelay } from '../../../server/src/sockets/reports.socket';
import { RoomAccessStore } from '../../../server/src/state/roomAccessStore';

describe('ReportsRelay (R1.6 server evidence & privacy)', () => {
  it('captures server-side evidence, blocks non-moderators from queue, and chains mutual block', () => {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const fakeSocket = {
      id: 'sock-reporter',
      on: (event: string, fn: (...args: unknown[]) => void) => handlers.set(event, fn),
    } as never;
    const fakeIo = { to: () => ({ emit: () => {} }) } as never;
    const memberships = new Map([['sock-reporter', { socketId: 'sock-reporter', roomId: 'hq', userId: 'alice' }]]);
    const rooms = new Map([
      [
        'hq',
        new Map([
          ['alice', { userId: 'alice', displayName: 'Alice', transform: { position: { x: 0, y: 0 } }, joinedAt: 1 }],
          ['bob', { userId: 'bob', displayName: 'Bob', transform: { position: { x: 0, y: 0 } }, joinedAt: 1 }],
        ]),
      ],
    ]);

    const accessStore = new RoomAccessStore('test-secret-32-chars-minimum!!!!');
    accessStore.ensureMemberOnJoin('hq', 'creator');
    accessStore.ensureMemberOnJoin('hq', 'alice');
    accessStore.ensureMemberOnJoin('hq', 'bob');

    const blockRelay = createMutualBlockRelay(fakeIo, memberships);
    const reportsRelay = createReportsRelay(fakeIo, rooms, memberships, {
      accessStore,
      blockRelay,
      findChatMessage: (_roomId, msgId) =>
        msgId === 'm-1'
          ? {
              id: 'm-1',
              roomId: 'hq',
              senderId: 'bob',
              senderName: 'Bob',
              scope: 'global',
              channel: 'global',
              body: 'server-authoritative-quote',
              tags: [],
              mentions: [],
              sentAt: 100,
            }
          : null,
      findPoster: () => null,
    });

    reportsRelay.registerSocket(fakeSocket);
    let submitAck: { ok: boolean; reportId?: string } | undefined;
    handlers.get('report:submit')?.(
      {
        targetType: 'chat_message',
        targetId: 'm-1',
        category: 'harassment',
        description: 'offensive message',
        alsoBlockUser: true,
      },
      (res: { ok: boolean; reportId?: string }) => {
        submitAck = res;
      },
    );

    expect(submitAck?.ok).toBe(true);
    expect(blockRelay.isMutuallyBlocked('hq', 'alice', 'bob')).toBe(true);

    // Non-moderator Alice cannot view the queue
    expect(reportsRelay.getReportsForMod('hq', 'alice')).toEqual([]);

    // Creator sees authoritative server evidence snapshot including exact channel
    const queue = reportsRelay.getReportsForMod('hq', 'creator');
    expect(queue).toHaveLength(1);
    expect(queue[0]?.evidenceSnapshot.body).toBe('server-authoritative-quote');
    expect(queue[0]?.evidenceSnapshot.authorName).toBe('Bob');
    expect(queue[0]?.evidenceSnapshot.channel).toBe('global');
  });
});
