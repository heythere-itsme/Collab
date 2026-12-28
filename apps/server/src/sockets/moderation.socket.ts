/**
 * @fileoverview Socket.IO moderation suite (`kick_member`, `ban_member`,
 * `server_mute_member`, `moderate_chat`, `broadcast_megaphone`, `host_stage_events`).
 * Enforces permission hierarchy (never targeting Creator or equal/higher roles)
 * and drives LiveKit SFU `removeParticipant()` and `mutePublishedTrack()`.
 * @module @collab/server/sockets/moderation
 * @see R1.4 — Moderation suite, megaphone & video stage controls
 */

import type { RoomMember, StageModState } from '@collab/shared';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { LiveKitIsolationService } from '../services/livekitIsolation.js';
import type { RoomAccessStore } from '../state/roomAccessStore.js';
import type { ActiveSocketMembership } from './chat.socket.js';

const KickBanSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
  reason: z.string().trim().max(200).optional(),
  durationMinutes: z.number().int().min(1).max(60 * 24 * 30).optional(),
});

const ServerMuteSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
  muted: z.boolean(),
  durationMinutes: z.number().int().min(1).max(1440).optional(),
  reason: z.string().trim().max(200).optional(),
});

const DeleteChatSchema = z.object({
  channel: z.enum(['global', 'proximity', 'private_room', 'announcements']),
  messageId: z.string().trim().min(1).max(64),
});

const SlowModeSchema = z.object({
  seconds: z.number().int().min(0).max(120),
});

const StageUpdateSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  spotlightPeerId: z.string().trim().min(1).max(64).nullable().optional(),
  isEntryLocked: z.boolean().optional(),
  audienceMicLocked: z.boolean().optional(),
});

const StageHandSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  raise: z.boolean(),
});

const StageApproveSchema = z.object({
  zoneId: z.string().trim().min(1).max(64),
  targetUserId: z.string().trim().min(1).max(64),
  approve: z.boolean(),
});

export interface ModerationRelayDeps {
  readonly accessStore: RoomAccessStore;
  readonly isolation: LiveKitIsolationService;
  readonly broadcastAccessSnapshot: (roomId: string) => void;
  readonly disconnectUser: (roomId: string, userId: string) => void;
  readonly deleteMessageById: (roomId: string, channel: string, messageId: string) => boolean;
}

export interface ModerationRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly kickUserAsMod: (roomId: string, actorId: string, actorName: string, targetId: string, reason?: string) => { ok: boolean; error?: string };
  readonly banUserAsMod: (roomId: string, actorId: string, actorName: string, targetId: string, reason?: string, durationMs?: number) => { ok: boolean; error?: string };
  readonly muteUserAsMod: (roomId: string, actorId: string, actorName: string, targetId: string, muted: boolean, durationMs?: number, reason?: string) => { ok: boolean; error?: string };
  readonly getStageState: (roomId: string, zoneId: string) => StageModState;
}

export function createModerationRelay(
  io: SocketIOServer,
  rooms: ReadonlyMap<string, Map<string, RoomMember>>,
  memberships: ReadonlyMap<string, ActiveSocketMembership>,
  deps: ModerationRelayDeps,
): ModerationRelay {
  const stageStates = new Map<string, StageModState>();

  const stageKey = (roomId: string, zoneId: string): string => `${roomId}:${zoneId}`;

  const getStageState = (roomId: string, zoneId: string): StageModState => {
    const key = stageKey(roomId, zoneId);
    let st = stageStates.get(key);
    if (!st) {
      st = {
        zoneId,
        spotlightPeerId: null,
        isEntryLocked: false,
        audienceMicLocked: false,
        raisedHands: [],
        approvedSpeakers: [],
      };
      stageStates.set(key, st);
    }
    return st;
  };

  const broadcastStage = (roomId: string, zoneId: string): void => {
    io.to(roomId).emit('stage:state', getStageState(roomId, zoneId));
  };

  const emitToUser = (roomId: string, userId: string, event: string, payload: unknown): void => {
    for (const [socketId, m] of memberships) {
      if (m.roomId === roomId && m.userId === userId) {
        io.to(socketId).emit(event, payload);
      }
    }
  };

  const kickUserAsMod = (
    roomId: string,
    actorId: string,
    actorName: string,
    targetId: string,
    reason?: string,
  ): { ok: boolean; error?: string } => {
    if (!deps.accessStore.hasPermission(roomId, actorId, 'kick_member')) {
      return { ok: false, error: 'Missing kick_member permission.' };
    }
    const check = deps.accessStore.canTargetMember(roomId, actorId, targetId);
    if (!check.ok) return check;

    deps.accessStore.recordKickCooldown(roomId, targetId, undefined, reason);
    deps.accessStore.appendAudit(roomId, actorId, actorName, 'member:kicked', targetId, reason ?? 'Kicked by moderator');
    emitToUser(roomId, targetId, 'mod:removed', {
      type: 'kick',
      reason: reason ?? 'Removed from room by a moderator.',
    });
    void deps.isolation.removeParticipant(roomId, targetId);
    deps.disconnectUser(roomId, targetId);
    return { ok: true };
  };

  const banUserAsMod = (
    roomId: string,
    actorId: string,
    actorName: string,
    targetId: string,
    reason?: string,
    durationMs?: number,
  ): { ok: boolean; error?: string } => {
    if (!deps.accessStore.hasPermission(roomId, actorId, 'ban_member')) {
      return { ok: false, error: 'Missing ban_member permission.' };
    }
    const check = deps.accessStore.canTargetMember(roomId, actorId, targetId);
    if (!check.ok) return check;

    deps.accessStore.banMember(roomId, actorId, actorName, targetId, reason, durationMs);
    emitToUser(roomId, targetId, 'mod:removed', {
      type: 'ban',
      reason: reason ?? 'Banned from room by a moderator.',
    });
    void deps.isolation.removeParticipant(roomId, targetId);
    deps.disconnectUser(roomId, targetId);
    deps.broadcastAccessSnapshot(roomId);
    return { ok: true };
  };

  const muteUserAsMod = (
    roomId: string,
    actorId: string,
    actorName: string,
    targetId: string,
    muted: boolean,
    durationMs?: number,
    reason?: string,
  ): { ok: boolean; error?: string } => {
    if (!deps.accessStore.hasPermission(roomId, actorId, 'server_mute_member')) {
      return { ok: false, error: 'Missing server_mute_member permission.' };
    }
    const check = deps.accessStore.canTargetMember(roomId, actorId, targetId);
    if (!check.ok) return check;

    deps.accessStore.setServerMute(roomId, actorId, actorName, targetId, muted, durationMs, reason);
    void deps.isolation.setParticipantServerMuted(roomId, targetId, muted);
    emitToUser(roomId, targetId, 'mod:server_muted', {
      muted,
      reason: reason ?? 'Server-muted by Moderator',
      expiresAt: muted && durationMs ? Date.now() + durationMs : null,
    });
    deps.broadcastAccessSnapshot(roomId);
    return { ok: true };
  };

  const registerSocket = (socket: Socket): void => {
    const getCtx = () => {
      const m = memberships.get(socket.id);
      if (!m) return null;
      return { m, name: rooms.get(m.roomId)?.get(m.userId)?.displayName ?? m.userId };
    };

    socket.on('mod:kick', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = KickBanSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid kick payload.' });
        return;
      }
      ack?.(kickUserAsMod(ctx.m.roomId, ctx.m.userId, ctx.name, parsed.data.targetUserId, parsed.data.reason));
    });

    socket.on('mod:ban', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = KickBanSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid ban payload.' });
        return;
      }
      ack?.(
        banUserAsMod(
          ctx.m.roomId,
          ctx.m.userId,
          ctx.name,
          parsed.data.targetUserId,
          parsed.data.reason,
          parsed.data.durationMinutes ? parsed.data.durationMinutes * 60_000 : undefined,
        ),
      );
    });

    socket.on('mod:unban', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = z.object({ targetUserId: z.string().trim().min(1).max(64) }).safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid unban payload.' });
        return;
      }
      const res = deps.accessStore.unbanMember(ctx.m.roomId, ctx.m.userId, ctx.name, parsed.data.targetUserId);
      if (res.ok) deps.broadcastAccessSnapshot(ctx.m.roomId);
      ack?.(res);
    });

    socket.on('mod:server_mute', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = ServerMuteSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid server mute payload.' });
        return;
      }
      ack?.(
        muteUserAsMod(
          ctx.m.roomId,
          ctx.m.userId,
          ctx.name,
          parsed.data.targetUserId,
          parsed.data.muted,
          parsed.data.durationMinutes ? parsed.data.durationMinutes * 60_000 : undefined,
          parsed.data.reason,
        ),
      );
    });

    socket.on('mod:delete_message', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = DeleteChatSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid message delete payload.' });
        return;
      }
      if (!deps.accessStore.hasPermission(ctx.m.roomId, ctx.m.userId, 'moderate_chat')) {
        ack?.({ ok: false, error: 'Missing moderate_chat permission.' });
        return;
      }
      const ok = deps.deleteMessageById(ctx.m.roomId, parsed.data.channel, parsed.data.messageId);
      if (!ok) {
        ack?.({ ok: false, error: 'Message not found.' });
        return;
      }
      deps.accessStore.appendAudit(ctx.m.roomId, ctx.m.userId, ctx.name, 'chat:message_deleted', parsed.data.messageId, parsed.data.channel);
      io.to(ctx.m.roomId).emit('chat:deleted', {
        channel: parsed.data.channel,
        messageId: parsed.data.messageId,
      });
      ack?.({ ok: true });
    });

    socket.on('mod:slow_mode', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = SlowModeSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid slow-mode payload.' });
        return;
      }
      if (!deps.accessStore.hasPermission(ctx.m.roomId, ctx.m.userId, 'moderate_chat')) {
        ack?.({ ok: false, error: 'Missing moderate_chat permission.' });
        return;
      }
      deps.accessStore.setChatSlowMode(ctx.m.roomId, ctx.m.userId, ctx.name, parsed.data.seconds);
      deps.broadcastAccessSnapshot(ctx.m.roomId);
      ack?.({ ok: true });
    });

    socket.on('mod:megaphone', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = z.object({ active: z.boolean() }).safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid megaphone payload.' });
        return;
      }
      if (!deps.accessStore.hasPermission(ctx.m.roomId, ctx.m.userId, 'broadcast_megaphone')) {
        ack?.({ ok: false, error: 'Missing broadcast_megaphone permission.' });
        return;
      }
      deps.accessStore.setMegaphoneActive(ctx.m.roomId, parsed.data.active ? ctx.m.userId : null);
      if (parsed.data.active) {
        deps.accessStore.appendAudit(ctx.m.roomId, ctx.m.userId, ctx.name, 'broadcast:megaphone_started');
      }
      io.to(ctx.m.roomId).emit('mod:megaphone', {
        activeUserId: parsed.data.active ? ctx.m.userId : null,
        displayName: ctx.name,
      });
      deps.broadcastAccessSnapshot(ctx.m.roomId);
      ack?.({ ok: true });
    });

    socket.on('stage:update', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = StageUpdateSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid stage update payload.' });
        return;
      }
      if (!deps.accessStore.hasPermission(ctx.m.roomId, ctx.m.userId, 'host_stage_events')) {
        ack?.({ ok: false, error: 'Missing host_stage_events permission.' });
        return;
      }
      const st = getStageState(ctx.m.roomId, parsed.data.zoneId);
      stageStates.set(stageKey(ctx.m.roomId, parsed.data.zoneId), {
        ...st,
        ...(parsed.data.spotlightPeerId !== undefined ? { spotlightPeerId: parsed.data.spotlightPeerId } : {}),
        ...(parsed.data.isEntryLocked !== undefined ? { isEntryLocked: parsed.data.isEntryLocked } : {}),
        ...(parsed.data.audienceMicLocked !== undefined ? { audienceMicLocked: parsed.data.audienceMicLocked } : {}),
      });
      broadcastStage(ctx.m.roomId, parsed.data.zoneId);
      ack?.({ ok: true });
    });

    socket.on('stage:raise_hand', (raw: unknown) => {
      const ctx = getCtx();
      const parsed = StageHandSchema.safeParse(raw);
      if (!ctx || !parsed.success) return;
      const st = getStageState(ctx.m.roomId, parsed.data.zoneId);
      const filtered = st.raisedHands.filter((h) => h.userId !== ctx.m.userId);
      if (parsed.data.raise) {
        filtered.push({ userId: ctx.m.userId, displayName: ctx.name, requestedAt: Date.now() });
      }
      stageStates.set(stageKey(ctx.m.roomId, parsed.data.zoneId), { ...st, raisedHands: filtered });
      broadcastStage(ctx.m.roomId, parsed.data.zoneId);
    });

    socket.on('stage:approve_speaker', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getCtx();
      const parsed = StageApproveSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid approve payload.' });
        return;
      }
      if (!deps.accessStore.hasPermission(ctx.m.roomId, ctx.m.userId, 'host_stage_events')) {
        ack?.({ ok: false, error: 'Missing host_stage_events permission.' });
        return;
      }
      const st = getStageState(ctx.m.roomId, parsed.data.zoneId);
      const approved = new Set(st.approvedSpeakers);
      if (parsed.data.approve) approved.add(parsed.data.targetUserId);
      else approved.delete(parsed.data.targetUserId);
      stageStates.set(stageKey(ctx.m.roomId, parsed.data.zoneId), {
        ...st,
        raisedHands: st.raisedHands.filter((h) => h.userId !== parsed.data.targetUserId),
        approvedSpeakers: Array.from(approved),
      });
      broadcastStage(ctx.m.roomId, parsed.data.zoneId);
      ack?.({ ok: true });
    });
  };

  return {
    registerSocket,
    kickUserAsMod,
    banUserAsMod,
    muteUserAsMod,
    getStageState,
  };
}
