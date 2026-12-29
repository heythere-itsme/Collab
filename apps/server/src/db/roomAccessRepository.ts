/**
 * @fileoverview Supabase persistence adapter wrapping `RoomAccessStore` hot
 * in-memory state with PostgreSQL hydration/writes for `public.rooms`,
 * `public.room_roles`, `public.room_member_roles`, `public.room_bans`,
 * `public.user_reports`, and `public.moderation_audit_log`.
 * @module @collab/server/db/roomAccessRepository
 * @see DB1.2 — RBAC, room ownership & moderation persistence tables
 * @see DB1.4 — Backend repository adapter & ban checks on token/socket join
 */

import type { Json, Permission, RoleDefinition } from '@collab/shared';
import { createSeededRoleTemplates, type RoomAccessStore } from '../state/roomAccessStore.js';
import type { SupabaseAdminClient } from './supabaseAdmin.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RoomAccessRepository {
  readonly hydrateRoom: (roomSlug: string, store: RoomAccessStore) => Promise<void>;
  readonly checkActiveBan: (
    roomSlug: string,
    userId: string,
  ) => Promise<{ banned: false } | { banned: true; reason: string }>;
  readonly persistCreator: (roomSlug: string, creatorId: string) => void;
  readonly persistRoleUpsert: (roomSlug: string, role: RoleDefinition) => void;
  readonly persistRoleDelete: (roomSlug: string, roleName: string) => void;
  readonly persistBan: (
    roomSlug: string,
    userId: string,
    bannedBy: string | null,
    reason: string | undefined,
    expiresAt: number | null,
  ) => void;
  readonly persistUnban: (roomSlug: string, userId: string) => void;
  readonly persistAudit: (
    roomSlug: string,
    actorId: string | null,
    action: string,
    targetUserId: string | null,
    details: Record<string, Json>,
  ) => void;
}

/**
 * Creates a Supabase-backed `RoomAccessRepository` that keeps mutations
 * non-blocking on the real-time Socket.IO thread while ensuring bans, roles,
 * room ownership, and moderation logs survive server restarts.
 */
export function createRoomAccessRepository(client: SupabaseAdminClient): RoomAccessRepository {
  const roomUuidCache = new Map<string, string>();
  const hydratedRooms = new Set<string>();

  const ensureRoomUuid = async (roomSlug: string): Promise<string | null> => {
    const cached = roomUuidCache.get(roomSlug);
    if (cached) return cached;

    const { data: existing } = await client
      .from('rooms')
      .select('id')
      .eq('slug', roomSlug)
      .maybeSingle();

    if (existing?.id) {
      roomUuidCache.set(roomSlug, existing.id);
      return existing.id;
    }

    const { data: created, error } = await client
      .from('rooms')
      .upsert(
        {
          slug: roomSlug,
          name: roomSlug,
        },
        { onConflict: 'slug' },
      )
      .select('id')
      .maybeSingle();

    if (error || !created?.id) return null;
    roomUuidCache.set(roomSlug, created.id);
    return created.id;
  };

  const fireAndForget = (task: Promise<void>): void => {
    void task.catch((err: unknown) => {
      console.warn('[roomAccessRepository] async persist skipped:', err instanceof Error ? err.message : String(err));
    });
  };

  return {
    hydrateRoom: async (roomSlug, store) => {
      if (hydratedRooms.has(roomSlug)) return;
      hydratedRooms.add(roomSlug);
      const roomId = await ensureRoomUuid(roomSlug);
      if (!roomId) return;

      const [{ data: roomRow }, { data: roleRows }, { data: banRows }] = await Promise.all([
        client.from('rooms').select('creator_id').eq('id', roomId).maybeSingle(),
        client.from('room_roles').select('*').eq('room_id', roomId),
        client.from('room_bans').select('*').eq('room_id', roomId),
      ]);

      // Seed default system templates in DB if this room has none yet.
      if (!roleRows || roleRows.length === 0) {
        const templates = createSeededRoleTemplates();
        await client.from('room_roles').upsert(
          templates.map((tpl) => ({
            room_id: roomId,
            name: tpl.name,
            badge_color_token: tpl.badgeColorToken,
            permissions: [...tpl.permissions],
            priority: tpl.priority,
            is_system: true,
          })),
          { onConflict: 'room_id,name' },
        );
      } else if (roomRow?.creator_id && !store.getCreatorId(roomSlug)) {
        store.ensureMemberOnJoin(roomSlug, roomRow.creator_id);
        for (const row of roleRows) {
          store.upsertRole(roomSlug, roomRow.creator_id, 'system', {
            roleId: row.id,
            name: row.name,
            badgeColorToken: row.badge_color_token,
            permissions: row.permissions as Permission[],
            priority: row.priority,
            isSystem: row.is_system,
          });
        }
      }

      const nowMs = Date.now();
      for (const ban of banRows ?? []) {
        const expiresMs = ban.expires_at ? Date.parse(ban.expires_at) : null;
        if (expiresMs !== null && nowMs >= expiresMs) continue;
        store.banMember(
          roomSlug,
          ban.banned_by ?? 'system',
          'system',
          ban.user_id,
          ban.reason || undefined,
          expiresMs !== null ? Math.max(1000, expiresMs - nowMs) : undefined,
        );
      }
    },

    checkActiveBan: async (roomSlug, userId) => {
      if (!UUID_REGEX.test(userId)) return { banned: false };
      const roomId = await ensureRoomUuid(roomSlug);
      if (!roomId) return { banned: false };
      const { data } = await client
        .from('room_bans')
        .select('reason, expires_at')
        .eq('room_id', roomId)
        .eq('user_id', userId)
        .maybeSingle();
      if (!data) return { banned: false };
      if (data.expires_at && Date.now() >= Date.parse(data.expires_at)) {
        return { banned: false };
      }
      return {
        banned: true,
        reason: data.reason ? `Banned from room: ${data.reason}` : 'You are banned from this room.',
      };
    },

    persistCreator: (roomSlug, creatorId) => {
      if (!UUID_REGEX.test(creatorId)) return;
      fireAndForget(
        (async () => {
          const roomId = await ensureRoomUuid(roomSlug);
          if (!roomId) return;
          await client.from('rooms').update({ creator_id: creatorId }).eq('id', roomId);
        })(),
      );
    },

    persistRoleUpsert: (roomSlug, role) => {
      fireAndForget(
        (async () => {
          const roomId = await ensureRoomUuid(roomSlug);
          if (!roomId) return;
          await client.from('room_roles').upsert(
            {
              room_id: roomId,
              name: role.name,
              badge_color_token: role.badgeColorToken,
              permissions: [...role.permissions],
              priority: role.priority,
              is_system: Boolean(role.isSystem),
            },
            { onConflict: 'room_id,name' },
          );
        })(),
      );
    },

    persistRoleDelete: (roomSlug, roleName) => {
      fireAndForget(
        (async () => {
          const roomId = await ensureRoomUuid(roomSlug);
          if (!roomId) return;
          await client.from('room_roles').delete().eq('room_id', roomId).eq('name', roleName);
        })(),
      );
    },

    persistBan: (roomSlug, userId, bannedBy, reason, expiresAt) => {
      if (!UUID_REGEX.test(userId)) return;
      fireAndForget(
        (async () => {
          const roomId = await ensureRoomUuid(roomSlug);
          if (!roomId) return;
          await client.from('room_bans').upsert(
            {
              room_id: roomId,
              user_id: userId,
              banned_by: bannedBy && UUID_REGEX.test(bannedBy) ? bannedBy : null,
              reason: (reason ?? '').slice(0, 200),
              expires_at: expiresAt !== null ? new Date(expiresAt).toISOString() : null,
            },
            { onConflict: 'room_id,user_id' },
          );
        })(),
      );
    },

    persistUnban: (roomSlug, userId) => {
      if (!UUID_REGEX.test(userId)) return;
      fireAndForget(
        (async () => {
          const roomId = await ensureRoomUuid(roomSlug);
          if (!roomId) return;
          await client.from('room_bans').delete().eq('room_id', roomId).eq('user_id', userId);
        })(),
      );
    },

    persistAudit: (roomSlug, actorId, action, targetUserId, details) => {
      fireAndForget(
        (async () => {
          const roomId = await ensureRoomUuid(roomSlug);
          await client.from('moderation_audit_log').insert({
            room_id: roomId,
            actor_id: actorId && UUID_REGEX.test(actorId) ? actorId : null,
            action: action.slice(0, 80),
            target_user_id: targetUserId && UUID_REGEX.test(targetUserId) ? targetUserId : null,
            details,
          });
        })(),
      );
    },
  };
}
