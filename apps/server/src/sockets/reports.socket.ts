/**
 * @fileoverview Server-authoritative universal reporting relay (`user`,
 * `chat_message`, `poster`). Always captures server-side evidence snapshots
 * (never trusting client-quoted text), enforces anti-abuse cooldown & target
 * deduplication, keeps `reporterId` hidden from targets, optionally chains
 * mutual block (`R1.5`), and restricts queue visibility strictly to the Creator
 * and holders of `view_reports_and_modlog`.
 * @module @collab/server/sockets/reports
 * @see R1.6 — Universal reporting system & moderation queue
 */

import {
  ReportCategorySchema,
  ReportStatusSchema,
  ReportTargetTypeSchema,
  type ChatMessage,
  type PosterItem,
  type ReportEntry,
  type RoomMember,
} from '@collab/shared';
import { randomUUID } from 'node:crypto';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { RoomAccessStore } from '../state/roomAccessStore.js';
import type { MutualBlockRelay } from './block.socket.js';
import { sanitizeChatBody, type ActiveSocketMembership } from './chat.socket.js';

const REPORT_COOLDOWN_MS = 10_000;
const DEDUPE_WINDOW_MS = 60_000;

const SubmitReportSchema = z.object({
  targetType: ReportTargetTypeSchema,
  targetId: z.string().trim().min(1).max(64),
  category: ReportCategorySchema,
  description: z.string().trim().max(500).optional(),
  zoneId: z.string().nullable().optional(),
  alsoBlockUser: z.boolean().optional(),
});

const ResolveReportSchema = z.object({
  reportId: z.string().trim().min(1).max(64),
  status: ReportStatusSchema,
  modNote: z.string().trim().max(400).optional(),
});

export interface ReportsRelayDeps {
  readonly accessStore: RoomAccessStore;
  readonly blockRelay: MutualBlockRelay;
  readonly findChatMessage: (roomId: string, messageId: string) => ChatMessage | null;
  readonly findPoster: (roomId: string, posterId: string) => PosterItem | null;
  readonly now?: () => number;
}

export interface ReportsRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly getReportsForMod: (roomId: string, viewerId: string) => ReportEntry[];
}

export function createReportsRelay(
  io: SocketIOServer,
  rooms: ReadonlyMap<string, Map<string, RoomMember>>,
  memberships: ReadonlyMap<string, ActiveSocketMembership>,
  deps: ReportsRelayDeps,
): ReportsRelay {
  const now = deps.now ?? (() => Date.now());
  const reportsByRoom = new Map<string, ReportEntry[]>();
  const lastReportAt = new Map<string, number>();
  const dedupeAt = new Map<string, number>();

  const canViewReports = (roomId: string, userId: string): boolean =>
    deps.accessStore.isCreator(roomId, userId) ||
    deps.accessStore.hasPermission(roomId, userId, 'view_reports_and_modlog');

  const notifyModerators = (roomId: string): void => {
    const list = reportsByRoom.get(roomId) ?? [];
    for (const [socketId, m] of memberships) {
      if (m.roomId !== roomId) continue;
      if (canViewReports(roomId, m.userId)) {
        io.to(socketId).emit('reports:snapshot', { roomId, reports: [...list].reverse() });
      }
    }
  };

  const getReportsForMod = (roomId: string, viewerId: string): ReportEntry[] => {
    if (!canViewReports(roomId, viewerId)) return [];
    return [...(reportsByRoom.get(roomId) ?? [])].reverse();
  };

  const registerSocket = (socket: Socket): void => {
    socket.on(
      'report:submit',
      (raw: unknown, ack?: (res: { ok: boolean; reportId?: string; error?: string }) => void) => {
        const m = memberships.get(socket.id);
        const parsed = SubmitReportSchema.safeParse(raw);
        if (!m || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid report payload.' });
          return;
        }
        const ts = now();
        const cooldownKey = `${m.roomId}:${m.userId}`;
        if (ts - (lastReportAt.get(cooldownKey) ?? 0) < REPORT_COOLDOWN_MS) {
          ack?.({ ok: false, error: 'Please wait a few seconds before submitting another report.' });
          return;
        }
        const dKey = `${m.roomId}:${m.userId}:${parsed.data.targetType}:${parsed.data.targetId}`;
        if (ts - (dedupeAt.get(dKey) ?? 0) < DEDUPE_WINDOW_MS) {
          ack?.({ ok: false, error: 'You already reported this item recently.' });
          return;
        }

        // WHY (R1.6): Capture authoritative server-side evidence snapshots so
        // reporters cannot fabricate quotes or tamper with poster/message content.
        let targetOwnerId: string | undefined;
        const evidence: ReportEntry['evidenceSnapshot'] = { capturedAt: ts };
        if (parsed.data.targetType === 'chat_message') {
          const msg = deps.findChatMessage(m.roomId, parsed.data.targetId);
          if (msg) {
            targetOwnerId = msg.senderId;
            evidence.body = msg.body;
            evidence.authorName = msg.senderName;
            evidence.channel = msg.channel ?? 'proximity';
          }
        } else if (parsed.data.targetType === 'poster') {
          const poster = deps.findPoster(m.roomId, parsed.data.targetId);
          if (poster) {
            targetOwnerId = poster.authorId;
            evidence.title = poster.title;
            evidence.body = poster.body;
            evidence.authorName = poster.authorName;
            if (poster.imageUrl) evidence.imageUrl = poster.imageUrl;
          }
        } else {
          const user = rooms.get(m.roomId)?.get(parsed.data.targetId);
          targetOwnerId = parsed.data.targetId;
          if (user) evidence.authorName = user.displayName;
        }

        const reporterName = rooms.get(m.roomId)?.get(m.userId)?.displayName ?? m.userId;
        const entry: ReportEntry = {
          reportId: randomUUID(),
          roomId: m.roomId,
          reporterId: m.userId,
          reporterName,
          targetType: parsed.data.targetType,
          targetId: parsed.data.targetId,
          ...(targetOwnerId ? { targetOwnerId } : {}),
          category: parsed.data.category,
          ...(parsed.data.description
            ? { description: sanitizeChatBody(parsed.data.description).slice(0, 500) }
            : {}),
          zoneId: parsed.data.zoneId ?? null,
          evidenceSnapshot: evidence,
          status: 'open',
          createdAt: ts,
          updatedAt: ts,
        };

        let list = reportsByRoom.get(m.roomId);
        if (!list) {
          list = [];
          reportsByRoom.set(m.roomId, list);
        }
        list.push(entry);
        lastReportAt.set(cooldownKey, ts);
        dedupeAt.set(dKey, ts);

        if (parsed.data.alsoBlockUser && targetOwnerId && targetOwnerId !== m.userId) {
          deps.blockRelay.addBlock(m.roomId, m.userId, targetOwnerId);
        }

        deps.accessStore.appendAudit(m.roomId, m.userId, reporterName, 'report:submitted', entry.reportId, `${entry.targetType}:${entry.category}`);
        notifyModerators(m.roomId);
        ack?.({ ok: true, reportId: entry.reportId });
      },
    );

    socket.on('report:list', (ack?: (res: { ok: boolean; reports: ReportEntry[]; error?: string }) => void) => {
      const m = memberships.get(socket.id);
      if (!m) {
        ack?.({ ok: false, reports: [], error: 'Not in a room.' });
        return;
      }
      if (!canViewReports(m.roomId, m.userId)) {
        ack?.({ ok: false, reports: [], error: 'Missing view_reports_and_modlog permission.' });
        return;
      }
      ack?.({ ok: true, reports: getReportsForMod(m.roomId, m.userId) });
    });

    socket.on(
      'report:resolve',
      (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const m = memberships.get(socket.id);
        const parsed = ResolveReportSchema.safeParse(raw);
        if (!m || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid report resolution payload.' });
          return;
        }
        if (!canViewReports(m.roomId, m.userId)) {
          ack?.({ ok: false, error: 'Missing view_reports_and_modlog permission.' });
          return;
        }
        const list = reportsByRoom.get(m.roomId) ?? [];
        const idx = list.findIndex((r) => r.reportId === parsed.data.reportId);
        const existing = list[idx];
        if (!existing) {
          ack?.({ ok: false, error: 'Report not found.' });
          return;
        }
        const modName = rooms.get(m.roomId)?.get(m.userId)?.displayName ?? m.userId;
        list[idx] = {
          ...existing,
          status: parsed.data.status,
          ...(parsed.data.modNote ? { modNote: sanitizeChatBody(parsed.data.modNote).slice(0, 400) } : {}),
          resolvedBy: m.userId,
          updatedAt: now(),
        };
        deps.accessStore.appendAudit(m.roomId, m.userId, modName, `report:${parsed.data.status}`, existing.reportId, parsed.data.modNote);
        notifyModerators(m.roomId);
        ack?.({ ok: true });
      },
    );
  };

  return { registerSocket, getReportsForMod };
}
