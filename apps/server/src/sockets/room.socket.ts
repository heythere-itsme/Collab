/**
 * @fileoverview Socket.IO room relay handling validated join/leave events,
 * peer snapshots, movement tracking with server-authoritative private-room
 * door clamping (F1.2), rapid-reconnect deduplication, heartbeat reaping,
 * seat states (F1.1), and multi-channel tagged chat (F1.3).
 * @module @collab/server/sockets/room
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
 * @see F1.1–F1.3 — Multi-room topology, private-room ACLs, global/tagged chat
 */

import {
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
  createProximityChatRelay,
  type ActiveSocketMembership,
  type ChatSocketOptions,
} from './chat.socket.js';
import {
  createPrivateRoomRelay,
  type PrivateRoomRelay,
  type PrivateRoomRelayOptions,
} from './privateRoom.socket.js';

/** Socket.IO Engine.IO ping interval (unit: milliseconds). */
export const DEFAULT_PING_INTERVAL_MS = 10_000;

/** Socket.IO Engine.IO ping timeout before disconnecting dead peers (unit: milliseconds). */
export const DEFAULT_PING_TIMEOUT_MS = 10_000;

/** Max idle duration without a heartbeat before the reaper evicts a ghost peer (unit: milliseconds). */
export const DEFAULT_STALE_MEMBER_TIMEOUT_MS = 35_000;

/** Interval at which the authoritative server reaper checks for ghost sessions (unit: milliseconds). */
export const DEFAULT_REAPER_INTERVAL_MS = 10_000;

const SafeIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);

/** Client payload schema for `room:join`. */
export const JoinPayloadSchema = z.object({
  roomId: SafeIdentifierSchema,
  userId: SafeIdentifierSchema,
  displayName: z.string().trim().min(1).max(64),
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  transform: ParticipantTransformSchema.optional(),
});

/** Client payload schema for `room:leave`. */
export const LeavePayloadSchema = z.object({
  roomId: SafeIdentifierSchema,
  userId: SafeIdentifierSchema,
});

const SeatPayloadSchema = z.object({
  seatId: z.string().min(1).max(64).nullable(),
});

/** Options controlling Socket.IO CORS enforcement, heartbeats, chat, and private ACLs. */
export interface RoomSocketOptions {
  readonly corsOrigins: readonly string[];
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
}

function makeUserKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

/**
 * Attaches a Socket.IO server to the provided Node HTTP server and wires
 * room join/leave, peer snapshot, rapid-reconnect deduplication, authoritative
 * heartbeat reaping, private-room ACLs, and multi-channel chat.
 */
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

  const rooms = new Map<string, Map<string, RoomMember>>();
  const memberships = new Map<string, ActiveSocketMembership>();
  const userToSocket = new Map<string, string>();
  const lastSeenAt = new Map<string, number>();

  const privateRoomRelay = createPrivateRoomRelay(io, rooms, memberships, options.privateRooms);
  const chatRelay = createProximityChatRelay(io, rooms, memberships, {
    ...options.chat,
    isAuthorizedForPrivateZone: (roomId, zoneId, userId) =>
      privateRoomRelay.isAuthorizedForZone(roomId, zoneId, userId),
  });

  const emitSnapshotToSocket = (socket: Socket, roomId: string, viewerUserId: string): void => {
    const roomMembers = rooms.get(roomId);
    const visibleMembers = roomMembers
      ? Array.from(roomMembers.values()).filter((member) => {
          if (member.userId === viewerUserId) return true;
          const privateZone = privateRoomRelay.getPrivateZoneOfUser(roomId, member.userId);
          if (!privateZone) return true;
          // Hide live coordinates/avatars of locked private-room occupants from outsiders.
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
    for (const [socketId, lastTs] of lastSeenAt) {
      if (lastTs < cutoff) {
        const staleSocket = io.sockets.sockets.get(socketId);
        chatRelay.cleanupSocket(socketId);
        removeMembershipBySocketId(socketId, true, false);
        staleSocket?.disconnect(true);
      }
    }
  }, reaperIntervalMs);
  reaperTimer.unref?.();

  httpServer.once('close', () => {
    clearInterval(reaperTimer);
    privateRoomRelay.dispose();
  });

  io.on('connection', (socket) => {
    lastSeenAt.set(socket.id, now());

    socket.conn.on('packet', () => {
      if (lastSeenAt.has(socket.id)) {
        lastSeenAt.set(socket.id, now());
      }
    });

    socket.on('room:heartbeat', () => {
      lastSeenAt.set(socket.id, now());
    });

    socket.on(
      'room:join',
      (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const parsed = JoinPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid room:join payload' });
          return;
        }

        const { roomId, userId, displayName, colorHex, transform } = parsed.data;
        const timestamp = now();
        lastSeenAt.set(socket.id, timestamp);

        const prevForSocket = memberships.get(socket.id);
        if (
          prevForSocket &&
          (prevForSocket.roomId !== roomId || prevForSocket.userId !== userId)
        ) {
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
        };

        roomMembers.set(userId, member);
        memberships.set(socket.id, { socketId: socket.id, roomId, userId });
        userToSocket.set(userKey, socket.id);

        void socket.join(roomId);

        privateRoomRelay.onUserJoin(socket, roomId, userId, enforced.position);
        emitSnapshotToSocket(socket, roomId, userId);

        if (!isReconnectReplacement && !existingMember) {
          const joinEvent: RoomJoinEvent = {
            type: 'room:join',
            roomId,
            member,
            timestamp,
          };
          socket.to(roomId).emit('room:join', joinEvent);
          socket.to(roomId).emit('room:event', joinEvent);
        }

        ack?.({ ok: true });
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
      io.to(membership.roomId).emit('room:seat', {
        userId: membership.userId,
        seatId: parsed.data.seatId,
      });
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

        // Server-side physical enforcement: clamp unauthorized moves outside locked vaults.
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

        const safeMove: RoomMoveEvent = {
          ...moveEvent,
          transform: resolvedTransform,
        };

        // Relay positions only to peers allowed to see this occupant.
        const senderPrivateZone = privateRoomRelay.getPrivateZoneOfUser(
          membership.roomId,
          membership.userId,
        );
        for (const [candidateSocketId, candidate] of memberships) {
          if (
            candidate.roomId !== membership.roomId ||
            candidateSocketId === socket.id
          ) {
            continue;
          }
          if (
            senderPrivateZone &&
            !privateRoomRelay.isAuthorizedForZone(
              membership.roomId,
              senderPrivateZone,
              candidate.userId,
            )
          ) {
            continue;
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

  return { io, privateRoomRelay };
}
