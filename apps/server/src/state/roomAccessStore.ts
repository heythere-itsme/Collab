/**
 * @fileoverview Server-authoritative Room Access Store managing Creator identity
 * (with HMAC-signed opaque `creatorToken` reconnect verification), custom roles,
 * seeded role templates, permission hierarchy enforcement, append-only 500-entry
 * `auditLog`, timed server mutes, kick rejoin cooldowns, persistent room bans,
 * chat slow-mode, and megaphone state.
 * @module @collab/server/state/roomAccessStore
 * @see R1.1 — Creator-only RBAC, custom roles & audit trail
 * @see R1.4 — Moderation suite (kick, ban, server mute, chat mod, stage events)
 */

import {
  ALL_PERMISSIONS,
  type AuditLogEntry,
  type MemberAccessState,
  type Permission,
  type RoleDefinition,
  type RoomAccessSnapshot,
} from '@collab/shared';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

/** Maximum retained append-only audit log entries per room. */
export const MAX_AUDIT_LOG_ENTRIES = 500;

/** Default cooldown after a kick before the user may rejoin (unit: milliseconds). */
export const DEFAULT_KICK_COOLDOWN_MS = 60_000;

/** Maximum Creator-assigned custom tags per member. */
export const MAX_CUSTOM_USER_TAGS = 4;

/** Reserved authority labels members cannot self-assign as status tags (prevents spoofing). */
export const RESERVED_USER_TAGS = new Set([
  'creator',
  'admin',
  'owner',
  'mod',
  'moderator',
  'staff',
  'system',
]);

/** Sanitizes a user tag to printable alphanumeric/space/hyphen characters (max 20 chars). */
export function sanitizeUserTag(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
}

/** Seeded customizable role templates created automatically for every new room. */
export function createSeededRoleTemplates(): RoleDefinition[] {
  return [
    {
      roleId: 'role-event-host',
      name: 'Event Host',
      badgeColorToken: 'avatarLocal',
      permissions: ['host_stage_events', 'manage_announcements', 'broadcast_megaphone', 'manage_invites'],
      priority: 60,
      isSystem: true,
    },
    {
      roleId: 'role-moderator',
      name: 'Moderator',
      badgeColorToken: 'uiAmber',
      permissions: [
        'kick_member',
        'ban_member',
        'server_mute_member',
        'moderate_chat',
        'view_reports_and_modlog',
        'remove_any_poster',
      ],
      priority: 80,
      isSystem: true,
    },
    {
      roleId: 'role-info-lead',
      name: 'Info Lead',
      badgeColorToken: 'zoneHighlight',
      permissions: ['manage_posters', 'manage_announcements', 'remove_any_poster'],
      priority: 40,
      isSystem: true,
    },
    {
      roleId: 'role-private-host',
      name: 'Private Host',
      badgeColorToken: 'avatarRemote',
      permissions: ['create_private_room', 'manage_invites'],
      priority: 30,
      isSystem: true,
    },
    {
      roleId: 'role-member',
      name: 'Member',
      badgeColorToken: 'wallFill',
      permissions: [],
      priority: 0,
      isSystem: true,
    },
  ];
}

export interface BanRecord {
  readonly userId: string;
  readonly tokenFingerprint?: string | undefined;
  readonly bannedBy: string;
  readonly reason?: string | undefined;
  readonly bannedAt: number;
  readonly expiresAt: number | null;
}

export interface ServerMuteRecord {
  readonly mutedBy: string;
  readonly mutedAt: number;
  readonly expiresAt: number | null;
  readonly reason?: string | undefined;
}

interface InternalMemberRecord {
  readonly roleIds: Set<string>;
  readonly allowOverrides: Set<Permission>;
  readonly denyOverrides: Set<Permission>;
  customTags: string[];
  statusTag: string | null;
}

interface InternalRoomAccess {
  readonly roomId: string;
  creatorId: string | null;
  creatorTokenHash: string | null;
  readonly roles: Map<string, RoleDefinition>;
  readonly members: Map<string, InternalMemberRecord>;
  readonly bans: Map<string, BanRecord>;
  readonly kickCooldowns: Map<string, { until: number; reason?: string | undefined }>;
  readonly serverMutes: Map<string, ServerMuteRecord>;
  readonly auditLog: AuditLogEntry[];
  chatSlowModeSeconds: number;
  megaphoneActiveUserId: string | null;
}

function hashToken(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface RoomAccessPersistence {
  readonly persistCreator?: (roomId: string, creatorId: string) => void;
  readonly persistRoleUpsert?: (roomId: string, role: RoleDefinition) => void;
  readonly persistRoleDelete?: (roomId: string, roleName: string) => void;
  readonly persistBan?: (
    roomId: string,
    userId: string,
    bannedBy: string | null,
    reason: string | undefined,
    expiresAt: number | null,
  ) => void;
  readonly persistUnban?: (roomId: string, userId: string) => void;
  readonly persistAudit?: (
    roomId: string,
    actorId: string | null,
    action: string,
    targetUserId: string | null,
    details: Record<string, string>,
  ) => void;
}

/**
 * In-memory authoritative RBAC, Creator-token, ban, mute, and audit store.
 */
export class RoomAccessStore {
  private readonly secret: string;
  private readonly now: () => number;
  private readonly persistence: RoomAccessPersistence | undefined;
  private readonly rooms = new Map<string, InternalRoomAccess>();

  constructor(
    secret: string,
    options: { readonly now?: () => number; readonly persistence?: RoomAccessPersistence } = {},
  ) {
    this.secret = secret;
    this.now = options.now ?? (() => Date.now());
    this.persistence = options.persistence;
  }

  private getOrCreate(roomId: string): InternalRoomAccess {
    let room = this.rooms.get(roomId);
    if (!room) {
      const roles = new Map<string, RoleDefinition>();
      for (const tpl of createSeededRoleTemplates()) {
        roles.set(tpl.roleId, tpl);
      }
      room = {
        roomId,
        creatorId: null,
        creatorTokenHash: null,
        roles,
        members: new Map(),
        bans: new Map(),
        kickCooldowns: new Map(),
        serverMutes: new Map(),
        auditLog: [],
        chatSlowModeSeconds: 0,
        megaphoneActiveUserId: null,
      };
      this.rooms.set(roomId, room);
    }
    return room;
  }

  private getOrCreateMember(room: InternalRoomAccess, userId: string): InternalMemberRecord {
    let record = room.members.get(userId);
    if (!record) {
      record = {
        roleIds: new Set(['role-member']),
        allowOverrides: new Set(),
        denyOverrides: new Set(),
        customTags: [],
        statusTag: null,
      };
      room.members.set(userId, record);
    }
    return record;
  }

  /**
   * Mints a deterministic-format opaque HMAC creator token tied to `(roomId, userId)`.
   *
   * WHY (R1.1): Page reloads or brief Wi-Fi drops must preserve Creator status
   * cryptographically without trusting any client-asserted `isCreator: true` flag.
   */
  issueCreatorToken(roomId: string, userId: string): string {
    const nonce = randomUUID();
    const payload = Buffer.from(JSON.stringify({ r: roomId, u: userId, n: nonce }), 'utf8').toString('base64url');
    return `${payload}.${hashToken(this.secret, payload)}`;
  }

  verifyCreatorToken(roomId: string, userId: string, token: string | undefined): boolean {
    if (!token) return false;
    const room = this.getOrCreate(roomId);
    if (!room.creatorTokenHash) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sig] = parts;
    if (!payloadB64 || !sig) return false;
    if (!safeEqual(sig, hashToken(this.secret, payloadB64))) return false;
    if (!safeEqual(hashToken(this.secret, token), room.creatorTokenHash)) return false;
    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        r?: string;
        u?: string;
      };
      return parsed.r === roomId && parsed.u === userId;
    } catch {
      return false;
    }
  }

  /**
   * Registers the first joiner as Room Creator or restores Creator identity
   * when presenting a valid signed `creatorToken`.
   */
  ensureMemberOnJoin(
    roomId: string,
    userId: string,
    presentedCreatorToken?: string,
  ): { readonly isCreator: boolean; readonly issuedCreatorToken?: string } {
    const room = this.getOrCreate(roomId);
    this.getOrCreateMember(room, userId);

    if (!room.creatorId) {
      room.creatorId = userId;
      const token = this.issueCreatorToken(roomId, userId);
      room.creatorTokenHash = hashToken(this.secret, token);
      this.persistence?.persistCreator?.(roomId, userId);
      this.appendAudit(roomId, userId, userId, 'room:creator_assigned', userId, 'Initial room creator designated');
      return { isCreator: true, issuedCreatorToken: token };
    }

    if (room.creatorId === userId && (!presentedCreatorToken || this.verifyCreatorToken(roomId, userId, presentedCreatorToken))) {
      // If rejoining with matching userId and valid token (or same session), keep creator.
      if (presentedCreatorToken && this.verifyCreatorToken(roomId, userId, presentedCreatorToken)) {
        return { isCreator: true };
      }
      return { isCreator: false };
    }

    if (this.verifyCreatorToken(roomId, userId, presentedCreatorToken)) {
      room.creatorId = userId;
      return { isCreator: true };
    }

    return { isCreator: false };
  }

  getCreatorId(roomId: string): string | null {
    return this.getOrCreate(roomId).creatorId;
  }

  isCreator(roomId: string, userId: string): boolean {
    return this.getOrCreate(roomId).creatorId === userId;
  }

  getMemberAccess(roomId: string, userId: string): MemberAccessState {
    const room = this.getOrCreate(roomId);
    const isCreator = room.creatorId === userId;
    const record = this.getOrCreateMember(room, userId);

    if (isCreator) {
      return {
        userId,
        roleIds: Array.from(record.roleIds),
        allowOverrides: Array.from(record.allowOverrides),
        denyOverrides: Array.from(record.denyOverrides),
        effectivePermissions: [...ALL_PERMISSIONS],
        highestPriority: 1000,
        isCreator: true,
        customTags: [...record.customTags],
        statusTag: record.statusTag,
      };
    }

    const perms = new Set<Permission>();
    let highestPriority = 0;
    for (const roleId of record.roleIds) {
      const role = room.roles.get(roleId);
      if (!role) continue;
      if (role.priority > highestPriority) highestPriority = role.priority;
      for (const perm of role.permissions) perms.add(perm);
    }
    for (const allow of record.allowOverrides) perms.add(allow);
    for (const deny of record.denyOverrides) perms.delete(deny);

    return {
      userId,
      roleIds: Array.from(record.roleIds),
      allowOverrides: Array.from(record.allowOverrides),
      denyOverrides: Array.from(record.denyOverrides),
      effectivePermissions: Array.from(perms),
      highestPriority,
      isCreator: false,
      customTags: [...record.customTags],
      statusTag: record.statusTag,
    };
  }

  hasPermission(roomId: string, userId: string, permission: Permission): boolean {
    const access = this.getMemberAccess(roomId, userId);
    return access.isCreator || access.effectivePermissions.includes(permission);
  }

  /**
   * Enforces permission hierarchy for moderation actions (`kick_member`,
   * `ban_member`, `server_mute_member`): non-creators can NEVER target the
   * Creator or members holding equal/higher role priority.
   */
  canTargetMember(roomId: string, actorId: string, targetId: string): { ok: true } | { ok: false; error: string } {
    if (actorId === targetId) {
      return { ok: false, error: 'You cannot target yourself.' };
    }
    const actor = this.getMemberAccess(roomId, actorId);
    const target = this.getMemberAccess(roomId, targetId);
    if (target.isCreator) {
      return { ok: false, error: 'The room Creator cannot be targeted by moderation actions.' };
    }
    if (!actor.isCreator && target.highestPriority >= actor.highestPriority) {
      return { ok: false, error: 'Insufficient role priority to target this member.' };
    }
    return { ok: true };
  }

  /* ---- Creator-only role management ---- */

  upsertRole(
    roomId: string,
    actorId: string,
    actorName: string,
    role: RoleDefinition,
  ): { ok: true; role: RoleDefinition } | { ok: false; error: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the room Creator can create or edit roles.' };
    }
    const room = this.getOrCreate(roomId);
    const existing = room.roles.get(role.roleId);
    const saved: RoleDefinition = {
      ...role,
      priority: Math.min(999, Math.max(0, role.priority)),
      ...(existing?.isSystem ? { isSystem: true } : {}),
    };
    room.roles.set(saved.roleId, saved);
    this.persistence?.persistRoleUpsert?.(roomId, saved);
    this.appendAudit(roomId, actorId, actorName, existing ? 'role:updated' : 'role:created', saved.roleId, `${saved.name} (${saved.permissions.join(', ') || 'none'})`);
    return { ok: true, role: saved };
  }

  deleteRole(
    roomId: string,
    actorId: string,
    actorName: string,
    roleId: string,
  ): { ok: boolean; error?: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the room Creator can delete roles.' };
    }
    const room = this.getOrCreate(roomId);
    const role = room.roles.get(roleId);
    if (!role) return { ok: false, error: 'Role not found.' };
    if (role.roleId === 'role-member') return { ok: false, error: 'Default Member role cannot be deleted.' };
    room.roles.delete(roleId);
    this.persistence?.persistRoleDelete?.(roomId, role.name);
    for (const member of room.members.values()) {
      member.roleIds.delete(roleId);
    }
    this.appendAudit(roomId, actorId, actorName, 'role:deleted', roleId, role.name);
    return { ok: true };
  }

  setMemberRoles(
    roomId: string,
    actorId: string,
    actorName: string,
    targetUserId: string,
    roleIds: readonly string[],
  ): { ok: boolean; error?: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the room Creator can assign or revoke roles.' };
    }
    const room = this.getOrCreate(roomId);
    const record = this.getOrCreateMember(room, targetUserId);
    record.roleIds.clear();
    record.roleIds.add('role-member');
    for (const id of roleIds) {
      if (room.roles.has(id)) record.roleIds.add(id);
    }
    this.appendAudit(roomId, actorId, actorName, 'role:assigned', targetUserId, `roles=${Array.from(record.roleIds).join(',')}`);
    return { ok: true };
  }

  setMemberOverride(
    roomId: string,
    actorId: string,
    actorName: string,
    targetUserId: string,
    permission: Permission,
    mode: 'allow' | 'deny' | 'inherit',
  ): { ok: boolean; error?: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the room Creator can edit permission overrides.' };
    }
    const room = this.getOrCreate(roomId);
    const record = this.getOrCreateMember(room, targetUserId);
    record.allowOverrides.delete(permission);
    record.denyOverrides.delete(permission);
    if (mode === 'allow') record.allowOverrides.add(permission);
    if (mode === 'deny') record.denyOverrides.add(permission);
    this.appendAudit(roomId, actorId, actorName, 'permission:override', targetUserId, `${permission}=${mode}`);
    return { ok: true };
  }

  /**
   * Assigns Creator-curated custom user tags (e.g. `Lead`, `VIP`, `Mentor`, `Admin`).
   */
  setMemberCustomTags(
    roomId: string,
    actorId: string,
    actorName: string,
    targetUserId: string,
    rawTags: readonly string[],
  ): { ok: boolean; error?: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the room Creator can assign custom user tags.' };
    }
    const room = this.getOrCreate(roomId);
    const record = this.getOrCreateMember(room, targetUserId);
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawTags) {
      const tag = sanitizeUserTag(raw);
      const lower = tag.toLowerCase();
      if (!tag || seen.has(lower)) continue;
      seen.add(lower);
      cleaned.push(tag);
      if (cleaned.length >= MAX_CUSTOM_USER_TAGS) break;
    }
    record.customTags = cleaned;
    this.appendAudit(roomId, actorId, actorName, 'tags:assigned', targetUserId, cleaned.join(', ') || 'cleared');
    return { ok: true };
  }

  /**
   * Allows a member to set or clear their own non-authority status tag
   * (e.g. `Design`, `Eng`, `AFK`, `Focus`). Blocks reserved authority words.
   */
  setOwnStatusTag(
    roomId: string,
    userId: string,
    rawTag: string | null,
  ): { ok: boolean; error?: string } {
    const room = this.getOrCreate(roomId);
    const record = this.getOrCreateMember(room, userId);
    if (rawTag === null || rawTag.trim().length === 0) {
      record.statusTag = null;
      return { ok: true };
    }
    const cleaned = sanitizeUserTag(rawTag);
    if (!cleaned) {
      record.statusTag = null;
      return { ok: true };
    }
    if (RESERVED_USER_TAGS.has(cleaned.toLowerCase())) {
      return { ok: false, error: `"${cleaned}" is a reserved authority tag and cannot be self-assigned.` };
    }
    record.statusTag = cleaned;
    return { ok: true };
  }

  transferCreator(
    roomId: string,
    actorId: string,
    actorName: string,
    newCreatorId: string,
  ): { ok: true; newCreatorToken: string } | { ok: false; error: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the current Creator can transfer ownership.' };
    }
    if (actorId === newCreatorId) {
      return { ok: false, error: 'You are already the room Creator.' };
    }
    const room = this.getOrCreate(roomId);
    room.creatorId = newCreatorId;
    const newToken = this.issueCreatorToken(roomId, newCreatorId);
    room.creatorTokenHash = hashToken(this.secret, newToken);
    this.getOrCreateMember(room, newCreatorId);
    this.persistence?.persistCreator?.(roomId, newCreatorId);
    this.appendAudit(roomId, actorId, actorName, 'room:ownership_transferred', newCreatorId);
    return { ok: true, newCreatorToken: newToken };
  }

  /* ---- Bans, kick cooldowns, server mutes, slow mode, megaphone ---- */

  recordKickCooldown(roomId: string, userId: string, cooldownMs = DEFAULT_KICK_COOLDOWN_MS, reason?: string): void {
    const room = this.getOrCreate(roomId);
    room.kickCooldowns.set(userId, { until: this.now() + cooldownMs, reason });
  }

  checkJoinRestriction(
    roomId: string,
    userId: string,
    tokenFingerprint?: string,
  ): { allowed: true } | { allowed: false; reason: string; statusCode: 403 | 429 } {
    const room = this.getOrCreate(roomId);
    const ts = this.now();

    for (const [bannedId, ban] of room.bans) {
      if (ban.expiresAt !== null && ts >= ban.expiresAt) {
        room.bans.delete(bannedId);
        continue;
      }
      if (
        ban.userId === userId ||
        (tokenFingerprint && ban.tokenFingerprint && ban.tokenFingerprint === tokenFingerprint)
      ) {
        return {
          allowed: false,
          statusCode: 403,
          reason: ban.reason ? `Banned from room: ${ban.reason}` : 'You are banned from this room.',
        };
      }
    }

    const cooldown = room.kickCooldowns.get(userId);
    if (cooldown) {
      if (ts < cooldown.until) {
        const secs = Math.ceil((cooldown.until - ts) / 1000);
        return {
          allowed: false,
          statusCode: 429,
          reason: `Removed from room. Please wait ${secs}s before rejoining.${cooldown.reason ? ` (${cooldown.reason})` : ''}`,
        };
      }
      room.kickCooldowns.delete(userId);
    }

    return { allowed: true };
  }

  banMember(roomId: string, actorId: string, actorName: string, targetUserId: string, reason?: string, durationMs?: number, tokenFingerprint?: string): BanRecord {
    const room = this.getOrCreate(roomId);
    const ts = this.now();
    const record: BanRecord = {
      userId: targetUserId,
      tokenFingerprint,
      bannedBy: actorId,
      reason,
      bannedAt: ts,
      expiresAt: durationMs ? ts + durationMs : null,
    };
    room.bans.set(targetUserId, record);
    this.persistence?.persistBan?.(roomId, targetUserId, actorId, reason, record.expiresAt);
    this.appendAudit(roomId, actorId, actorName, 'member:banned', targetUserId, reason ?? 'Banned from room');
    return record;
  }

  unbanMember(roomId: string, actorId: string, actorName: string, targetUserId: string): { ok: boolean; error?: string } {
    if (!this.isCreator(roomId, actorId)) {
      return { ok: false, error: 'Only the room Creator can unban members.' };
    }
    const room = this.getOrCreate(roomId);
    if (!room.bans.delete(targetUserId)) {
      return { ok: false, error: 'User is not currently banned.' };
    }
    this.persistence?.persistUnban?.(roomId, targetUserId);
    this.appendAudit(roomId, actorId, actorName, 'member:unbanned', targetUserId);
    return { ok: true };
  }

  setServerMute(
    roomId: string,
    actorId: string,
    actorName: string,
    targetUserId: string,
    muted: boolean,
    durationMs?: number,
    reason?: string,
  ): void {
    const room = this.getOrCreate(roomId);
    if (!muted) {
      room.serverMutes.delete(targetUserId);
      this.appendAudit(roomId, actorId, actorName, 'member:server_unmuted', targetUserId);
      return;
    }
    const ts = this.now();
    room.serverMutes.set(targetUserId, {
      mutedBy: actorId,
      mutedAt: ts,
      expiresAt: durationMs ? ts + durationMs : null,
      reason,
    });
    this.appendAudit(roomId, actorId, actorName, 'member:server_muted', targetUserId, reason ?? 'Muted by moderator');
  }

  isServerMuted(roomId: string, userId: string): boolean {
    const room = this.getOrCreate(roomId);
    const mute = room.serverMutes.get(userId);
    if (!mute) return false;
    if (mute.expiresAt !== null && this.now() >= mute.expiresAt) {
      room.serverMutes.delete(userId);
      return false;
    }
    return true;
  }

  setChatSlowMode(roomId: string, actorId: string, actorName: string, seconds: number): void {
    const room = this.getOrCreate(roomId);
    room.chatSlowModeSeconds = Math.max(0, Math.min(120, Math.round(seconds)));
    this.appendAudit(roomId, actorId, actorName, 'chat:slow_mode', undefined, `${room.chatSlowModeSeconds}s`);
  }

  getChatSlowMode(roomId: string): number {
    return this.getOrCreate(roomId).chatSlowModeSeconds;
  }

  setMegaphoneActive(roomId: string, userId: string | null): void {
    this.getOrCreate(roomId).megaphoneActiveUserId = userId;
  }

  getMegaphoneActive(roomId: string): string | null {
    return this.getOrCreate(roomId).megaphoneActiveUserId;
  }

  /* ---- Audit log ---- */

  appendAudit(
    roomId: string,
    actorId: string,
    actorName: string,
    action: string,
    targetId?: string,
    details?: string,
  ): AuditLogEntry {
    const room = this.getOrCreate(roomId);
    const entry: AuditLogEntry = {
      id: randomUUID(),
      roomId,
      actorId,
      actorName,
      action,
      ...(targetId ? { targetId } : {}),
      ...(details ? { details: details.slice(0, 400) } : {}),
      timestamp: this.now(),
    };
    room.auditLog.push(entry);
    if (room.auditLog.length > MAX_AUDIT_LOG_ENTRIES) {
      room.auditLog.splice(0, room.auditLog.length - MAX_AUDIT_LOG_ENTRIES);
    }
    this.persistence?.persistAudit?.(roomId, actorId, action, targetId ?? null, {
      actorName,
      ...(details ? { details: details.slice(0, 400) } : {}),
    });
    return entry;
  }

  getAuditLog(roomId: string): AuditLogEntry[] {
    return [...this.getOrCreate(roomId).auditLog].reverse();
  }

  /**
   * Serializes the room access snapshot. Full ban list is exposed only to the
   * Creator or users holding `ban_member`.
   */
  serializeSnapshot(roomId: string, viewerUserId: string): RoomAccessSnapshot {
    const room = this.getOrCreate(roomId);
    const ts = this.now();
    const members: Record<string, MemberAccessState> = {};
    for (const userId of room.members.keys()) {
      members[userId] = this.getMemberAccess(roomId, userId);
    }
    const serverMuted: RoomAccessSnapshot['serverMuted'] = {};
    for (const [uid, mute] of room.serverMutes) {
      if (mute.expiresAt !== null && ts >= mute.expiresAt) {
        room.serverMutes.delete(uid);
        continue;
      }
      serverMuted[uid] = {
        mutedBy: mute.mutedBy,
        mutedAt: mute.mutedAt,
        expiresAt: mute.expiresAt,
        ...(mute.reason ? { reason: mute.reason } : {}),
      };
    }

    const canSeeBans =
      this.isCreator(roomId, viewerUserId) ||
      this.hasPermission(roomId, viewerUserId, 'ban_member');

    return {
      roomId,
      creatorId: room.creatorId,
      roles: Array.from(room.roles.values()),
      members,
      serverMuted,
      ...(canSeeBans
        ? {
            bans: Array.from(room.bans.values()).map((b) => ({
              userId: b.userId,
              bannedBy: b.bannedBy,
              ...(b.reason ? { reason: b.reason } : {}),
              bannedAt: b.bannedAt,
              expiresAt: b.expiresAt,
            })),
          }
        : {}),
      chatSlowModeSeconds: room.chatSlowModeSeconds,
      megaphoneActiveUserId: room.megaphoneActiveUserId,
    };
  }
}
