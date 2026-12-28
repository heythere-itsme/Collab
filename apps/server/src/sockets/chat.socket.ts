/**
 * @fileoverview Server-enforced proximity and private-zone chat handler for
 * Socket.IO. Validates, sanitizes, rate-limits, and delivers chat payloads
 * strictly to same-room sockets matching the sender's server-derived zone and
 * proximity radius so private messages never leak over the wire.
 * @module @collab/server/sockets/chat
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import type { ChatMessage, RoomChatEvent, RoomMember } from '@collab/shared';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';

/** Default open-floor chat delivery radius matching `PHYSICS_CONFIG.maxDistance` (unit: pixels). */
export const DEFAULT_CHAT_PROXIMITY_RADIUS_PX = 640;

/** Maximum sanitized chat body length (unit: UTF-16 code units). */
export const MAX_CHAT_MESSAGE_LENGTH = 500;

/** Maximum chat messages allowed per socket per rate-limit window (unit: messages). */
export const CHAT_RATE_LIMIT_MAX_MESSAGES = 5;

/** Sliding-window rate-limit duration per socket (unit: milliseconds). */
export const CHAT_RATE_LIMIT_WINDOW_MS = 3000;

/** 2D world point (unit: pixels). */
export interface ServerPoint2D {
  readonly x: number;
  readonly y: number;
}

/** Server-side private zone polygon translated into world space (unit: pixels). */
export interface ServerPrivateZone {
  readonly name: string;
  readonly polygon: readonly ServerPoint2D[];
}

/** Minimal socket membership state maintained strictly on the server. */
export interface ActiveSocketMembership {
  readonly socketId: string;
  readonly roomId: string;
  readonly userId: string;
}

/** Chat handler configuration options (injectable for integration tests). */
export interface ChatSocketOptions {
  readonly zones?: readonly ServerPrivateZone[];
  readonly proximityRadiusPx?: number;
  readonly maxMessagesPerWindow?: number;
  readonly rateLimitWindowMs?: number;
  readonly now?: () => number;
}

/** Incoming client payload schema for `chat:send` (sender metadata is derived server-side). */
export const ChatSendPayloadSchema = z.object({
  body: z.string().min(1).max(MAX_CHAT_MESSAGE_LENGTH * 2),
});

/** Ack payload returned to the sender on `chat:send`. */
export interface ChatSendAck {
  readonly ok: boolean;
  readonly messageId?: string;
  readonly error?: string;
}

/**
 * Strips ASCII control characters and angle brackets, collapses repeated
 * whitespace, and caps length to neutralize control/XSS injection in clients.
 */
export function sanitizeChatBody(raw: string): string {
  const withoutControls = raw.replace(/[\u0000-\u001F\u007F]/g, ' ');
  const withoutAngles = withoutControls.replace(/[<>]/g, '');
  const normalized = withoutAngles.replace(/\s+/g, ' ').trim();
  return normalized.slice(0, MAX_CHAT_MESSAGE_LENGTH);
}

/**
 * Server-side even-odd ray-casting point-in-polygon check used to derive a
 * participant's private zone authoritatively from their tracked coordinates.
 */
export function isPointInServerPolygon(
  point: ServerPoint2D,
  polygon: readonly ServerPoint2D[],
): boolean {
  const count = polygon.length;
  if (count < 3) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const vi = polygon[i];
    const vj = polygon[j];
    if (!vi || !vj) continue;

    const straddlesY = (vi.y > point.y) !== (vj.y > point.y);
    if (!straddlesY) {
      continue;
    }

    const intersectionX = vi.x + ((point.y - vi.y) * (vj.x - vi.x)) / (vj.y - vi.y);
    if (point.x < intersectionX) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Resolves the authoritative private-zone name containing `point`, or `null`
 * for the open floor.
 */
export function findServerZone(
  point: ServerPoint2D,
  zones: readonly ServerPrivateZone[],
): string | null {
  for (const zone of zones) {
    if (isPointInServerPolygon(point, zone.polygon)) {
      return zone.name;
    }
  }
  return null;
}

/**
 * Loads `private_zones` polygons from the shared Tiled office floorplan JSON,
 * offsetting each vertex by its Tiled object `(x, y)` origin.
 */
export function loadFloorplanPrivateZones(customPath?: string): readonly ServerPrivateZone[] {
  const defaultPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../web/public/assets/maps/office-floorplan.json',
  );
  const filePath = customPath ?? defaultPath;

  if (!fs.existsSync(filePath)) {
    return [];
  }

  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
    layers?: Array<{
      name?: string;
      type?: string;
      objects?: Array<{
        name?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        visible?: boolean;
        polygon?: Array<{ x?: number; y?: number }>;
      }>;
    }>;
  };

  const layer = raw.layers?.find(
    (entry) => entry.name === 'private_zones' && entry.type === 'objectgroup',
  );
  if (!layer?.objects) {
    return [];
  }

  const zones: ServerPrivateZone[] = [];
  for (const obj of layer.objects) {
    if (obj.visible === false || typeof obj.x !== 'number' || typeof obj.y !== 'number') {
      continue;
    }
    const name = obj.name?.trim();
    if (!name) {
      continue;
    }

    if (Array.isArray(obj.polygon) && obj.polygon.length >= 3) {
      const originX = obj.x;
      const originY = obj.y;
      const polygon: ServerPoint2D[] = [];
      for (const vertex of obj.polygon) {
        if (typeof vertex.x === 'number' && typeof vertex.y === 'number') {
          polygon.push({ x: originX + vertex.x, y: originY + vertex.y });
        }
      }
      if (polygon.length >= 3) {
        zones.push({ name, polygon });
      }
    } else if (typeof obj.width === 'number' && typeof obj.height === 'number') {
      zones.push({
        name,
        polygon: [
          { x: obj.x, y: obj.y },
          { x: obj.x + obj.width, y: obj.y },
          { x: obj.x + obj.width, y: obj.y + obj.height },
          { x: obj.x, y: obj.y + obj.height },
        ],
      });
    }
  }

  return zones;
}

/**
 * Evaluates whether a recipient socket is permitted to receive a chat message
 * from a sender socket under server-enforced zone and radius isolation.
 *
 * WHY: Proximity and private-zone chat filtering MUST be enforced on the server
 * before emitting frames over Socket.IO. Filtering only in the React client
 * would transmit private booth conversations to out-of-range sockets where any
 * user inspecting DevTools or running a custom client could read them.
 */
export function canReceiveProximityChat(
  senderPos: ServerPoint2D,
  senderZone: string | null,
  recipientPos: ServerPoint2D,
  recipientZone: string | null,
  proximityRadiusPx: number,
): boolean {
  if (senderZone !== recipientZone) {
    return false;
  }

  const distance = Math.hypot(recipientPos.x - senderPos.x, recipientPos.y - senderPos.y);
  return distance <= proximityRadiusPx;
}

/** Shared chat relay controller managing rate limits and scoped delivery. */
export interface ProximityChatRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly deliverChat: (socket: Socket, rawBody: string) => ChatSendAck;
  readonly cleanupSocket: (socketId: string) => void;
}

/**
 * Creates a server-enforced proximity chat relay bound to the live room state
 * maps maintained by `room.socket.ts`.
 */
export function createProximityChatRelay(
  io: SocketIOServer,
  rooms: Map<string, Map<string, RoomMember>>,
  memberships: Map<string, ActiveSocketMembership>,
  options: ChatSocketOptions = {},
): ProximityChatRelay {
  const zones = options.zones ?? loadFloorplanPrivateZones();
  const proximityRadiusPx = options.proximityRadiusPx ?? DEFAULT_CHAT_PROXIMITY_RADIUS_PX;
  const maxMessages = options.maxMessagesPerWindow ?? CHAT_RATE_LIMIT_MAX_MESSAGES;
  const windowMs = options.rateLimitWindowMs ?? CHAT_RATE_LIMIT_WINDOW_MS;
  const now = options.now ?? (() => Date.now());

  const messageTimestamps = new Map<string, number[]>();

  const isRateLimited = (socketId: string, timestamp: number): boolean => {
    const history = messageTimestamps.get(socketId) ?? [];
    const cutoff = timestamp - windowMs;
    const recent = history.filter((ts) => ts > cutoff);
    if (recent.length >= maxMessages) {
      messageTimestamps.set(socketId, recent);
      return true;
    }
    recent.push(timestamp);
    messageTimestamps.set(socketId, recent);
    return false;
  };

  const deliverChat = (socket: Socket, rawBody: string): ChatSendAck => {
    const membership = memberships.get(socket.id);
    if (!membership) {
      return { ok: false, error: 'Join a room before sending chat messages.' };
    }

    const roomMembers = rooms.get(membership.roomId);
    const sender = roomMembers?.get(membership.userId);
    if (!roomMembers || !sender) {
      return { ok: false, error: 'Active room membership not found.' };
    }

    const timestamp = now();
    if (isRateLimited(socket.id, timestamp)) {
      return { ok: false, error: 'Rate limit exceeded. Please wait before sending again.' };
    }

    const body = sanitizeChatBody(rawBody);
    if (body.length === 0) {
      return { ok: false, error: 'Message cannot be empty.' };
    }

    const senderPos = sender.transform.position;
    // Derive sender zone authoritatively from server-tracked coordinates.
    const senderZone = findServerZone(senderPos, zones);

    const message: ChatMessage = {
      id: randomUUID(),
      roomId: membership.roomId,
      senderId: sender.userId,
      senderName: sender.displayName,
      scope: 'proximity',
      body,
      coordinates: { x: senderPos.x, y: senderPos.y },
      sentAt: timestamp,
    };

    const event: RoomChatEvent = {
      type: 'room:chat',
      roomId: membership.roomId,
      message,
      timestamp,
    };

    // Emit strictly to matching same-room sockets inside the same zone and radius.
    for (const [candidateSocketId, candidateMembership] of memberships) {
      if (candidateMembership.roomId !== membership.roomId) {
        continue;
      }

      if (candidateSocketId === socket.id) {
        socket.emit('chat:message', message);
        socket.emit('room:event', event);
        continue;
      }

      const recipient = roomMembers.get(candidateMembership.userId);
      if (!recipient) {
        continue;
      }

      const recipientPos = recipient.transform.position;
      const recipientZone = findServerZone(recipientPos, zones);
      if (!canReceiveProximityChat(senderPos, senderZone, recipientPos, recipientZone, proximityRadiusPx)) {
        continue;
      }

      io.to(candidateSocketId).emit('chat:message', message);
      io.to(candidateSocketId).emit('room:event', event);
    }

    return { ok: true, messageId: message.id };
  };

  const cleanupSocket = (socketId: string): void => {
    messageTimestamps.delete(socketId);
  };

  const registerSocket = (socket: Socket): void => {
    socket.on('chat:send', (rawPayload: unknown, ack?: (res: ChatSendAck) => void) => {
      const parsed = ChatSendPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid chat message payload.' });
        return;
      }
      const result = deliverChat(socket, parsed.data.body);
      ack?.(result);
    });
  };

  return {
    registerSocket,
    deliverChat,
    cleanupSocket,
  };
}
