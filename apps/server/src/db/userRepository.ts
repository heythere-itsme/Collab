/**
 * @fileoverview Supabase repository adapter for user profiles, preferences,
 * suspension state, persistent mutual blocks (`public.user_blocks`), avatar
 * storage uploads, account deletion, and coalesced presence checkpoints.
 *
 * WHY (DB1.2 / DB1.4): Live 20Hz avatar coordinates must NEVER write per-tick to
 * PostgreSQL. Checkpoints (`last_zone_id`, `last_x`, `last_y`) coalesce in memory
 * and flush strictly on disconnect or on a coarse 60-second interval.
 * @module @collab/server/db/userRepository
 * @see DB1.2 — PostgreSQL schema migration for profiles, prefs & blocks
 * @see DB1.4 — Backend repository adapter & `DELETE /api/account`
 */

import {
  type Json,
  type TablesUpdate,
  type UpdateUserPreferences,
  type UpdateUserProfile,
  type UserBlockEntry,
  type UserPreferences,
  type UserProfile,
} from '@collab/shared';
import type { SupabaseAdminClient } from './supabaseAdmin.js';

/** Coarse flush cadence for `last_x` / `last_y` / `last_zone_id` (60 seconds). */
export const CHECKPOINT_FLUSH_INTERVAL_MS = 60_000;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PresenceCheckpoint {
  readonly zoneId: string | null;
  readonly x: number;
  readonly y: number;
  readonly seenAtIso: string;
}

export type UpdateProfileResult =
  | { readonly ok: true; readonly profile: UserProfile }
  | { readonly ok: false; readonly code: 'CONFLICT' | 'NOT_FOUND' | 'ERROR'; readonly error: string };

export interface UserRepository {
  readonly isSuspended: (userId: string) => Promise<boolean>;
  readonly getProfile: (userId: string) => Promise<UserProfile | null>;
  readonly updateProfile: (userId: string, patch: UpdateUserProfile) => Promise<UpdateProfileResult>;
  readonly isUsernameAvailable: (username: string, excludeUserId?: string) => Promise<boolean>;
  readonly getPreferences: (userId: string) => Promise<UserPreferences | null>;
  readonly updatePreferences: (
    userId: string,
    patch: UpdateUserPreferences,
  ) => Promise<UserPreferences | null>;
  readonly listBlocksByBlocker: (blockerId: string) => Promise<UserBlockEntry[]>;
  readonly getSymmetricBlockPairsForUsers: (
    userIds: readonly string[],
  ) => Promise<Array<{ blockerId: string; blockedId: string }>>;
  readonly addBlock: (blockerId: string, blockedId: string, reason?: string) => Promise<void>;
  readonly removeBlock: (blockerId: string, blockedId: string) => Promise<void>;
  readonly recordCheckpoint: (
    userId: string,
    checkpoint: { zoneId: string | null; x: number; y: number },
  ) => void;
  readonly flushUserCheckpoint: (userId: string) => Promise<void>;
  readonly flushAllCheckpoints: () => Promise<void>;
  readonly getCheckpointWriteCount: () => number;
  readonly uploadAvatarPhoto: (
    userId: string,
    buffer: Buffer,
    mime: 'image/png' | 'image/jpeg' | 'image/webp',
    ext: 'png' | 'jpg' | 'webp',
  ) => Promise<{ path: string; publicUrl: string }>;
  readonly deleteAvatarFolder: (userId: string) => Promise<void>;
  readonly deleteAuthUser: (userId: string) => Promise<void>;
  readonly dispose: () => void;
}

function mapProfileRow(row: Record<string, unknown>): UserProfile {
  return {
    id: String(row.id),
    username: String(row.username),
    display_name: String(row.display_name),
    status: row.status as UserProfile['status'],
    status_note: String(row.status_note ?? ''),
    avatar_appearance: row.avatar_appearance as UserProfile['avatar_appearance'],
    avatar_photo_url: (row.avatar_photo_url as string | null) ?? null,
    timezone: String(row.timezone ?? 'UTC'),
    home_room_slug: (row.home_room_slug as string | null) ?? null,
    home_desk_id: (row.home_desk_id as string | null) ?? null,
    last_zone_id: (row.last_zone_id as string | null) ?? null,
    last_x: typeof row.last_x === 'number' ? row.last_x : null,
    last_y: typeof row.last_y === 'number' ? row.last_y : null,
    is_guest: Boolean(row.is_guest),
    last_seen_at: String(row.last_seen_at),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapPreferencesRow(row: Record<string, unknown>): UserPreferences {
  return {
    user_id: String(row.user_id),
    audio_input_device_id: (row.audio_input_device_id as string | null) ?? null,
    audio_output_device_id: (row.audio_output_device_id as string | null) ?? null,
    noise_suppression: Boolean(row.noise_suppression),
    push_to_talk_enabled: Boolean(row.push_to_talk_enabled),
    push_to_talk_key: String(row.push_to_talk_key ?? 'KeyV'),
    master_volume: Number(row.master_volume ?? 1),
    eco_mode_enabled: Boolean(row.eco_mode_enabled),
    chime_enabled: Boolean(row.chime_enabled),
    reduced_motion: Boolean(row.reduced_motion),
    show_timezone_on_hover: Boolean(row.show_timezone_on_hover),
    updated_at: String(row.updated_at),
  };
}

/**
 * Instantiates the Supabase-backed `UserRepository`.
 */
export function createSupabaseUserRepository(
  client: SupabaseAdminClient,
  options: {
    readonly checkpointIntervalMs?: number;
    readonly now?: () => number;
  } = {},
): UserRepository {
  const intervalMs = options.checkpointIntervalMs ?? CHECKPOINT_FLUSH_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const pendingCheckpoints = new Map<string, PresenceCheckpoint>();
  let checkpointWrites = 0;

  const persistCheckpoint = async (userId: string, cp: PresenceCheckpoint): Promise<void> => {
    if (!UUID_REGEX.test(userId)) return;
    checkpointWrites += 1;
    await client
      .from('profiles')
      .update({
        last_zone_id: cp.zoneId,
        last_x: Math.max(0, Math.min(10000, Math.round(cp.x))),
        last_y: Math.max(0, Math.min(10000, Math.round(cp.y))),
        last_seen_at: cp.seenAtIso,
      })
      .eq('id', userId);
  };

  const flushUserCheckpoint = async (userId: string): Promise<void> => {
    const cp = pendingCheckpoints.get(userId);
    if (!cp) return;
    pendingCheckpoints.delete(userId);
    await persistCheckpoint(userId, cp);
  };

  const flushAllCheckpoints = async (): Promise<void> => {
    const entries = Array.from(pendingCheckpoints.entries());
    pendingCheckpoints.clear();
    await Promise.allSettled(entries.map(([userId, cp]) => persistCheckpoint(userId, cp)));
  };

  const timer = setInterval(() => {
    void flushAllCheckpoints();
  }, intervalMs);
  timer.unref?.();

  return {
    isSuspended: async (userId) => {
      if (!UUID_REGEX.test(userId)) return false;
      const { data, error } = await client
        .from('user_private')
        .select('is_suspended')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) return false;
      return Boolean(data?.is_suspended);
    },

    getProfile: async (userId) => {
      if (!UUID_REGEX.test(userId)) return null;
      const { data, error } = await client
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();
      if (error || !data) return null;
      return mapProfileRow(data as unknown as Record<string, unknown>);
    },

    updateProfile: async (userId, patch) => {
      if (!UUID_REGEX.test(userId)) {
        return { ok: false, code: 'NOT_FOUND', error: 'Profile not found.' };
      }
      const updatePayload: TablesUpdate<'profiles'> = {};
      if (patch.username !== undefined) updatePayload.username = patch.username;
      if (patch.display_name !== undefined) updatePayload.display_name = patch.display_name;
      if (patch.status !== undefined) updatePayload.status = patch.status;
      if (patch.status_note !== undefined) updatePayload.status_note = patch.status_note;
      if (patch.avatar_appearance !== undefined) {
        updatePayload.avatar_appearance = patch.avatar_appearance as unknown as NonNullable<Json>;
      }
      if (patch.avatar_photo_url !== undefined) {
        updatePayload.avatar_photo_url = patch.avatar_photo_url;
      }
      if (patch.timezone !== undefined) updatePayload.timezone = patch.timezone;
      if (patch.home_room_slug !== undefined) updatePayload.home_room_slug = patch.home_room_slug;
      if (patch.home_desk_id !== undefined) updatePayload.home_desk_id = patch.home_desk_id;

      if (Object.keys(updatePayload).length === 0) {
        const current = await client.from('profiles').select('*').eq('id', userId).maybeSingle();
        if (!current.data) return { ok: false, code: 'NOT_FOUND', error: 'Profile not found.' };
        return { ok: true, profile: mapProfileRow(current.data as unknown as Record<string, unknown>) };
      }

      const { data, error } = await client
        .from('profiles')
        .update(updatePayload)
        .eq('id', userId)
        .select('*')
        .maybeSingle();

      if (error) {
        if (error.code === '23505') {
          return { ok: false, code: 'CONFLICT', error: 'That username is already taken.' };
        }
        return { ok: false, code: 'ERROR', error: 'Could not update profile.' };
      }
      if (!data) {
        return { ok: false, code: 'NOT_FOUND', error: 'Profile not found.' };
      }
      return { ok: true, profile: mapProfileRow(data as unknown as Record<string, unknown>) };
    },

    isUsernameAvailable: async (username, excludeUserId) => {
      const normalized = username.trim().toLowerCase();
      let query = client.from('profiles').select('id').eq('username', normalized);
      if (excludeUserId && UUID_REGEX.test(excludeUserId)) {
        query = query.neq('id', excludeUserId);
      }
      const { data, error } = await query.limit(1);
      if (error) return false;
      return (data?.length ?? 0) === 0;
    },

    getPreferences: async (userId) => {
      if (!UUID_REGEX.test(userId)) return null;
      const { data, error } = await client
        .from('user_preferences')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();
      if (error || !data) return null;
      return mapPreferencesRow(data as unknown as Record<string, unknown>);
    },

    updatePreferences: async (userId, patch) => {
      if (!UUID_REGEX.test(userId)) return null;
      const updatePayload: TablesUpdate<'user_preferences'> = {};
      if (patch.audio_input_device_id !== undefined) {
        updatePayload.audio_input_device_id = patch.audio_input_device_id;
      }
      if (patch.audio_output_device_id !== undefined) {
        updatePayload.audio_output_device_id = patch.audio_output_device_id;
      }
      if (patch.noise_suppression !== undefined) {
        updatePayload.noise_suppression = patch.noise_suppression;
      }
      if (patch.push_to_talk_enabled !== undefined) {
        updatePayload.push_to_talk_enabled = patch.push_to_talk_enabled;
      }
      if (patch.push_to_talk_key !== undefined) {
        updatePayload.push_to_talk_key = patch.push_to_talk_key;
      }
      if (patch.master_volume !== undefined) {
        updatePayload.master_volume = patch.master_volume;
      }
      if (patch.eco_mode_enabled !== undefined) {
        updatePayload.eco_mode_enabled = patch.eco_mode_enabled;
      }
      if (patch.chime_enabled !== undefined) {
        updatePayload.chime_enabled = patch.chime_enabled;
      }
      if (patch.reduced_motion !== undefined) {
        updatePayload.reduced_motion = patch.reduced_motion;
      }
      if (patch.show_timezone_on_hover !== undefined) {
        updatePayload.show_timezone_on_hover = patch.show_timezone_on_hover;
      }
      const { data, error } = await client
        .from('user_preferences')
        .update(updatePayload)
        .eq('user_id', userId)
        .select('*')
        .maybeSingle();
      if (error || !data) return null;
      return mapPreferencesRow(data as unknown as Record<string, unknown>);
    },

    listBlocksByBlocker: async (blockerId) => {
      if (!UUID_REGEX.test(blockerId)) return [];
      const { data, error } = await client
        .from('user_blocks')
        .select('blocked_id, reason, created_at')
        .eq('blocker_id', blockerId)
        .order('created_at', { ascending: false });
      if (error || !data) return [];

      const blockedIds = data.map((row) => row.blocked_id);
      const profileMap = new Map<string, { display_name: string; username: string }>();
      if (blockedIds.length > 0) {
        const { data: profiles } = await client
          .from('profiles')
          .select('id, display_name, username')
          .in('id', blockedIds);
        for (const p of profiles ?? []) {
          profileMap.set(p.id, { display_name: p.display_name, username: p.username });
        }
      }

      return data.map((row) => {
        const meta = profileMap.get(row.blocked_id);
        return {
          blocked_id: row.blocked_id,
          reason: row.reason,
          created_at: row.created_at,
          ...(meta ? { display_name: meta.display_name, username: meta.username } : {}),
        };
      });
    },

    getSymmetricBlockPairsForUsers: async (userIds) => {
      const validIds = userIds.filter((id) => UUID_REGEX.test(id));
      if (validIds.length === 0) return [];
      // Fetch outgoing and incoming blocks separately to avoid dynamic `.or()` interpolation.
      const [outgoing, incoming] = await Promise.all([
        client.from('user_blocks').select('blocker_id, blocked_id').in('blocker_id', validIds),
        client.from('user_blocks').select('blocker_id, blocked_id').in('blocked_id', validIds),
      ]);
      const seen = new Set<string>();
      const pairs: Array<{ blockerId: string; blockedId: string }> = [];
      for (const row of [...(outgoing.data ?? []), ...(incoming.data ?? [])]) {
        const k = `${row.blocker_id}->${row.blocked_id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        pairs.push({ blockerId: row.blocker_id, blockedId: row.blocked_id });
      }
      return pairs;
    },

    addBlock: async (blockerId, blockedId, reason = '') => {
      if (!UUID_REGEX.test(blockerId) || !UUID_REGEX.test(blockedId) || blockerId === blockedId) {
        return;
      }
      await client.from('user_blocks').upsert(
        {
          blocker_id: blockerId,
          blocked_id: blockedId,
          reason: reason.slice(0, 200),
        },
        { onConflict: 'blocker_id,blocked_id' },
      );
    },

    removeBlock: async (blockerId, blockedId) => {
      if (!UUID_REGEX.test(blockerId) || !UUID_REGEX.test(blockedId)) return;
      await client
        .from('user_blocks')
        .delete()
        .eq('blocker_id', blockerId)
        .eq('blocked_id', blockedId);
    },

    recordCheckpoint: (userId, checkpoint) => {
      if (!UUID_REGEX.test(userId)) return;
      // WHY (DB1.2): Overwriting the map slot coalesces 20Hz movement packets into
      // at most one database write per interval or graceful disconnect.
      pendingCheckpoints.set(userId, {
        zoneId: checkpoint.zoneId,
        x: checkpoint.x,
        y: checkpoint.y,
        seenAtIso: new Date(now()).toISOString(),
      });
    },

    flushUserCheckpoint,
    flushAllCheckpoints,
    getCheckpointWriteCount: () => checkpointWrites,

    uploadAvatarPhoto: async (userId, buffer, mime, ext) => {
      const path = `${userId}/avatar.${ext}`;
      // Remove any previous avatar extension so stale objects do not accumulate.
      const { data: existing } = await client.storage.from('avatars').list(userId);
      if (existing && existing.length > 0) {
        const stalePaths = existing
          .map((item) => `${userId}/${item.name}`)
          .filter((entry) => entry !== path);
        if (stalePaths.length > 0) {
          await client.storage.from('avatars').remove(stalePaths);
        }
      }
      const { error } = await client.storage.from('avatars').upload(path, buffer, {
        contentType: mime,
        upsert: true,
      });
      if (error) {
        throw new Error(`Avatar upload failed: ${error.message}`);
      }
      const { data: pub } = client.storage.from('avatars').getPublicUrl(path);
      return { path, publicUrl: pub.publicUrl };
    },

    deleteAvatarFolder: async (userId) => {
      if (!UUID_REGEX.test(userId)) return;
      const { data: files } = await client.storage.from('avatars').list(userId);
      if (files && files.length > 0) {
        await client.storage.from('avatars').remove(files.map((file) => `${userId}/${file.name}`));
      }
    },

    deleteAuthUser: async (userId) => {
      if (!UUID_REGEX.test(userId)) return;
      const { error } = await client.auth.admin.deleteUser(userId);
      if (error) {
        throw new Error(`Account deletion failed: ${error.message}`);
      }
    },

    dispose: () => {
      clearInterval(timer);
      pendingCheckpoints.clear();
    },
  };
}
