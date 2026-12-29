/**
 * @fileoverview Server-enforced multi-channel chat relay supporting:
 * - `global` (whole map)
 * - `proximity` (within open-office hearing radius)
 * - `private_room` (strictly active authorized invite-room members)
 * - `announcements` (whole-map important/pinned notes)
 * Includes server-side `#hashtag` and `@mention` extraction, rate-limited
 * `@here`/`@all`, pinning, thread replies (`replyToId`), ring-buffer history
 * (`200` messages/channel with cursor pagination), sanitization, and rate limits.
 * @module @collab/server/sockets/chat
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see F1.3 — Whole-map global chat, filters & tagging
 */

import {
  ChatChannelSchema,
  normalizeZoneId,
  type ChatChannel,
  type ChatHistoryPage,
  type ChatMessage,
  type RoomChatEvent,
  type RoomMember,
} from '@collab/shared';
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

/** Cooldown for `@here`/`@all` broadcasts per user (unit: milliseconds). */
export const MENTION_ALL_COOLDOWN_MS = 15_000;

/** Maximum retained messages per `(roomId, channel[, zoneId])` ring buffer. */
export const MAX_HISTORY_PER_CHANNEL = 200;

/** 2D world point (unit: pixels). */
export interface ServerPoint2D {
  readonly x: number;
  readonly y: number;
}

/** Server-side private zone polygon translated into world space (unit: pixels). */
export interface ServerPrivateZone {
  readonly name: string;
  readonly kind?: 'open' | 'private_invite' | 'video_call';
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
  readonly mentionAllCooldownMs?: number;
  readonly allowMentionAll?: (roomId: string, userId: string) => boolean;
  readonly isAuthorizedForPrivateZone?: (roomId: string, zoneId: string, userId: string) => boolean;
  readonly isMutuallyBlocked?: (roomId: string, userA: string, userB: string) => boolean;
  readonly getSlowModeSeconds?: (roomId: string) => number;
  readonly canPostAnnouncement?: (roomId: string, userId: string) => boolean;
  readonly isDynamicRoomMember?: (roomId: string, privateRoomId: string, userId: string) => boolean;
  readonly now?: () => number;
}

/** Incoming client payload schema for `chat:send` (sender metadata is derived server-side). */
export const ChatSendPayloadSchema = z.object({
  body: z.string().min(1).max(MAX_CHAT_MESSAGE_LENGTH * 2),
  channel: ChatChannelSchema.optional(),
  tags: z.array(z.string().min(1).max(32)).max(12).optional(),
  replyToId: z.string().min(1).max(64).optional(),
  allowMentionAll: z.boolean().optional(),
});

/** Incoming client payload schema for `chat:history`. */
export const ChatHistoryRequestSchema = z.object({
  channel: ChatChannelSchema,
  before: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

/** Incoming client payload schema for `chat:pin`. */
export const ChatPinRequestSchema = z.object({
  messageId: z.string().min(1),
  channel: ChatChannelSchema,
  pinned: z.boolean(),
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
 * Extracts normalized lowercase `#hashtag` tokens from message text plus any
 * explicit quick-tag chips selected by the sender.
 */
export function extractHashtags(body: string, extraTags: readonly string[] = []): string[] {
  const tags = new Set<string>();
  const matches = body.matchAll(/(?:^|\s)#([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})/g);
  for (const match of matches) {
    const tag = match[1]?.toLowerCase();
    if (tag) tags.add(tag);
  }
  for (const raw of extraTags) {
    const cleaned = raw.replace(/^#/, '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (cleaned.length > 0 && cleaned.length <= 32) {
      tags.add(cleaned);
    }
  }
  return Array.from(tags).slice(0, 12);
}

/**
 * Extracts `@username` mention tokens (excluding reserved `@here` / `@all`).
 */
export function extractMentions(body: string): {
  readonly mentions: string[];
  readonly hasBroadcastMention: boolean;
} {
  const mentions = new Set<string>();
  let hasBroadcastMention = false;
  const matches = body.matchAll(/(?:^|\s)@([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})/g);
  for (const match of matches) {
    const handle = match[1];
    if (!handle) continue;
    const lower = handle.toLowerCase();
    if (lower === 'here' || lower === 'all') {
      hasBroadcastMention = true;
    } else {
      mentions.add(handle);
    }
  }
  return {
    mentions: Array.from(mentions),
    hasBroadcastMention,
  };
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
    if (!straddlesY) continue;
    const intersectionX = vi.x + ((point.y - vi.y) * (vj.x - vi.x)) / (vj.y - vi.y);
    if (point.x < intersectionX) inside = !inside;
  }

  return inside;
}

/**
 * Resolves the authoritative private-zone name containing `point`, or `null`
 * for open-office zones (`open` / `video_call` / corridor).
 */
export function findServerZone(
  point: ServerPoint2D,
  zones: readonly ServerPrivateZone[],
): string | null {
  for (const zone of zones) {
    if (zone.kind && zone.kind !== 'private_invite') {
      continue;
    }
    if (isPointInServerPolygon(point, zone.polygon)) {
      return zone.name;
    }
  }
  return null;
}

/**
 * Loads `private_invite` zone polygons from `office-floorplan.json`, offsetting
 * each vertex by its Tiled object `(x, y)` origin.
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
        type?: string;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        visible?: boolean;
        polygon?: Array<{ x?: number; y?: number }>;
        properties?: Array<{ name?: string; value?: unknown }>;
      }>;
    }>;
  };

  const layer = raw.layers?.find(
    (entry) => (entry.name === 'private_zones' || entry.name === 'zones') && entry.type === 'objectgroup',
  );
  if (!layer?.objects) {
    return [];
  }

  const zones: ServerPrivateZone[] = [];
  for (const obj of layer.objects) {
    if (obj.visible === false || typeof obj.x !== 'number' || typeof obj.y !== 'number') {
      continue;
    }
    const getProp = (k: string) => obj.properties?.find((p) => p.name === k)?.value;
    const rawKind = typeof getProp('kind') === 'string' ? (getProp('kind') as string) : obj.type;
    const kind: ServerPrivateZone['kind'] =
      rawKind === 'open' || rawKind === 'video_call' ? rawKind : 'private_invite';
    // Only strict `private_invite` zones isolate proximity & private-room chat.
    if (kind !== 'private_invite') {
      continue;
    }

    const rawName =
      (typeof getProp('zoneId') === 'string' ? (getProp('zoneId') as string) : obj.name)?.trim();
    if (!rawName) continue;
    const name = normalizeZoneId(rawName);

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
        zones.push({ name, kind, polygon });
      }
    } else if (typeof obj.width === 'number' && typeof obj.height === 'number') {
      zones.push({
        name,
        kind,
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
 * Evaluates whether a recipient socket is permitted to receive a proximity chat
 * message under server-enforced zone and radius isolation.
 *
 * WHY: Proximity and private-zone chat filtering MUST be enforced on the server
 * before emitting frames over Socket.IO. Filtering only in the React client
 * would leak private conversations over WebSocket frames.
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

/** Shared chat relay controller managing rate limits, history buffers, and scoped delivery. */
export interface ProximityChatRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly deliverChat: (
    socket: Socket,
    rawBody: string,
    opts?: {
      channel?: ChatChannel;
      tags?: readonly string[];
      replyToId?: string;
      allowMentionAll?: boolean;
    },
  ) => ChatSendAck;
  readonly cleanupSocket: (socketId: string) => void;
  readonly deleteMessageById: (roomId: string, channel: string, messageId: string) => boolean;
  readonly findMessageById: (roomId: string, messageId: string) => ChatMessage | null;
}

/**
 * Creates a server-enforced multi-channel chat relay bound to the live room
 * state maps maintained by `room.socket.ts`.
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
  const mentionAllCooldownMs = options.mentionAllCooldownMs ?? MENTION_ALL_COOLDOWN_MS;
  const now = options.now ?? (() => Date.now());

  const messageTimestamps = new Map<string, number[]>();
  const lastSlowModeAt = new Map<string, number>();
  const lastMentionAllAt = new Map<string, number>();
  // Ring buffers keyed by `${roomId}::${channel}::${privateZoneId ?? ''}`
  const histories = new Map<string, ChatMessage[]>();
  const dynamicHistories = new Map<string, ChatMessage[]>();

  const bufferKey = (roomId: string, channel: ChatChannel, zoneId: string | null): string =>
    `${roomId}::${channel}::${channel === 'private_room' ? (zoneId ?? 'none') : ''}`;

  const getHistory = (roomId: string, channel: ChatChannel, zoneId: string | null): ChatMessage[] => {
    const key = bufferKey(roomId, channel, zoneId);
    let list = histories.get(key);
    if (!list) {
      list = [];
      histories.set(key, list);
    }
    return list;
  };

  const pushHistory = (
    roomId: string,
    channel: ChatChannel,
    zoneId: string | null,
    msg: ChatMessage,
  ): void => {
    const list = getHistory(roomId, channel, zoneId);
    list.push(msg);
    if (list.length > MAX_HISTORY_PER_CHANNEL) {
      list.splice(0, list.length - MAX_HISTORY_PER_CHANNEL);
    }
  };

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

  const deliverChat: ProximityChatRelay['deliverChat'] = (socket, rawBody, opts = {}) => {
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
    const senderZone = findServerZone(senderPos, zones);
    const channel: ChatChannel = opts.channel ?? 'proximity';

    const slowModeSec = options.getSlowModeSeconds?.(membership.roomId) ?? 0;
    if (slowModeSec > 0) {
      const prev = lastSlowModeAt.get(membership.userId) ?? 0;
      if (timestamp - prev < slowModeSec * 1000) {
        const wait = Math.ceil((slowModeSec * 1000 - (timestamp - prev)) / 1000);
        return { ok: false, error: `Slow mode active. Wait ${wait}s.` };
      }
      lastSlowModeAt.set(membership.userId, timestamp);
    }

    if (
      channel === 'announcements' &&
      options.canPostAnnouncement &&
      !options.canPostAnnouncement(membership.roomId, membership.userId)
    ) {
      return { ok: false, error: 'Missing manage_announcements permission.' };
    }

    if (channel === 'private_room') {
      if (!senderZone) {
        return { ok: false, error: 'Enter a private room to send private-room messages.' };
      }
      if (
        options.isAuthorizedForPrivateZone &&
        !options.isAuthorizedForPrivateZone(membership.roomId, senderZone, membership.userId)
      ) {
        return { ok: false, error: 'You are not authorized to chat in this private room.' };
      }
    }

    const tags = extractHashtags(body, opts.tags);
    const { mentions, hasBroadcastMention } = extractMentions(body);
    let mentionAll = false;

    if (hasBroadcastMention) {
      if (channel !== 'global' && channel !== 'announcements') {
        return { ok: false, error: '@here and @all are allowed only in Global or Announcements.' };
      }
      if (opts.allowMentionAll === false) {
        return { ok: false, error: 'Confirm @here/@all broadcast before sending.' };
      }
      if (options.allowMentionAll && !options.allowMentionAll(membership.roomId, membership.userId)) {
        return { ok: false, error: 'You do not have permission to use @here/@all.' };
      }
      const lastBroadcast = lastMentionAllAt.get(membership.userId) ?? 0;
      if (timestamp - lastBroadcast < mentionAllCooldownMs) {
        return { ok: false, error: 'Please wait before using @here/@all again.' };
      }
      lastMentionAllAt.set(membership.userId, timestamp);
      mentionAll = true;
    }

    // Validate thread reply target inside the exact same authorized channel/zone.
    let replyToId: string | undefined;
    let replyPreview: string | undefined;
    if (opts.replyToId) {
      const target = getHistory(membership.roomId, channel, senderZone).find(
        (m) => m.id === opts.replyToId,
      );
      if (target) {
        replyToId = target.id;
        replyPreview = `${target.senderName}: ${target.body.slice(0, 72)}`;
      }
    }

    const message: ChatMessage = {
      id: randomUUID(),
      roomId: membership.roomId,
      senderId: sender.userId,
      senderName: sender.displayName,
      scope: channel,
      channel,
      body,
      zoneId: channel === 'private_room' ? senderZone : null,
      tags,
      mentions,
      ...(mentionAll ? { mentionAll: true } : {}),
      pinned: false,
      ...(replyToId ? { replyToId, replyPreview } : {}),
      coordinates: { x: senderPos.x, y: senderPos.y },
      sentAt: timestamp,
    };

    pushHistory(membership.roomId, channel, senderZone, message);

    const event: RoomChatEvent = {
      type: 'room:chat',
      roomId: membership.roomId,
      message,
      timestamp,
    };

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
      if (!recipient) continue;

      // WHY (R1.5): Bidirectional mutual block suppresses chat delivery,
      // mentions, and replies in BOTH directions at the server before emit.
      if (options.isMutuallyBlocked?.(membership.roomId, sender.userId, candidateMembership.userId)) {
        continue;
      }

      if (channel === 'global' || channel === 'announcements') {
        io.to(candidateSocketId).emit('chat:message', message);
        io.to(candidateSocketId).emit('room:event', event);
        continue;
      }

      const recipientPos = recipient.transform.position;
      const recipientZone = findServerZone(recipientPos, zones);

      if (channel === 'private_room') {
        if (recipientZone !== senderZone) continue;
        if (
          senderZone &&
          options.isAuthorizedForPrivateZone &&
          !options.isAuthorizedForPrivateZone(
            membership.roomId,
            senderZone,
            candidateMembership.userId,
          )
        ) {
          continue;
        }
        io.to(candidateSocketId).emit('chat:message', message);
        io.to(candidateSocketId).emit('room:event', event);
        continue;
      }

      // Proximity channel: strict server-side zone + radius enforcement.
      if (
        !canReceiveProximityChat(
          senderPos,
          senderZone,
          recipientPos,
          recipientZone,
          proximityRadiusPx,
        )
      ) {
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
      const result = deliverChat(socket, parsed.data.body, {
        ...(parsed.data.channel ? { channel: parsed.data.channel } : {}),
        ...(parsed.data.tags ? { tags: parsed.data.tags } : {}),
        ...(parsed.data.replyToId ? { replyToId: parsed.data.replyToId } : {}),
        ...(parsed.data.allowMentionAll !== undefined
          ? { allowMentionAll: parsed.data.allowMentionAll }
          : {}),
      });
      ack?.(result);
    });

    socket.on(
      'chat:history',
      (rawPayload: unknown, ack?: (page: ChatHistoryPage) => void) => {
        const membership = memberships.get(socket.id);
        const parsed = ChatHistoryRequestSchema.safeParse(rawPayload);
        if (!membership || !parsed.success) {
          ack?.({ channel: 'global', messages: [], nextCursor: null });
          return;
        }
        const member = rooms.get(membership.roomId)?.get(membership.userId);
        const currentZone = member ? findServerZone(member.transform.position, zones) : null;
        const { channel, before, limit } = parsed.data;

        if (
          channel === 'private_room' &&
          (!currentZone ||
            (options.isAuthorizedForPrivateZone &&
              !options.isAuthorizedForPrivateZone(
                membership.roomId,
                currentZone,
                membership.userId,
              )))
        ) {
          ack?.({ channel, zoneId: null, messages: [], nextCursor: null });
          return;
        }

        const list = getHistory(membership.roomId, channel, currentZone).filter(
          (msg) =>
            !options.isMutuallyBlocked?.(membership.roomId, membership.userId, msg.senderId),
        );
        const endIndex = before
          ? Math.max(
              0,
              list.findIndex((m) => m.id === before),
            )
          : list.length;
        const startIndex = Math.max(0, endIndex - limit);
        const slice = list.slice(startIndex, endIndex);
        const nextCursor = startIndex > 0 ? (slice[0]?.id ?? null) : null;

        ack?.({
          channel,
          zoneId: channel === 'private_room' ? currentZone : null,
          messages: slice,
          nextCursor,
        });
      },
    );

    // R1.2: Dedicated isolated chat channel for dynamic private rooms (`private:<privateRoomId>`).
    socket.on(
      'private:chat_send',
      (
        rawPayload: unknown,
        ack?: (res: ChatSendAck & { message?: ChatMessage }) => void,
      ) => {
        const membership = memberships.get(socket.id);
        const parsed = z
          .object({
            privateRoomId: z.string().trim().min(1).max(64),
            body: z.string().min(1).max(MAX_CHAT_MESSAGE_LENGTH * 2),
          })
          .safeParse(rawPayload);
        if (!membership || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid private room chat payload.' });
          return;
        }
        if (
          !options.isDynamicRoomMember?.(
            membership.roomId,
            parsed.data.privateRoomId,
            membership.userId,
          )
        ) {
          ack?.({ ok: false, error: 'You are not a member of this private room.' });
          return;
        }
        const sender = rooms.get(membership.roomId)?.get(membership.userId);
        const cleanBody = sanitizeChatBody(parsed.data.body);
        if (!sender || !cleanBody) {
          ack?.({ ok: false, error: 'Message cannot be empty.' });
          return;
        }
        const ts = now();
        const msg: ChatMessage = {
          id: randomUUID(),
          roomId: membership.roomId,
          senderId: sender.userId,
          senderName: sender.displayName,
          scope: 'private_room',
          channel: 'private_room',
          body: cleanBody,
          privateRoomId: parsed.data.privateRoomId,
          tags: extractHashtags(cleanBody),
          mentions: extractMentions(cleanBody).mentions,
          sentAt: ts,
        };
        const key = `${membership.roomId}::dyn::${parsed.data.privateRoomId}`;
        let list = dynamicHistories.get(key);
        if (!list) {
          list = [];
          dynamicHistories.set(key, list);
        }
        list.push(msg);
        if (list.length > MAX_HISTORY_PER_CHANNEL) list.splice(0, list.length - MAX_HISTORY_PER_CHANNEL);

        for (const [candidateSocketId, candidate] of memberships) {
          if (candidate.roomId !== membership.roomId) continue;
          if (!options.isDynamicRoomMember?.(candidate.roomId, parsed.data.privateRoomId, candidate.userId)) {
            continue;
          }
          if (
            candidate.userId !== sender.userId &&
            options.isMutuallyBlocked?.(membership.roomId, sender.userId, candidate.userId)
          ) {
            continue;
          }
          io.to(candidateSocketId).emit('private:chat_message', msg);
        }
        ack?.({ ok: true, messageId: msg.id, message: msg });
      },
    );

    socket.on(
      'private:chat_history',
      (rawPayload: unknown, ack?: (res: { ok: boolean; messages: ChatMessage[]; error?: string }) => void) => {
        const membership = memberships.get(socket.id);
        const parsed = z.object({ privateRoomId: z.string().trim().min(1).max(64) }).safeParse(rawPayload);
        if (!membership || !parsed.success) {
          ack?.({ ok: false, messages: [], error: 'Invalid private room history request.' });
          return;
        }
        if (
          !options.isDynamicRoomMember?.(
            membership.roomId,
            parsed.data.privateRoomId,
            membership.userId,
          )
        ) {
          ack?.({ ok: false, messages: [], error: 'Unauthorized private room.' });
          return;
        }
        const key = `${membership.roomId}::dyn::${parsed.data.privateRoomId}`;
        const list = (dynamicHistories.get(key) ?? []).filter(
          (msg) => !options.isMutuallyBlocked?.(membership.roomId, membership.userId, msg.senderId),
        );
        ack?.({ ok: true, messages: list });
      },
    );

    socket.on(
      'chat:pin',
      (rawPayload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const membership = memberships.get(socket.id);
        const parsed = ChatPinRequestSchema.safeParse(rawPayload);
        if (!membership || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid pin payload.' });
          return;
        }
        const { channel, messageId, pinned } = parsed.data;
        if (channel !== 'global' && channel !== 'announcements') {
          ack?.({ ok: false, error: 'Pinning is supported only in Global or Announcements.' });
          return;
        }

        const list = getHistory(membership.roomId, channel, null);
        const idx = list.findIndex((m) => m.id === messageId);
        const target = list[idx];
        if (!target) {
          ack?.({ ok: false, error: 'Message not found.' });
          return;
        }
        // Only the original sender (or authorized moderator) may pin/unpin.
        if (
          target.senderId !== membership.userId &&
          !(options.allowMentionAll?.(membership.roomId, membership.userId) ?? false)
        ) {
          ack?.({ ok: false, error: 'Only the sender can pin or unpin this message.' });
          return;
        }
        const updated: ChatMessage = { ...target, pinned };
        list[idx] = updated;
        io.to(membership.roomId).emit('chat:pinned', { channel, messageId, pinned });
        ack?.({ ok: true });
      },
    );
  };

  const deleteMessageById = (roomId: string, channel: string, messageId: string): boolean => {
    for (const [key, list] of histories) {
      if (!key.startsWith(`${roomId}::${channel}::`)) continue;
      const idx = list.findIndex((m) => m.id === messageId);
      if (idx !== -1 && list[idx]) {
        list[idx] = {
          ...list[idx],
          body: 'Message removed by moderator',
          deletedByMod: true,
        };
        return true;
      }
    }
    return false;
  };

  const findMessageById = (roomId: string, messageId: string): ChatMessage | null => {
    for (const [key, list] of histories) {
      if (!key.startsWith(`${roomId}::`)) continue;
      const match = list.find((m) => m.id === messageId);
      if (match) return match;
    }
    for (const [key, list] of dynamicHistories) {
      if (!key.startsWith(`${roomId}::`)) continue;
      const match = list.find((m) => m.id === messageId);
      if (match) return match;
    }
    return null;
  };

  return {
    registerSocket,
    deliverChat,
    cleanupSocket,
    deleteMessageById,
    findMessageById,
  };
}
