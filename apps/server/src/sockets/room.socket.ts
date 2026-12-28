/**
 * @fileoverview Socket.IO room relay handling validated join/leave events,
 * peer snapshots, movement tracking, and server-enforced proximity chat.
 * @module @collab/server/sockets/room
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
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

/** Options controlling Socket.IO CORS enforcement and proximity chat rules. */
export interface RoomSocketOptions {
  readonly corsOrigins: readonly string[];
  readonly chat?: ChatSocketOptions;
}

/**
 * Attaches a Socket.IO server to the provided Node HTTP server and wires
 * room join/leave, peer snapshot, movement, and server-enforced proximity chat.
 */
export function attachRoomSocketServer(
  httpServer: HttpServer,
  options: RoomSocketOptions,
): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: [...options.corsOrigins],
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  // In-memory room state map: roomId -> (userId -> RoomMember).
  const rooms = new Map<string, Map<string, RoomMember>>();
  const memberships = new Map<string, ActiveSocketMembership>();
  const chatRelay = createProximityChatRelay(io, rooms, memberships, options.chat);

  const removeMembership = (socket: Socket): void => {
    const membership = memberships.get(socket.id);
    if (!membership) {
      return;
    }

    memberships.delete(socket.id);
    void socket.leave(membership.roomId);

    const roomMembers = rooms.get(membership.roomId);
    if (roomMembers) {
      roomMembers.delete(membership.userId);
      if (roomMembers.size === 0) {
        rooms.delete(membership.roomId);
      }
    }

    const leaveEvent: RoomLeaveEvent = {
      type: 'room:leave',
      roomId: membership.roomId,
      userId: membership.userId,
      timestamp: Date.now(),
    };

    io.to(membership.roomId).emit('room:event', leaveEvent);
    io.to(membership.roomId).emit('room:leave', leaveEvent);
  };

  io.on('connection', (socket) => {
    socket.on('room:join', (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = JoinPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room:join payload' });
        return;
      }

      // Leave any prior room cleanly before joining a new one.
      removeMembership(socket);

      const { roomId, userId, displayName, colorHex, transform } = parsed.data;
      const now = Date.now();

      const member: RoomMember = {
        userId,
        displayName,
        ...(colorHex !== undefined ? { colorHex } : {}),
        transform: transform ?? { position: { x: 0, y: 0 } },
        joinedAt: now,
      };

      let roomMembers = rooms.get(roomId);
      if (!roomMembers) {
        roomMembers = new Map<string, RoomMember>();
        rooms.set(roomId, roomMembers);
      }
      roomMembers.set(userId, member);
      memberships.set(socket.id, { socketId: socket.id, roomId, userId });

      void socket.join(roomId);

      // Send full current peer snapshot to the newly joined client.
      const snapshotEvent: RoomSnapshotEvent = {
        type: 'room:snapshot',
        roomId,
        members: Array.from(roomMembers.values()),
        timestamp: now,
      };
      socket.emit('room:snapshot', snapshotEvent);
      socket.emit('room:event', snapshotEvent);

      // Broadcast join notification to all other peers in the room.
      const joinEvent: RoomJoinEvent = {
        type: 'room:join',
        roomId,
        member,
        timestamp: now,
      };
      socket.to(roomId).emit('room:join', joinEvent);
      socket.to(roomId).emit('room:event', joinEvent);

      ack?.({ ok: true });
    });

    socket.on('room:leave', (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = LeavePayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room:leave payload' });
        return;
      }

      removeMembership(socket);
      ack?.({ ok: true });
    });

    chatRelay.registerSocket(socket);

    socket.on('room:event', (rawPayload: unknown) => {
      const membership = memberships.get(socket.id);
      if (!membership) {
        return;
      }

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
      removeMembership(socket);
    });
  });

  return io;
}
