/**
 * @fileoverview Socket.IO room relay wiring join/leave, heartbeat reaping,
 * private-room ACLs + dynamic private rooms (F1.2 / R1.2), multi-channel chat
 * (F1.3), Creator-only RBAC + audit trail (R1.1), billboard posters (R1.3),
 * moderation suite + LiveKit enforcement (R1.4), bidirectional mutual block
 * (R1.5), and universal reporting (R1.6).
 * @module @collab/server/sockets/room
 * @see Step 1.3–3.2 — Core Socket.IO room relay & ghost reaping
 * @see F1.1–F1.3 — Multi-room topology, private-room ACLs, tagged chat
 * @see R1.1–R1.6 — RBAC, dynamic rooms, posters, moderation, block, reports
 */

import {
  ActivityStatusSchema,
  ParticipantTransformSchema,
  RoomEventSchema,
  type RoomJoinEvent,
  type RoomLeaveEvent,
  type RoomMember,
  type RoomMoveEvent,
  type RoomSnapshotEvent,
} from '@collab/shared';
import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import {
  createSocketAuthMiddleware,
  type SupabaseTokenVerifier,
  type VerifiedAuthContext,
} from '../auth/verifySupabaseToken.js';
import type { RoomAccessRepository } from '../db/roomAccessRepository.js';
import type { UserRepository } from '../db/userRepository.js';
import { RoomAccessStore } from '../state/roomAccessStore.js';
import { createMutualBlockRelay } from './block.socket.js';
import {
  createProximityChatRelay,
  type ActiveSocketMembership,
  type ChatSocketOptions,
} from './chat.socket.js';
import { createModerationRelay } from './moderation.socket.js';
import { createPostersRelay } from './posters.socket.js';
import {
  createPrivateRoomRelay,
  type PrivateRoomRelay,
  type PrivateRoomRelayOptions,
} from './privateRoom.socket.js';
import { createReportsRelay } from './reports.socket.js';
import { createRolesRelay } from './roles.socket.js';

export const DEFAULT_PING_INTERVAL_MS = 10_000;
export const DEFAULT_PING_TIMEOUT_MS = 10_000;
export const DEFAULT_STALE_MEMBER_TIMEOUT_MS = 35_000;
export const DEFAULT_REAPER_INTERVAL_MS = 10_000;

const SafeIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);

export const JoinPayloadSchema = z.object({
  roomId: SafeIdentifierSchema,
  userId: SafeIdentifierSchema,
  displayName: z.string().trim().min(1).max(64),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  creatorToken: z.string().max(300).optional(),
  transform: ParticipantTransformSchema.optional(),
});

export const LeavePayloadSchema = z.object({
  roomId: SafeIdentifierSchema,
  userId: SafeIdentifierSchema,
});

const SeatPayloadSchema = z.object({
  seatId: z.string().min(1).max(64).nullable(),
});

const EmojiPayloadSchema = z.object({
  emoji: z.string().min(1).max(8),
});

const ActivityPayloadSchema = z.object({
  status: ActivityStatusSchema,
});

export interface RoomSocketOptions {
  readonly corsOrigins: readonly string[];
  readonly accessStore?: RoomAccessStore;
  readonly authVerifier?: SupabaseTokenVerifier | null;
  readonly userRepo?: UserRepository | null;
  readonly roomAccessRepo?: RoomAccessRepository | null;
  readonly chat?: ChatSocketOptions;
  readonly privateRooms?: PrivateRoomRelayOptions;
  readonly pingIntervalMs?: number;
  readonly pingTimeoutMs?: number;
  readonly staleMemberTimeoutMs?: number;
  readonly reaperIntervalMs?: number;
  readonly now?: () => number;
}

export interface AttachedRoomSocketServer {
  readonly io: SocketIOServer;
  readonly privateRoomRelay: PrivateRoomRelay;
  readonly accessStore: RoomAccessStore;
  readonly disconnectUserEverywhere: (userId: string) => Promise<void>;
  readonly applyExternalBlockChange: (blockerId: string, blockedId: string, added: boolean) => void;
}

function makeUserKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

export function attachRoomSocketServer(
  httpServer: HttpServer,
  options: RoomSocketOptions,
): AttachedRoomSocketServer {
  const now = options.now ?? (() => Date.now());
  const staleTimeoutMs = options.staleMemberTimeoutMs ?? DEFAULT_STALE_MEMBER_TIMEOUT_MS;
  const reaperIntervalMs = options.reaperIntervalMs ?? DEFAULT_REAPER_INTERVAL_MS;

  const io = new SocketIOServer(httpServer, {
    pingInterval: options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS,
    pingTimeout: options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS,
    cors: {
      origin: [...options.corsOrigins],
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  // WHY (DB1.4): Enforce Supabase JWT verification during the Socket.IO
  // handshake whenever Supabase mode is active.
  if (options.authVerifier) {
    io.use(createSocketAuthMiddleware(options.authVerifier));
  }

  const rooms = new Map<string, Map<string, RoomMember>>();
  const memberships = new Map<string, ActiveSocketMembership>();
  const userToSocket = new Map<string, string>();
  const lastSeenAt = new Map<string, number>();

  const accessStore =
    options.accessStore ?? new RoomAccessStore('ephemeral-dev-secret-change-in-prod', { now });

  // Mutual block relay references privateRoomRelay lazily via callback below.
  let privateRoomRelayRef: PrivateRoomRelay | null = null;
  let emitSnapshotToSocketRef: (socket: Socket, roomId: string, viewerUserId: string) => void =
    () => undefined;
  const blockRelay = createMutualBlockRelay(io, memberships, {
    onPairChanged: (roomId) => {
      privateRoomRelayRef?.syncIsolation(roomId);
    },
    onBlockPersisted: (initiatorId, targetUserId, added) => {
      if (!options.userRepo) return;
      const task = added
        ? options.userRepo.addBlock(initiatorId, targetUserId)
        : options.userRepo.removeBlock(initiatorId, targetUserId);
      void task.catch((err: unknown) => {
        console.warn('[block] persist failed:', err instanceof Error ? err.message : String(err));
      });
    },
  });

  const privateRoomRelay = createPrivateRoomRelay(io, rooms, memberships, {
    ...options.privateRooms,
    canCreateDynamicRoom: (roomId, userId) =>
      accessStore.hasPermission(roomId, userId, 'create_private_room'),
    isMutuallyBlocked: (roomId, a, b) => blockRelay.isMutuallyBlocked(roomId, a, b),
    onAudit: (roomId, actorId, actorName, action, targetId, details) => {
      accessStore.appendAudit(roomId, actorId, actorName, action, targetId, details);
    },
    onAccessGranted: (roomId, userId) => {
      const sid = userToSocket.get(makeUserKey(roomId, userId));
      const targetSocket = sid ? io.sockets.sockets.get(sid) : undefined;
      if (targetSocket) {
        emitSnapshotToSocketRef(targetSocket, roomId, userId);
      }
    },
    onVisibilityChanged: (roomId, zoneId, occupantIds) => {
      // WHY (P1.3 anti-peek): When a pod locks or updates visibility, push a
      // filtered snapshot to unauthorized outsiders so cached interior sprites
      // and coordinates are purged immediately (zero frozen ghosts under fog).
      const occSet = new Set(occupantIds);
      for (const [sid, candidate] of memberships) {
        if (candidate.roomId !== roomId) continue;
        if (occSet.has(candidate.userId)) continue;
        if (privateRoomRelayRef?.isAuthorizedForZone(roomId, zoneId, candidate.userId)) continue;
        const targetSocket = io.sockets.sockets.get(sid);
        if (targetSocket) {
          emitSnapshotToSocketRef(targetSocket, roomId, candidate.userId);
        }
      }
    },
  });
  privateRoomRelayRef = privateRoomRelay;

  const chatRelay = createProximityChatRelay(io, rooms, memberships, {
    ...options.chat,
    isAuthorizedForPrivateZone: (roomId, zoneId, userId) =>
      privateRoomRelay.isAuthorizedForZone(roomId, zoneId, userId),
    isDynamicRoomMember: (roomId, dynId, userId) =>
      privateRoomRelay.isDynamicRoomMember(roomId, dynId, userId),
    isMutuallyBlocked: (roomId, a, b) => blockRelay.isMutuallyBlocked(roomId, a, b),
    getSlowModeSeconds: (roomId) => accessStore.getChatSlowMode(roomId),
    // R1.4: Restrict Announcements channel posts to Creator / `manage_announcements`.
    canPostAnnouncement: (roomId, userId) =>
      accessStore.hasPermission(roomId, userId, 'manage_announcements'),
  });

  const rolesRelay = createRolesRelay(io, rooms, memberships, accessStore);
  const postersRelay = createPostersRelay(io, rooms, memberships, accessStore, { now });

  const disconnectUser = (roomId: string, userId: string): void => {
    const socketId = userToSocket.get(makeUserKey(roomId, userId));
    if (!socketId) return;
    const targetSocket = io.sockets.sockets.get(socketId);
    chatRelay.cleanupSocket(socketId);
    removeMembershipBySocketId(socketId, true, false);
    targetSocket?.disconnect(true);
  };

  const moderationRelay = createModerationRelay(io, rooms, memberships, {
    accessStore,
    isolation: privateRoomRelay.isolation,
    broadcastAccessSnapshot: (roomId) => rolesRelay.broadcastAccessSnapshot(roomId),
    disconnectUser,
    deleteMessageById: (roomId, channel, messageId) =>
      chatRelay.deleteMessageById(roomId, channel, messageId),
  });

  const reportsRelay = createReportsRelay(io, rooms, memberships, {
    accessStore,
    blockRelay,
    findChatMessage: (roomId, messageId) => chatRelay.findMessageById(roomId, messageId),
    findPoster: (roomId, posterId) => postersRelay.getPosterById(roomId, posterId),
    now,
  });

  const emitSnapshotToSocket = (socket: Socket, roomId: string, viewerUserId: string): void => {
    const roomMembers = rooms.get(roomId);
    const visibleMembers = roomMembers
      ? Array.from(roomMembers.values()).filter((member) => {
          if (member.userId === viewerUserId) return true;
          const privateZone = privateRoomRelay.getPrivateZoneOfUser(roomId, member.userId);
          if (!privateZone || !privateRoomRelay.isZoneLocked(roomId, privateZone)) return true;
          return privateRoomRelay.isAuthorizedForZone(roomId, privateZone, viewerUserId);
        })
      : [];

    const snapshotEvent: RoomSnapshotEvent = {
      type: 'room:snapshot',
      roomId,
      members: visibleMembers,
      timestamp: now(),
    };
    socket.emit('room:snapshot', snapshotEvent);
    socket.emit('room:event', snapshotEvent);
  };
  emitSnapshotToSocketRef = emitSnapshotToSocket;

  const removeMembershipBySocketId = (
    socketId: string,
    emitLeave: boolean,
    isReconnectSwap = false,
  ): void => {
    const membership = memberships.get(socketId);
    if (!membership) {
      lastSeenAt.delete(socketId);
      return;
    }

    memberships.delete(socketId);
    lastSeenAt.delete(socketId);

    const liveSocket = io.sockets.sockets.get(socketId);
    if (liveSocket) {
      void liveSocket.leave(membership.roomId);
    }

    const userKey = makeUserKey(membership.roomId, membership.userId);
    if (userToSocket.get(userKey) !== socketId) {
      return;
    }

    userToSocket.delete(userKey);
    privateRoomRelay.onUserLeave(membership.roomId, membership.userId, isReconnectSwap);
    if (!isReconnectSwap && options.userRepo) {
      // WHY (DB1.2): Flush the user's coalesced last position strictly on leave/disconnect.
      void options.userRepo.flushUserCheckpoint(membership.userId).catch(() => undefined);
    }

    const roomMembers = rooms.get(membership.roomId);
    if (roomMembers) {
      roomMembers.delete(membership.userId);
      if (roomMembers.size === 0) {
        rooms.delete(membership.roomId);
      }
    }

    if (emitLeave) {
      const leaveEvent: RoomLeaveEvent = {
        type: 'room:leave',
        roomId: membership.roomId,
        userId: membership.userId,
        timestamp: now(),
      };
      io.to(membership.roomId).emit('room:event', leaveEvent);
      io.to(membership.roomId).emit('room:leave', leaveEvent);
    }
  };

  const reaperTimer = setInterval(() => {
    const cutoff = now() - staleTimeoutMs;
    for (const [socketId, lastSeen] of lastSeenAt) {
      if (lastSeen < cutoff) {
        const staleSocket = io.sockets.sockets.get(socketId);
        chatRelay.cleanupSocket(socketId);
        removeMembershipBySocketId(socketId, true, false);
        staleSocket?.disconnect(true);
      }
    }
  }, reaperIntervalMs);
  reaperTimer.unref?.();

  io.on('close', () => {
    clearInterval(reaperTimer);
    privateRoomRelay.dispose();
    postersRelay.dispose();
    options.userRepo?.dispose();
  });

  io.on('connection', (socket: Socket) => {
    lastSeenAt.set(socket.id, now());

    socket.on('room:heartbeat', () => {
      lastSeenAt.set(socket.id, now());
    });

    socket.on(
      'room:join',
      (
        rawPayload: unknown,
        ack?: (res: {
          ok: boolean;
          error?: string;
          isCreator?: boolean;
          creatorToken?: string;
        }) => void,
      ) => {
        const parsed = JoinPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid room:join payload' });
          return;
        }

        const { roomId, displayName, colorHex, transform, creatorToken } = parsed.data;
        // WHY (DB1.4): Bind verified JWT `userId` and ignore any client-supplied userId.
        const socketAuth = socket.data.auth as VerifiedAuthContext | undefined;
        const userId = socketAuth?.userId ?? parsed.data.userId;

        const completeJoin = (): void => {
          // R1.4: Enforce persistent bans and kick rejoin cooldowns on Socket.IO handshake.
          const restriction = accessStore.checkJoinRestriction(roomId, userId);
          if (!restriction.allowed) {
            ack?.({ ok: false, error: restriction.reason });
            return;
          }

          const timestamp = now();
          lastSeenAt.set(socket.id, timestamp);

          const prevMembership = memberships.get(socket.id);
          if (prevMembership && prevMembership.roomId !== roomId) {
            chatRelay.cleanupSocket(socket.id);
            removeMembershipBySocketId(socket.id, true, false);
          }

          const userKey = makeUserKey(roomId, userId);
          const existingSocketId = userToSocket.get(userKey);
          const isReconnectReplacement =
            existingSocketId !== undefined && existingSocketId !== socket.id;
          if (isReconnectReplacement && existingSocketId) {
            chatRelay.cleanupSocket(existingSocketId);
            memberships.delete(existingSocketId);
            lastSeenAt.delete(existingSocketId);
            const oldSocket = io.sockets.sockets.get(existingSocketId);
            if (oldSocket) {
              void oldSocket.leave(roomId);
              oldSocket.disconnect(true);
            }
          }

          let roomMembers = rooms.get(roomId);
          if (!roomMembers) {
            roomMembers = new Map<string, RoomMember>();
            rooms.set(roomId, roomMembers);
          }

          const existingMember = roomMembers.get(userId);
          const rawPos = transform?.position ?? existingMember?.transform.position ?? { x: 1280, y: 896 };
          const enforced = privateRoomRelay.enforceMovement(roomId, userId, rawPos);
          const member: RoomMember = {
            userId,
            displayName,
            ...(colorHex !== undefined ? { colorHex } : {}),
            transform: {
              ...(transform ?? existingMember?.transform ?? {}),
              position: enforced.position,
            },
            seatId: existingMember?.seatId ?? null,
            joinedAt: existingMember?.joinedAt ?? timestamp,
            activityStatus: existingMember?.activityStatus ?? 'working',
            lastActiveAt: existingMember?.lastActiveAt ?? timestamp,
          };

          roomMembers.set(userId, member);
          memberships.set(socket.id, { socketId: socket.id, roomId, userId });
          userToSocket.set(userKey, socket.id);

          const creatorInfo = accessStore.ensureMemberOnJoin(roomId, userId, creatorToken);

          void socket.join(roomId);

          privateRoomRelay.onUserJoin(socket, roomId, userId, enforced.position);
          emitSnapshotToSocket(socket, roomId, userId);
          rolesRelay.broadcastAccessSnapshot(roomId);
          socket.emit('posters:snapshot', {
            roomId,
            posters: postersRelay.getPostersForRoom(roomId),
          });
          socket.emit('block:state', {
            blockedByMe: blockRelay.getBlockedByUser(roomId, userId),
            mutuallyBlocked: blockRelay.getMutuallyBlockedPeers(roomId, userId),
          });

          if (!isReconnectReplacement && !existingMember) {
            const joinEvent: RoomJoinEvent = {
              type: 'room:join',
              roomId,
              member,
              timestamp,
            };
            const joinZone = privateRoomRelay.getPrivateZoneOfUser(roomId, userId);
            const isHiddenJoin = Boolean(joinZone && privateRoomRelay.isZoneLocked(roomId, joinZone));
            for (const [candidateSocketId, candidate] of memberships) {
              if (candidate.roomId !== roomId || candidateSocketId === socket.id) continue;
              if (
                isHiddenJoin &&
                joinZone &&
                !privateRoomRelay.isAuthorizedForZone(roomId, joinZone, candidate.userId)
              ) {
                continue;
              }
              io.to(candidateSocketId).emit('room:join', joinEvent);
              io.to(candidateSocketId).emit('room:event', joinEvent);
            }
          }

          ack?.({
            ok: true,
            isCreator: creatorInfo.isCreator,
            ...(creatorInfo.issuedCreatorToken ? { creatorToken: creatorInfo.issuedCreatorToken } : {}),
          });
        };

        if (!options.roomAccessRepo && !options.userRepo) {
          completeJoin();
          return;
        }

        void (async () => {
          try {
            if (options.roomAccessRepo) {
              await options.roomAccessRepo.hydrateRoom(roomId, accessStore);
              const dbBan = await options.roomAccessRepo.checkActiveBan(roomId, userId);
              if (dbBan.banned) {
                ack?.({ ok: false, error: dbBan.reason });
                return;
              }
            }
            if (options.userRepo) {
              const pairs = await options.userRepo.getSymmetricBlockPairsForUsers([userId]);
              for (const pair of pairs) {
                blockRelay.seedBlockPair(roomId, pair.blockerId, pair.blockedId);
              }
              privateRoomRelay.syncIsolation(roomId);
            }
            completeJoin();
          } catch {
            completeJoin();
          }
        })();
      },
    );

    socket.on('room:sync', () => {
      const membership = memberships.get(socket.id);
      if (!membership) return;
      lastSeenAt.set(socket.id, now());
      emitSnapshotToSocket(socket, membership.roomId, membership.userId);
    });

    socket.on('room:seat', (rawPayload: unknown) => {
      const membership = memberships.get(socket.id);
      const parsed = SeatPayloadSchema.safeParse(rawPayload);
      if (!membership || !parsed.success) return;
      const member = rooms.get(membership.roomId)?.get(membership.userId);
      if (!member) return;
      rooms.get(membership.roomId)?.set(membership.userId, {
        ...member,
        seatId: parsed.data.seatId,
      });
      const privateZone = privateRoomRelay.getPrivateZoneOfUser(membership.roomId, membership.userId);
      const locked = Boolean(privateZone && privateRoomRelay.isZoneLocked(membership.roomId, privateZone));
      for (const [candidateSocketId, candidate] of memberships) {
        if (candidate.roomId !== membership.roomId) continue;
        // WHY (P1.3 anti-peek): Suppress sitting/standing state updates inside locked pods.
        if (
          locked &&
          privateZone &&
          candidate.userId !== membership.userId &&
          !privateRoomRelay.isAuthorizedForZone(membership.roomId, privateZone, candidate.userId)
        ) {
          continue;
        }
        io.to(candidateSocketId).emit('room:seat', {
          userId: membership.userId,
          seatId: parsed.data.seatId,
        });
      }
    });

    // P1.5: Broadcast validated activity status (working/idle/afk/dnd) with anti-peek filtering.
    socket.on('room:activity', (rawPayload: unknown) => {
      const membership = memberships.get(socket.id);
      const parsed = ActivityPayloadSchema.safeParse(rawPayload);
      if (!membership || !parsed.success) return;
      const member = rooms.get(membership.roomId)?.get(membership.userId);
      if (!member) return;
      const ts = now();
      rooms.get(membership.roomId)?.set(membership.userId, {
        ...member,
        activityStatus: parsed.data.status,
        lastActiveAt: ts,
      });
      const privateZone = privateRoomRelay.getPrivateZoneOfUser(membership.roomId, membership.userId);
      const locked = Boolean(privateZone && privateRoomRelay.isZoneLocked(membership.roomId, privateZone));
      for (const [candidateSocketId, candidate] of memberships) {
        if (candidate.roomId !== membership.roomId) continue;
        if (
          locked &&
          privateZone &&
          candidate.userId !== membership.userId &&
          !privateRoomRelay.isAuthorizedForZone(membership.roomId, privateZone, candidate.userId)
        ) {
          continue;
        }
        io.to(candidateSocketId).emit('room:activity', {
          userId: membership.userId,
          activityStatus: parsed.data.status,
          lastActiveAt: ts,
        });
      }
    });

    socket.on('room:emoji', (rawPayload: unknown) => {
      const membership = memberships.get(socket.id);
      const parsed = EmojiPayloadSchema.safeParse(rawPayload);
      if (!membership || !parsed.success) return;
      const privateZone = privateRoomRelay.getPrivateZoneOfUser(membership.roomId, membership.userId);
      const locked = Boolean(privateZone && privateRoomRelay.isZoneLocked(membership.roomId, privateZone));
      // R1.5 + P1.3: Suppress floating emoji reactions for mutually blocked peers & locked pod outsiders.
      for (const [candidateSocketId, candidate] of memberships) {
        if (candidate.roomId !== membership.roomId) continue;
        if (
          candidate.userId !== membership.userId &&
          blockRelay.isMutuallyBlocked(membership.roomId, membership.userId, candidate.userId)
        ) {
          continue;
        }
        if (
          locked &&
          privateZone &&
          candidate.userId !== membership.userId &&
          !privateRoomRelay.isAuthorizedForZone(membership.roomId, privateZone, candidate.userId)
        ) {
          continue;
        }
        io.to(candidateSocketId).emit('room:emoji', {
          userId: membership.userId,
          emoji: parsed.data.emoji,
        });
      }
    });

    socket.on(
      'room:leave',
      (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const parsed = LeavePayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid room:leave payload' });
          return;
        }
        chatRelay.cleanupSocket(socket.id);
        removeMembershipBySocketId(socket.id, true, false);
        ack?.({ ok: true });
      },
    );

    privateRoomRelay.registerSocket(socket);
    chatRelay.registerSocket(socket);
    blockRelay.registerSocket(socket);
    rolesRelay.registerSocket(socket);
    postersRelay.registerSocket(socket);
    moderationRelay.registerSocket(socket);
    reportsRelay.registerSocket(socket);

    socket.on('room:event', (rawPayload: unknown) => {
      const membership = memberships.get(socket.id);
      if (!membership) return;
      lastSeenAt.set(socket.id, now());

      const parsed = RoomEventSchema.safeParse(rawPayload);
      if (!parsed.success) return;

      const event = parsed.data;
      if (event.roomId !== membership.roomId) return;

      if (event.type === 'room:move') {
        const moveEvent: RoomMoveEvent = event;
        if (moveEvent.userId !== membership.userId) return;

        const enforced = privateRoomRelay.enforceMovement(
          membership.roomId,
          membership.userId,
          moveEvent.transform.position,
        );
        const member = rooms.get(membership.roomId)?.get(membership.userId);
        const resolvedTransform = { ...moveEvent.transform, position: enforced.position };
        if (member) {
          rooms.get(membership.roomId)?.set(membership.userId, {
            ...member,
            transform: resolvedTransform,
          });
        }

        const safeMove: RoomMoveEvent = { ...moveEvent, transform: resolvedTransform };
        const senderPrivateZone = enforced.currentZoneId ?? privateRoomRelay.getPrivateZoneOfUser(
          membership.roomId,
          membership.userId,
        );
        // WHY (DB1.2): Record latest position in memory only; never issues a DB write per 20Hz tick.
        options.userRepo?.recordCheckpoint(membership.userId, {
          zoneId: senderPrivateZone ?? null,
          x: resolvedTransform.position.x,
          y: resolvedTransform.position.y,
        });
        const prevPrivateZone = enforced.previousZoneId ?? null;
        const senderLocked = Boolean(
          senderPrivateZone && privateRoomRelay.isZoneLocked(membership.roomId, senderPrivateZone),
        );
        const prevLocked = Boolean(
          prevPrivateZone && privateRoomRelay.isZoneLocked(membership.roomId, prevPrivateZone),
        );
        for (const [candidateSocketId, candidate] of memberships) {
          if (candidate.roomId !== membership.roomId || candidateSocketId === socket.id) continue;
          const canSeeNow =
            !senderLocked ||
            !senderPrivateZone ||
            privateRoomRelay.isAuthorizedForZone(
              membership.roomId,
              senderPrivateZone,
              candidate.userId,
            );
          const couldSeeBefore =
            !prevLocked ||
            !prevPrivateZone ||
            privateRoomRelay.isAuthorizedForZone(
              membership.roomId,
              prevPrivateZone,
              candidate.userId,
            );

          if (!canSeeNow) {
            // WHY (P1.3 anti-peek): Stepping into a locked pod sends `room:leave`
            // so outsiders purge the last doorway coordinate (no frozen ghost).
            if (couldSeeBefore && prevPrivateZone !== senderPrivateZone) {
              const leaveEvent: RoomLeaveEvent = {
                type: 'room:leave',
                roomId: membership.roomId,
                userId: membership.userId,
                timestamp: now(),
              };
              io.to(candidateSocketId).emit('room:leave', leaveEvent);
              io.to(candidateSocketId).emit('room:event', leaveEvent);
            }
            continue;
          }

          if (!couldSeeBefore && member) {
            const rejoinEvent: RoomJoinEvent = {
              type: 'room:join',
              roomId: membership.roomId,
              member: { ...member, transform: resolvedTransform },
              timestamp: now(),
            };
            io.to(candidateSocketId).emit('room:join', rejoinEvent);
            io.to(candidateSocketId).emit('room:event', rejoinEvent);
          }

          io.to(candidateSocketId).emit('room:event', safeMove);
        }
      } else if (event.type === 'room:chat') {
        chatRelay.deliverChat(socket, event.message.body, {
          channel: event.message.channel,
          tags: event.message.tags,
        });
      }
    });

    socket.on('disconnect', () => {
      chatRelay.cleanupSocket(socket.id);
      removeMembershipBySocketId(socket.id, true, false);
    });
  });

  const disconnectUserEverywhere = async (userId: string): Promise<void> => {
    const activeRooms = new Set<string>();
    for (const m of memberships.values()) {
      if (m.userId === userId) activeRooms.add(m.roomId);
    }
    for (const roomId of activeRooms) {
      disconnectUser(roomId, userId);
    }
    await Promise.allSettled(
      Array.from(activeRooms).map((roomId) =>
        privateRoomRelay.isolation.removeParticipant(roomId, userId),
      ),
    );
  };

  const applyExternalBlockChange = (blockerId: string, blockedId: string, added: boolean): void => {
    const affectedRooms = new Set<string>();
    for (const m of memberships.values()) {
      if (m.userId === blockerId || m.userId === blockedId) {
        affectedRooms.add(m.roomId);
      }
    }
    for (const roomId of affectedRooms) {
      if (added) {
        blockRelay.addBlock(roomId, blockerId, blockedId, true);
      } else {
        blockRelay.removeBlock(roomId, blockerId, blockedId, true);
      }
    }
  };

  return {
    io,
    privateRoomRelay,
    accessStore,
    disconnectUserEverywhere,
    applyExternalBlockChange,
  };
}
