/**
 * @fileoverview Server-authoritative bidirectional mutual mute/block relay
 * (`blockedPairs` keyed symmetrically). If `A` blocks `B`, communication is
 * severed BOTH ways (`A ↔ B`) across LiveKit SFU subscriptions, chat delivery,
 * chat history, `@mentions`, replies, invites, knocks, and emoji bursts.
 * Only the initiator (`A`) may remove their own block (`B` cannot lift it).
 * @module @collab/server/sockets/block
 * @see R1.5 — Universal personal mutual mute/block
 */

import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { ActiveSocketMembership } from './chat.socket.js';

const TargetUserSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
});

export function makeBlockPairKey(userA: string, userB: string): string {
  return userA < userB ? `${userA}::${userB}` : `${userB}::${userA}`;
}

export interface MutualBlockRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly addBlock: (
    roomId: string,
    initiatorId: string,
    targetUserId: string,
    skipPersist?: boolean,
  ) => { ok: boolean; error?: string };
  readonly removeBlock: (
    roomId: string,
    initiatorId: string,
    targetUserId: string,
    skipPersist?: boolean,
  ) => { ok: boolean; error?: string };
  readonly seedBlockPair: (roomId: string, blockerId: string, blockedId: string) => void;
  readonly isMutuallyBlocked: (roomId: string, userA: string, userB: string) => boolean;
  readonly getBlockedByUser: (roomId: string, userId: string) => string[];
  readonly getMutuallyBlockedPeers: (roomId: string, userId: string) => string[];
}

export interface MutualBlockRelayOptions {
  readonly onPairChanged?: (roomId: string) => void;
  readonly onBlockPersisted?: (initiatorId: string, targetUserId: string, added: boolean) => void;
}

/**
 * Creates a symmetric room-scoped mutual block manager.
 *
 * WHY (R1.5): Tracking `initiators: Set<string>` per symmetric pair ensures:
 * 1) Both `A` and `B` are cut off immediately whenever either blocks the other.
 * 2) `B` can NEVER undo `A`'s block — only `A` can remove `A`'s own initiation.
 * 3) If BOTH `A` and `B` blocked each other, removing `A`'s block keeps the
 *    mutual barrier active until `B` also removes theirs.
 */
export function createMutualBlockRelay(
  io: SocketIOServer,
  memberships: ReadonlyMap<string, ActiveSocketMembership>,
  options: MutualBlockRelayOptions = {},
): MutualBlockRelay {
  // Map: roomId -> pairKey -> Set of initiator userIds
  const roomPairs = new Map<string, Map<string, Set<string>>>();

  const getRoomMap = (roomId: string): Map<string, Set<string>> => {
    let map = roomPairs.get(roomId);
    if (!map) {
      map = new Map();
      roomPairs.set(roomId, map);
    }
    return map;
  };

  const getMutuallyBlockedPeers = (roomId: string, userId: string): string[] => {
    const map = roomPairs.get(roomId);
    if (!map) return [];
    const peers = new Set<string>();
    for (const [key, initiators] of map) {
      if (initiators.size === 0) continue;
      const [a, b] = key.split('::');
      if (a === userId && b) peers.add(b);
      else if (b === userId && a) peers.add(a);
    }
    return Array.from(peers);
  };

  const getBlockedByUser = (roomId: string, userId: string): string[] => {
    const map = roomPairs.get(roomId);
    if (!map) return [];
    const list: string[] = [];
    for (const [key, initiators] of map) {
      if (!initiators.has(userId)) continue;
      const [a, b] = key.split('::');
      if (a === userId && b) list.push(b);
      else if (b === userId && a) list.push(a);
    }
    return list;
  };

  const emitUserBlockState = (roomId: string, userId: string): void => {
    for (const [socketId, m] of memberships) {
      if (m.roomId === roomId && m.userId === userId) {
        io.to(socketId).emit('block:state', {
          blockedByMe: getBlockedByUser(roomId, userId),
          mutuallyBlocked: getMutuallyBlockedPeers(roomId, userId),
        });
      }
    }
  };

  const addBlock = (
    roomId: string,
    initiatorId: string,
    targetUserId: string,
    skipPersist = false,
  ): { ok: boolean; error?: string } => {
    if (initiatorId === targetUserId) {
      return { ok: false, error: 'You cannot block yourself.' };
    }
    const map = getRoomMap(roomId);
    const key = makeBlockPairKey(initiatorId, targetUserId);
    let initiators = map.get(key);
    if (!initiators) {
      initiators = new Set();
      map.set(key, initiators);
    }
    initiators.add(initiatorId);

    emitUserBlockState(roomId, initiatorId);
    emitUserBlockState(roomId, targetUserId);
    options.onPairChanged?.(roomId);
    if (!skipPersist) {
      options.onBlockPersisted?.(initiatorId, targetUserId, true);
    }
    return { ok: true };
  };

  const removeBlock = (
    roomId: string,
    initiatorId: string,
    targetUserId: string,
    skipPersist = false,
  ): { ok: boolean; error?: string } => {
    const map = getRoomMap(roomId);
    const key = makeBlockPairKey(initiatorId, targetUserId);
    const initiators = map.get(key);
    if (!initiators || !initiators.has(initiatorId)) {
      return { ok: false, error: 'You did not initiate a block on this user.' };
    }
    initiators.delete(initiatorId);
    if (initiators.size === 0) {
      map.delete(key);
    }

    emitUserBlockState(roomId, initiatorId);
    emitUserBlockState(roomId, targetUserId);
    options.onPairChanged?.(roomId);
    if (!skipPersist) {
      options.onBlockPersisted?.(initiatorId, targetUserId, false);
    }
    return { ok: true };
  };

  const seedBlockPair = (roomId: string, blockerId: string, blockedId: string): void => {
    if (blockerId === blockedId) return;
    const map = getRoomMap(roomId);
    const key = makeBlockPairKey(blockerId, blockedId);
    let initiators = map.get(key);
    if (!initiators) {
      initiators = new Set();
      map.set(key, initiators);
    }
    initiators.add(blockerId);
  };

  const isMutuallyBlocked = (roomId: string, userA: string, userB: string): boolean => {
    if (userA === userB) return false;
    const map = roomPairs.get(roomId);
    if (!map) return false;
    const initiators = map.get(makeBlockPairKey(userA, userB));
    return Boolean(initiators && initiators.size > 0);
  };

  const registerSocket = (socket: Socket): void => {
    socket.on('block:list', (ack?: (res: { blockedByMe: string[]; mutuallyBlocked: string[] }) => void) => {
      const m = memberships.get(socket.id);
      if (!m) {
        ack?.({ blockedByMe: [], mutuallyBlocked: [] });
        return;
      }
      ack?.({
        blockedByMe: getBlockedByUser(m.roomId, m.userId),
        mutuallyBlocked: getMutuallyBlockedPeers(m.roomId, m.userId),
      });
    });

    socket.on('block:add', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const m = memberships.get(socket.id);
      const parsed = TargetUserSchema.safeParse(raw);
      if (!m || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid block request.' });
        return;
      }
      ack?.(addBlock(m.roomId, m.userId, parsed.data.targetUserId));
    });

    socket.on('block:remove', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const m = memberships.get(socket.id);
      const parsed = TargetUserSchema.safeParse(raw);
      if (!m || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid unblock request.' });
        return;
      }
      ack?.(removeBlock(m.roomId, m.userId, parsed.data.targetUserId));
    });
  };

  return {
    registerSocket,
    addBlock,
    removeBlock,
    seedBlockPair,
    isMutuallyBlocked,
    getBlockedByUser,
    getMutuallyBlockedPeers,
  };
}
