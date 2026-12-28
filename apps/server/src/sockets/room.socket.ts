/**
 * @fileoverview Socket.IO room relay handling validated join/leave events,
 * peer snapshots, movement tracking, rapid-reconnect deduplication, server
 * heartbeat reaping of ghost avatars, and server-enforced proximity chat.
 * @module @collab/server/sockets/room
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see Step 3.2 — AudioContext autoplay recovery, ICE restarts, and ghost cleanup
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

/** Options controlling Socket.IO CORS enforcement, heartbeats, and proximity chat rules. */
export interface RoomSocketOptions {
  readonly corsOrigins: readonly string[];
  readonly chat?: ChatSocketOptions;
  readonly pingIntervalMs?: number;
  readonly pingTimeoutMs?: number;
  readonly staleMemberTimeoutMs?: number;
  readonly reaperIntervalMs?: number;
  readonly now?: () => number;
}

function makeUserKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

/**
 * Attaches a Socket.IO server to the provided Node HTTP server and wires
 * room join/leave, peer snapshot, rapid-reconnect deduplication, authoritative
 * heartbeat reaping, and server-enforced proximity chat.
 */
export function attachRoomSocketServer(
  httpServer: HttpServer,
  options: RoomSocketOptions,
): SocketIOServer {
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

  // Authoritative server-side room state:
  // - rooms: roomId -> (userId -> RoomMember)
  // - memberships: socketId -> { socketId, roomId, userId }
  // - userToSocket: `${roomId}:${userId}` -> active socketId (prevents duplicate peers on reconnect)
  // - lastSeenAt: socketId -> epoch ms (checked by the heartbeat reaper)
  const rooms = new Map<string, Map<string, RoomMember>>();
  const memberships = new Map<string, ActiveSocketMembership>();
  const userToSocket = new Map<string, string>();
  const lastSeenAt = new Map<string, number>();

  const chatRelay = createProximityChatRelay(io, rooms, memberships, options.chat);

  const emitSnapshotToSocket = (socket: Socket, roomId: string): void => {
    const roomMembers = rooms.get(roomId);
    const snapshotEvent: RoomSnapshotEvent = {
      type: 'room:snapshot',
      roomId,
      members: roomMembers ? Array.from(roomMembers.values()) : [],
      timestamp: now(),
    };
    socket.emit('room:snapshot', snapshotEvent);
    socket.emit('room:event', snapshotEvent);
  };

  const removeMembershipBySocketId = (
    socketId: string,
    emitLeave: boolean,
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
    // Reconnection guard:
    // Only delete the user record and broadcast `room:leave` if this socket is
    // still the authoritative owner for `(roomId, userId)`. When a rapid
    // reconnect supersedes an old socket, the old socket's late disconnect must
    // never evict the newly reconnected peer or flicker them out of the room.
    if (userToSocket.get(userKey) !== socketId) {
      return;
    }

    userToSocket.delete(userKey);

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

  // Authoritative server heartbeat reaper:
  // Clients send best-effort `pagehide`/`beforeunload` leaves, which NEVER fire
  // on force-killed tabs, browser crashes, or sudden Wi-Fi loss. Alongside
  // Socket.IO's `pingTimeout`, this reaper sweeps any socket whose last activity
  // (or Engine.IO heartbeat) exceeds `staleTimeoutMs` and evicts ghost avatars.
  const reaperTimer = setInterval(() => {
    const cutoff = now() - staleTimeoutMs;
    for (const [socketId, lastTs] of lastSeenAt) {
      if (lastTs < cutoff) {
        const staleSocket = io.sockets.sockets.get(socketId);
        chatRelay.cleanupSocket(socketId);
        removeMembershipBySocketId(socketId, true);
        staleSocket?.disconnect(true);
      }
    }
  }, reaperIntervalMs);
  reaperTimer.unref?.();

  httpServer.once('close', () => {
    clearInterval(reaperTimer);
  });

  io.on('connection', (socket) => {
    lastSeenAt.set(socket.id, now());

    // Refresh heartbeat timestamp whenever Engine.IO receives a client pong packet.
    socket.conn.on('packet', () => {
      if (lastSeenAt.has(socket.id)) {
        lastSeenAt.set(socket.id, now());
      }
    });

    socket.on('room:heartbeat', () => {
      lastSeenAt.set(socket.id, now());
    });

    socket.on('room:join', (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = JoinPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room:join payload' });
        return;
      }

      const { roomId, userId, displayName, colorHex, transform } = parsed.data;
      const timestamp = now();
      lastSeenAt.set(socket.id, timestamp);

      // If this exact socket was previously in a different room, leave it cleanly.
      const prevForSocket = memberships.get(socket.id);
      if (prevForSocket && (prevForSocket.roomId !== roomId || prevForSocket.userId !== userId)) {
        removeMembershipBySocketId(socket.id, true);
      }

      // Deduplicate rapid reconnects for the same `(roomId, userId)`:
      // transfer ownership to the new socket silently without emitting a
      // spurious leave/re-join churn to surviving peers.
      const userKey = makeUserKey(roomId, userId);
      const existingSocketId = userToSocket.get(userKey);
      const isReconnectReplacement = existingSocketId !== undefined && existingSocketId !== socket.id;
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
      const member: RoomMember = {
        userId,
        displayName,
        ...(colorHex !== undefined ? { colorHex } : {}),
        transform: transform ?? existingMember?.transform ?? { position: { x: 0, y: 0 } },
        joinedAt: existingMember?.joinedAt ?? timestamp,
      };

      roomMembers.set(userId, member);
      memberships.set(socket.id, { socketId: socket.id, roomId, userId });
      userToSocket.set(userKey, socket.id);

      void socket.join(roomId);

      // Send authoritative full snapshot to the joining/reconnecting client.
      emitSnapshotToSocket(socket, roomId);

      // Broadcast join only for genuinely new entrants (not seamless reconnect swaps).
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
    });

    socket.on('room:sync', () => {
      const membership = memberships.get(socket.id);
      if (!membership) {
        return;
      }
      lastSeenAt.set(socket.id, now());
      emitSnapshotToSocket(socket, membership.roomId);
    });

    socket.on('room:leave', (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = LeavePayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room:leave payload' });
        return;
      }

      chatRelay.cleanupSocket(socket.id);
      removeMembershipBySocketId(socket.id, true);
      ack?.({ ok: true });
    });

    chatRelay.registerSocket(socket);

    socket.on('room:event', (rawPayload: unknown) => {
      const membership = memberships.get(socket.id);
      if (!membership) {
        return;
      }
      lastSeenAt.set(socket.id, now());

      const parsed = RoomEventSchema.safeParse(rawPayload);
      if (!parsed.success) {
        return;
      }

      const event = parsed.data;
      if (event.roomId !== membership.roomId) {
        return;
      }

      if (event.type === 'room:move') {
        const moveEvent: RoomMoveEvent = event;
        if (moveEvent.userId !== membership.userId) {
          return;
        }
        const member = rooms.get(membership.roomId)?.get(membership.userId);
        if (member) {
          rooms.get(membership.roomId)?.set(membership.userId, {
            ...member,
            transform: moveEvent.transform,
          });
        }
        socket.to(membership.roomId).emit('room:event', moveEvent);
      } else if (event.type === 'room:chat') {
        // Route legacy `room:chat` events through the same server-enforced proximity filter.
        chatRelay.deliverChat(socket, event.message.body);
      }
    });

    socket.on('disconnect', () => {
      chatRelay.cleanupSocket(socket.id);
      removeMembershipBySocketId(socket.id, true);
    });
  });

  return io;
}
