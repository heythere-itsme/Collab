/**
 * @fileoverview Client-side permission & role badge selectors reading from the
 * server-authoritative `accessSnapshot`. UI gating is strictly convenience —
 * every privileged action is enforced server-side in `@collab/server`.
 * @module @collab/web/store/usePermissions
 * @see R1.1 — Creator-only RBAC, custom roles & audit trail
 */

import type { Permission, RoleDefinition, RoomAccessSnapshot } from '@collab/shared';
import { COLORS, type ColorTokenKey, type HexColor } from '../config/colors.config';
import { useRoomStore } from './useRoomStore';

/** Resolves a `badgeColorToken` strictly against `COLORS` with safe fallback. */
export function resolveBadgeColorHex(token: string | undefined): HexColor {
  if (token && token in COLORS) {
    return COLORS[token as ColorTokenKey].hex;
  }
  return COLORS.avatarRemote.hex;
}

/** Resolves display role badge, Creator-assigned custom tags, and self status tag. */
export function getMemberTags(
  snapshot: RoomAccessSnapshot | null,
  userId: string,
): {
  readonly roleBadge: RoleDefinition | null;
  readonly roleColorHex: HexColor;
  readonly customTags: readonly string[];
  readonly statusTag: string | null;
} {
  const roleBadge = getMemberHighestBadge(snapshot, userId);
  const member = snapshot?.members[userId];
  return {
    roleBadge,
    roleColorHex: resolveBadgeColorHex(roleBadge?.badgeColorToken),
    customTags: member?.customTags ?? [],
    statusTag: member?.statusTag ?? null,
  };
}

export function hasRoomPermission(
  snapshot: RoomAccessSnapshot | null,
  userId: string,
  permission: Permission,
): boolean {
  if (!snapshot) return false;
  if (snapshot.creatorId === userId) return true;
  const member = snapshot.members[userId];
  return Boolean(member?.effectivePermissions.includes(permission));
}

export function getMemberHighestBadge(
  snapshot: RoomAccessSnapshot | null,
  userId: string,
): RoleDefinition | null {
  if (!snapshot) return null;
  if (snapshot.creatorId === userId) {
    return {
      roleId: 'creator',
      name: 'Creator',
      badgeColorToken: 'avatarLocal',
      permissions: [],
      priority: 1000,
      isSystem: true,
    };
  }
  const member = snapshot.members[userId];
  if (!member) return null;
  let best: RoleDefinition | null = null;
  for (const roleId of member.roleIds) {
    if (roleId === 'role-member') continue;
    const role = snapshot.roles.find((r) => r.roleId === roleId);
    if (role && (!best || role.priority > best.priority)) {
      best = role;
    }
  }
  return best;
}

/**
 * Computes full map-level hierarchy rank and all assigned roles for a member
 * (P1.5 avatar profile card).
 */
export function getMemberHierarchyProfile(
  snapshot: RoomAccessSnapshot | null,
  userId: string,
): {
  readonly rankPosition: number;
  readonly totalRanked: number;
  readonly highestPriority: number;
  readonly rankLabel: string;
  readonly isCreator: boolean;
  readonly roles: readonly (RoleDefinition & { readonly colorHex: HexColor })[];
} {
  if (!snapshot) {
    return {
      rankPosition: 1,
      totalRanked: 1,
      highestPriority: 0,
      rankLabel: 'Member',
      isCreator: false,
      roles: [],
    };
  }

  const isCreator = snapshot.creatorId === userId;
  const member = snapshot.members[userId];
  const assignedRoles: (RoleDefinition & { readonly colorHex: HexColor })[] = [];

  if (isCreator) {
    assignedRoles.push({
      roleId: 'creator',
      name: 'Creator',
      badgeColorToken: 'avatarLocal',
      permissions: [],
      priority: 1000,
      isSystem: true,
      colorHex: resolveBadgeColorHex('avatarLocal'),
    });
  }

  if (member) {
    for (const roleId of member.roleIds) {
      const role = snapshot.roles.find((r) => r.roleId === roleId);
      if (role) {
        assignedRoles.push({ ...role, colorHex: resolveBadgeColorHex(role.badgeColorToken) });
      }
    }
  }

  assignedRoles.sort((a, b) => b.priority - a.priority);
  const highestPriority = isCreator
    ? 1000
    : (member?.highestPriority ?? assignedRoles[0]?.priority ?? 0);

  const memberEntries = Object.values(snapshot.members);
  const allPriorities = memberEntries
    .map((m) => (snapshot.creatorId === m.userId ? 1000 : m.highestPriority))
    .sort((a, b) => b - a);
  const rankIdx = allPriorities.findIndex((p) => p <= highestPriority);
  const rankPosition = rankIdx === -1 ? 1 : rankIdx + 1;
  const rankLabel = isCreator
    ? 'Creator'
    : (assignedRoles[0]?.name ?? 'Member');

  return {
    rankPosition,
    totalRanked: Math.max(1, memberEntries.length),
    highestPriority,
    rankLabel,
    isCreator,
    roles: assignedRoles,
  };
}

export function useHasPermission(permission: Permission): boolean {
  const snapshot = useRoomStore((s) => s.accessSnapshot);
  const identity = useRoomStore((s) => s.identity);
  return hasRoomPermission(snapshot, identity, permission);
}

export function useIsRoomCreator(): boolean {
  const snapshot = useRoomStore((s) => s.accessSnapshot);
  const identity = useRoomStore((s) => s.identity);
  return Boolean(snapshot && snapshot.creatorId === identity);
}
