/**
 * @fileoverview Socket.IO handlers enforcing Creator-only RBAC role management,
 * per-member permission overrides, ownership transfer, and read-only audit log
 * access (Creator + `view_reports_and_modlog`).
 * @module @collab/server/sockets/roles
 * @see R1.1 — Creator-only RBAC, custom roles & audit trail
 */

import { PermissionSchema, RoleDefinitionSchema, type RoomMember } from '@collab/shared';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { RoomAccessStore } from '../state/roomAccessStore.js';
import type { ActiveSocketMembership } from './chat.socket.js';

const DeleteRoleSchema = z.object({ roleId: z.string().trim().min(1).max(64) });
const AssignRolesSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
  roleIds: z.array(z.string().trim().min(1).max(64)).max(12),
});
const OverrideSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
  permission: PermissionSchema,
  mode: z.enum(['allow', 'deny', 'inherit']),
});
const TransferCreatorSchema = z.object({
  newCreatorId: z.string().trim().min(1).max(64),
});
const SetCustomTagsSchema = z.object({
  targetUserId: z.string().trim().min(1).max(64),
  tags: z.array(z.string().max(32)).max(8),
});
const SetStatusTagSchema = z.object({
  tag: z.string().max(32).nullable(),
});

export interface RolesRelay {
  readonly registerSocket: (socket: Socket) => void;
  readonly broadcastAccessSnapshot: (roomId: string) => void;
}

/**
 * Registers Creator-only role management handlers with server-authoritative guards.
 *
 * WHY (R1.1): Even users holding `Moderator` or `kick_member` MUST NOT create
 * roles, escalate their own permissions, or target the Room Creator. Every
 * handler checks `accessStore.isCreator(roomId, socketUserId)` strictly server-side.
 */
export function createRolesRelay(
  io: SocketIOServer,
  rooms: ReadonlyMap<string, Map<string, RoomMember>>,
  memberships: ReadonlyMap<string, ActiveSocketMembership>,
  accessStore: RoomAccessStore,
): RolesRelay {
  const broadcastAccessSnapshot = (roomId: string): void => {
    for (const [socketId, m] of memberships) {
      if (m.roomId !== roomId) continue;
      io.to(socketId).emit('access:snapshot', accessStore.serializeSnapshot(roomId, m.userId));
    }
  };

  const getContext = (socket: Socket) => {
    const m = memberships.get(socket.id);
    if (!m) return null;
    const member = rooms.get(m.roomId)?.get(m.userId);
    return { m, displayName: member?.displayName ?? m.userId };
  };

  const registerSocket = (socket: Socket): void => {
    socket.on('roles:sync', () => {
      const ctx = getContext(socket);
      if (!ctx) return;
      socket.emit('access:snapshot', accessStore.serializeSnapshot(ctx.m.roomId, ctx.m.userId));
    });

    socket.on('roles:upsert', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getContext(socket);
      const parsed = RoleDefinitionSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid role definition payload.' });
        return;
      }
      const res = accessStore.upsertRole(ctx.m.roomId, ctx.m.userId, ctx.displayName, parsed.data);
      if (!res.ok) {
        ack?.(res);
        return;
      }
      broadcastAccessSnapshot(ctx.m.roomId);
      ack?.({ ok: true });
    });

    socket.on('roles:delete', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getContext(socket);
      const parsed = DeleteRoleSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid role delete payload.' });
        return;
      }
      const res = accessStore.deleteRole(ctx.m.roomId, ctx.m.userId, ctx.displayName, parsed.data.roleId);
      if (res.ok) broadcastAccessSnapshot(ctx.m.roomId);
      ack?.(res);
    });

    socket.on('roles:assign', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getContext(socket);
      const parsed = AssignRolesSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid role assignment payload.' });
        return;
      }
      const res = accessStore.setMemberRoles(
        ctx.m.roomId,
        ctx.m.userId,
        ctx.displayName,
        parsed.data.targetUserId,
        parsed.data.roleIds,
      );
      if (res.ok) broadcastAccessSnapshot(ctx.m.roomId);
      ack?.(res);
    });

    socket.on('roles:override', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getContext(socket);
      const parsed = OverrideSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid permission override payload.' });
        return;
      }
      const res = accessStore.setMemberOverride(
        ctx.m.roomId,
        ctx.m.userId,
        ctx.displayName,
        parsed.data.targetUserId,
        parsed.data.permission,
        parsed.data.mode,
      );
      if (res.ok) broadcastAccessSnapshot(ctx.m.roomId);
      ack?.(res);
    });

    socket.on('roles:set_tags', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getContext(socket);
      const parsed = SetCustomTagsSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid user tags payload.' });
        return;
      }
      const res = accessStore.setMemberCustomTags(
        ctx.m.roomId,
        ctx.m.userId,
        ctx.displayName,
        parsed.data.targetUserId,
        parsed.data.tags,
      );
      if (res.ok) broadcastAccessSnapshot(ctx.m.roomId);
      ack?.(res);
    });

    socket.on('profile:set_status_tag', (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const ctx = getContext(socket);
      const parsed = SetStatusTagSchema.safeParse(raw);
      if (!ctx || !parsed.success) {
        ack?.({ ok: false, error: 'Invalid status tag payload.' });
        return;
      }
      const res = accessStore.setOwnStatusTag(ctx.m.roomId, ctx.m.userId, parsed.data.tag);
      if (res.ok) broadcastAccessSnapshot(ctx.m.roomId);
      ack?.(res);
    });

    socket.on(
      'roles:transfer',
      (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const ctx = getContext(socket);
        const parsed = TransferCreatorSchema.safeParse(raw);
        if (!ctx || !parsed.success) {
          ack?.({ ok: false, error: 'Invalid transfer payload.' });
          return;
        }
        const res = accessStore.transferCreator(
          ctx.m.roomId,
          ctx.m.userId,
          ctx.displayName,
          parsed.data.newCreatorId,
        );
        if (!res.ok) {
          ack?.(res);
          return;
        }
        // Issue the new Creator token privately to the new Creator's socket.
        for (const [socketId, m] of memberships) {
          if (m.roomId === ctx.m.roomId && m.userId === parsed.data.newCreatorId) {
            io.to(socketId).emit('access:creator_token', { token: res.newCreatorToken });
          }
        }
        broadcastAccessSnapshot(ctx.m.roomId);
        ack?.({ ok: true });
      },
    );

    socket.on('audit:list', (ack?: (res: { ok: boolean; entries: unknown[]; error?: string }) => void) => {
      const ctx = getContext(socket);
      if (!ctx) {
        ack?.({ ok: false, entries: [], error: 'Not joined to a room.' });
        return;
      }
      if (
        !accessStore.isCreator(ctx.m.roomId, ctx.m.userId) &&
        !accessStore.hasPermission(ctx.m.roomId, ctx.m.userId, 'view_reports_and_modlog')
      ) {
        ack?.({ ok: false, entries: [], error: 'Missing view_reports_and_modlog permission.' });
        return;
      }
      ack?.({ ok: true, entries: accessStore.getAuditLog(ctx.m.roomId) });
    });
  };

  return { registerSocket, broadcastAccessSnapshot };
}
