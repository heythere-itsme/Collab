/**
 * @fileoverview Server-authoritative billboard poster store and Socket.IO
 * handlers enforcing `manage_posters` (own create/edit/delete), `remove_any_poster`
 * (other users' posters), per-slot `maxPosters` carousel rotation, rate limits,
 * XSS-safe text sanitization, URL validation (no SVG/`javascript:`/`data:`),
 * automatic expiry reaping, and server-side evidence fetch for reports.
 * @module @collab/server/sockets/posters
 * @see R1.3 — Designated wall posters & information billboards
 */

import { PosterCategorySchema, type PosterItem, type RoomMember } from '@collab/shared';
import { randomUUID } from 'node:crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import { validateSafePosterImageUrl } from '../routes/posters.route.js';
import type { RoomAccessStore } from '../state/roomAccessStore.js';
import { sanitizeChatBody, type ActiveSocketMembership } from './chat.socket.js';

const DEFAULT_MAX_POSTERS_PER_SLOT = 5;
const POSTER_RATE_LIMIT_MAX = 8;
const POSTER_RATE_LIMIT_WINDOW_MS = 10_000;
const EXPIRY_REAPER_INTERVAL_MS = 30_000;

const CreatePosterSchema = z.object({
  slotId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(1500),
  category: PosterCategorySchema,
  accentColorToken: z.string().trim().min(1).max(32).default('avatarLocal'),
  imageUrl: z.string().max(300).optional(),
  isPinned: z.boolean().optional(),
  expiresInMinutes: z.number().int().min(1).max(60 * 24 * 30).optional(),
});

const UpdatePosterSchema = z.object({
  posterId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(80).optional(),
  body: z.string().trim().min(1).max(1500).optional(),
  category: PosterCategorySchema.optional(),
  accentColorToken: z.string().trim().min(1).max(32).optional(),
  imageUrl: z.string().max(300).optional(),
  isPinned: z.boolean().optional(),
});

const DeletePosterSchema = z.object({
  posterId: z.string().trim().min(1).max(64),
});

export interface PostersRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly getPostersForRoom: (roomId: string) => PosterItem[];
  readonly getPosterById: (roomId: string, posterId: string) => PosterItem | null;
  readonly removePosterAsMod: (roomId: string, actorId: string, actorName: string, posterId: string) => { ok: boolean; error?: string };
  readonly dispose: () => void;
}

export function createPostersRelay(
  io: SocketIOServer,
  rooms: ReadonlyMap<string, Map<string, RoomMember>>,
  memberships: ReadonlyMap<string, ActiveSocketMembership>,
  accessStore: RoomAccessStore,
  options: { readonly now?: () => number; readonly maxPostersPerSlot?: number } = {},
): PostersRelay {
  const now = options.now ?? (() => Date.now());
  const maxPerSlot = options.maxPostersPerSlot ?? DEFAULT_MAX_POSTERS_PER_SLOT;
  const postersByRoom = new Map<string, Map<string, PosterItem>>();
  const rateTimestamps = new Map<string, number[]>();

  const getRoomMap = (roomId: string): Map<string, PosterItem> => {
    let map = postersByRoom.get(roomId);
    if (!map) {
      map = new Map();
      postersByRoom.set(roomId, map);
    }
    return map;
  };

  const allowRate = (socketId: string): boolean => {
    const ts = now();
    const list = (rateTimestamps.get(socketId) ?? []).filter(
      (t) => ts - t < POSTER_RATE_LIMIT_WINDOW_MS,
    );
    if (list.length >= POSTER_RATE_LIMIT_MAX) {
      rateTimestamps.set(socketId, list);
      return false;
    }
    list.push(ts);
    rateTimestamps.set(socketId, list);
    return true;
  };

  const sanitizePosterText = (raw: string, maxLen: number): string =>
    raw.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').replace(/[<>]/g, '').trim().slice(0, maxLen);

  const broadcastPosters = (roomId: string): void => {
    io.to(roomId).emit('posters:snapshot', {
      roomId,
      posters: getPostersForRoom(roomId),
    });
  };

  const getPostersForRoom = (roomId: string): PosterItem[] => {
    const map = postersByRoom.get(roomId);
    if (!map) return [];
    const ts = now();
    return Array.from(map.values())
      .filter((p) => p.expiresAt === null || p.expiresAt > ts)
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.updatedAt - a.updatedAt);
  };

  const getPosterById = (roomId: string, posterId: string): PosterItem | null => {
    return postersByRoom.get(roomId)?.get(posterId) ?? null;
  };

  const removePosterAsMod = (
    roomId: string,
    actorId: string,
    actorName: string,
    posterId: string,
  ): { ok: boolean; error?: string } => {
    const map = getRoomMap(roomId);
    const existing = map.get(posterId);
    if (!existing) return { ok: false, error: 'Poster not found.' };
    const isOwn = existing.authorId === actorId;
    const canDelete =
      (isOwn && accessStore.hasPermission(roomId, actorId, 'manage_posters')) ||
      accessStore.hasPermission(roomId, actorId, 'remove_any_poster');
    if (!canDelete) {
      return { ok: false, error: 'Insufficient permission to remove this poster.' };
    }
    map.delete(posterId);
    accessStore.appendAudit(roomId, actorId, actorName, 'poster:removed', posterId, existing.title);
    broadcastPosters(roomId);
    return { ok: true };
  };

  // Periodic expiry reaper purging expired posters and notifying clients.
  const reaper = setInterval(() => {
    const ts = now();
    for (const [roomId, map] of postersByRoom) {
      let changed = false;
      for (const [id, poster] of map) {
        if (poster.expiresAt !== null && poster.expiresAt <= ts) {
          map.delete(id);
          changed = true;
        }
      }
      if (changed) broadcastPosters(roomId);
    }
  }, EXPIRY_REAPER_INTERVAL_MS);
  reaper.unref?.();

  const registerSocket = (socket: Socket): void => {
    socket.on('posters:list', (ack?: (posters: PosterItem[]) => void) => {
      const m = memberships.get(socket.id);
      if (!m) {
        ack?.([]);
        return;
      }
      const list = getPostersForRoom(m.roomId);
      socket.emit('posters:snapshot', { roomId: m.roomId, posters: list });
      ack?.(list);
    });

    socket.on(
      'posters:create',
      (raw: unknown, ack?: (res: { ok: boolean; poster?: PosterItem; error?: string }) => void) => {
        const m = memberships.get(socket.id);
        const parsed = CreatePosterSchema.safeParse(raw);
        if (!m || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid poster payload.' });
          return;
        }
        if (!accessStore.hasPermission(m.roomId, m.userId, 'manage_posters')) {
          ack?.({ ok: false, error: 'Missing manage_posters permission.' });
          return;
        }
        if (!allowRate(socket.id)) {
          ack?.({ ok: false, error: 'Rate limit exceeded. Wait before posting again.' });
          return;
        }

        const safeImage = parsed.data.imageUrl
          ? validateSafePosterImageUrl(parsed.data.imageUrl)
          : undefined;
        if (parsed.data.imageUrl && !safeImage) {
          ack?.({
            ok: false,
            error: 'Invalid image URL (SVG, javascript:, and data: URLs are rejected).',
          });
          return;
        }

        const map = getRoomMap(m.roomId);
        const existingInSlot = Array.from(map.values()).filter(
          (p) => p.slotId === parsed.data.slotId,
        );
        if (existingInSlot.length >= maxPerSlot) {
          // Evict oldest unpinned poster to keep carousel rotating smoothly.
          const oldest = existingInSlot
            .filter((p) => !p.isPinned)
            .sort((a, b) => a.createdAt - b.createdAt)[0];
          if (!oldest) {
            ack?.({ ok: false, error: 'Billboard slot is full of pinned posters.' });
            return;
          }
          map.delete(oldest.posterId);
        }

        const member = rooms.get(m.roomId)?.get(m.userId);
        const ts = now();
        const poster: PosterItem = {
          posterId: randomUUID(),
          roomId: m.roomId,
          slotId: parsed.data.slotId,
          authorId: m.userId,
          authorName: member?.displayName ?? m.userId,
          title: sanitizeChatBody(parsed.data.title).slice(0, 80),
          body: sanitizePosterText(parsed.data.body, 1500),
          category: parsed.data.category,
          accentColorToken: parsed.data.accentColorToken,
          ...(safeImage ? { imageUrl: safeImage } : {}),
          isPinned: parsed.data.isPinned ?? false,
          createdAt: ts,
          updatedAt: ts,
          expiresAt: parsed.data.expiresInMinutes
            ? ts + parsed.data.expiresInMinutes * 60_000
            : null,
        };
        map.set(poster.posterId, poster);
        accessStore.appendAudit(m.roomId, m.userId, poster.authorName, 'poster:created', poster.posterId, `${poster.slotId}: ${poster.title}`);
        broadcastPosters(m.roomId);
        ack?.({ ok: true, poster });
      },
    );

    socket.on(
      'posters:update',
      (raw: unknown, ack?: (res: { ok: boolean; poster?: PosterItem; error?: string }) => void) => {
        const m = memberships.get(socket.id);
        const parsed = UpdatePosterSchema.safeParse(raw);
        if (!m || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid poster update payload.' });
          return;
        }
        const map = getRoomMap(m.roomId);
        const existing = map.get(parsed.data.posterId);
        if (!existing) {
          ack?.({ ok: false, error: 'Poster not found.' });
          return;
        }
        const isOwn = existing.authorId === m.userId;
        const canEdit =
          (isOwn && accessStore.hasPermission(m.roomId, m.userId, 'manage_posters')) ||
          accessStore.hasPermission(m.roomId, m.userId, 'remove_any_poster');
        if (!canEdit) {
          ack?.({ ok: false, error: 'Insufficient permission to edit this poster.' });
          return;
        }

        const safeImage =
          parsed.data.imageUrl !== undefined
            ? validateSafePosterImageUrl(parsed.data.imageUrl)
            : existing.imageUrl;
        if (parsed.data.imageUrl && !safeImage) {
          ack?.({ ok: false, error: 'Invalid image URL.' });
          return;
        }

        const updated: PosterItem = {
          ...existing,
          ...(parsed.data.title !== undefined ? { title: sanitizeChatBody(parsed.data.title).slice(0, 80) } : {}),
          ...(parsed.data.body !== undefined ? { body: sanitizePosterText(parsed.data.body, 1500) } : {}),
          ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
          ...(parsed.data.accentColorToken !== undefined ? { accentColorToken: parsed.data.accentColorToken } : {}),
          ...(safeImage ? { imageUrl: safeImage } : {}),
          ...(parsed.data.isPinned !== undefined ? { isPinned: parsed.data.isPinned } : {}),
          updatedAt: now(),
        };
        map.set(updated.posterId, updated);
        const member = rooms.get(m.roomId)?.get(m.userId);
        accessStore.appendAudit(m.roomId, m.userId, member?.displayName ?? m.userId, 'poster:edited', updated.posterId, updated.title);
        broadcastPosters(m.roomId);
        ack?.({ ok: true, poster: updated });
      },
    );

    socket.on('posters:delete', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const m = memberships.get(socket.id);
      const parsed = DeletePosterSchema.safeParse(raw);
      if (!m || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid delete payload.' });
        return;
      }
      const member = rooms.get(m.roomId)?.get(m.userId);
      ack?.(removePosterAsMod(m.roomId, m.userId, member?.displayName ?? m.userId, parsed.data.posterId));
    });
  };

  return {
    registerSocket,
    getPostersForRoom,
    getPosterById,
    removePosterAsMod,
    dispose: () => clearInterval(reaper),
  };
}
