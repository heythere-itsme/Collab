/**
 * @fileoverview Vitest unit tests verifying R1.1 Creator-only RBAC delegation,
 * HMAC `creatorToken` verification, permission hierarchy guards, audit logging,
 * ban/kick cooldown enforcement, and immediate permission revocation effects.
 * @module @collab/web/tests/unit/rbac
 * @see R1.1 — Creator-only RBAC, custom roles & audit trail
 * @see R1.4 — Moderation hierarchy & ban/kick restrictions
 */

import { describe, expect, it } from 'vitest';
import { RoomAccessStore } from '../../../server/src/state/roomAccessStore';

describe('RoomAccessStore (R1.1 RBAC & R1.4 hierarchy)', () => {
  it('designates the first joiner as Creator and verifies HMAC creatorToken', () => {
    const store = new RoomAccessStore('test-secret-32-chars-minimum!!!!');
    const first = store.ensureMemberOnJoin('hq', 'alice');
    expect(first.isCreator).toBe(true);
    expect(typeof first.issuedCreatorToken).toBe('string');

    expect(store.verifyCreatorToken('hq', 'alice', first.issuedCreatorToken)).toBe(true);
    expect(store.verifyCreatorToken('hq', 'bob', first.issuedCreatorToken)).toBe(false);
    expect(store.verifyCreatorToken('hq', 'alice', `${first.issuedCreatorToken}x`)).toBe(false);

    // Second joiner never becomes Creator
    const second = store.ensureMemberOnJoin('hq', 'bob');
    expect(second.isCreator).toBe(false);
    expect(store.isCreator('hq', 'bob')).toBe(false);
  });

  it('blocks non-creators (even Moderators) from creating roles, escalating permissions, or targeting Creator', () => {
    const store = new RoomAccessStore('test-secret-32-chars-minimum!!!!');
    store.ensureMemberOnJoin('hq', 'creator');
    store.ensureMemberOnJoin('hq', 'mod');
    store.ensureMemberOnJoin('hq', 'mod2');
    store.ensureMemberOnJoin('hq', 'guest');

    expect(store.setMemberRoles('hq', 'creator', 'Creator', 'mod', ['role-moderator']).ok).toBe(true);
    expect(store.setMemberRoles('hq', 'creator', 'Creator', 'mod2', ['role-moderator']).ok).toBe(true);

    // Non-creator Moderator cannot create roles, edit overrides, or unban
    expect(
      store.upsertRole('hq', 'mod', 'Mod', {
        roleId: 'role-evil',
        name: 'Evil',
        badgeColorToken: 'uiDanger',
        permissions: ['ban_member'],
        priority: 999,
      }).ok,
    ).toBe(false);
    expect(store.setMemberOverride('hq', 'mod', 'Mod', 'mod', 'create_private_room', 'allow').ok).toBe(false);

    // Permission hierarchy: Mod cannot target Creator or equal-priority Mod2, CAN target Guest
    expect(store.canTargetMember('hq', 'mod', 'creator').ok).toBe(false);
    expect(store.canTargetMember('hq', 'mod', 'mod2').ok).toBe(false);
    expect(store.canTargetMember('hq', 'mod', 'guest').ok).toBe(true);

    // Creator revoking permission takes effect immediately
    expect(store.setMemberOverride('hq', 'creator', 'Creator', 'guest', 'manage_posters', 'allow').ok).toBe(true);
    expect(store.hasPermission('hq', 'guest', 'manage_posters')).toBe(true);
    expect(store.setMemberOverride('hq', 'creator', 'Creator', 'guest', 'manage_posters', 'deny').ok).toBe(true);
    expect(store.hasPermission('hq', 'guest', 'manage_posters')).toBe(false);
  });

  it('enforces bans, kick cooldowns, and append-only audit logging', () => {
    let clock = 1_000;
    const store = new RoomAccessStore('test-secret-32-chars-minimum!!!!', { now: () => clock });
    store.ensureMemberOnJoin('hq', 'creator');
    store.ensureMemberOnJoin('hq', 'guest');

    store.recordKickCooldown('hq', 'guest', 60_000, 'Disruptive');
    expect(store.checkJoinRestriction('hq', 'guest')).toMatchObject({ allowed: false, statusCode: 429 });

    clock += 61_000;
    expect(store.checkJoinRestriction('hq', 'guest').allowed).toBe(true);

    store.banMember('hq', 'creator', 'Creator', 'guest', 'Spam');
    expect(store.checkJoinRestriction('hq', 'guest')).toMatchObject({ allowed: false, statusCode: 403 });
    expect(store.unbanMember('hq', 'guest', 'Guest', 'guest').ok).toBe(false);
    expect(store.unbanMember('hq', 'creator', 'Creator', 'guest').ok).toBe(true);
    expect(store.checkJoinRestriction('hq', 'guest').allowed).toBe(true);

    const actions = store.getAuditLog('hq').map((e) => e.action);
    expect(actions).toContain('member:banned');
    expect(actions).toContain('member:unbanned');
  });

  it('enforces Creator-only custom tags and blocks reserved authority status tags', () => {
    const store = new RoomAccessStore('test-secret-32-chars-minimum!!!!');
    store.ensureMemberOnJoin('hq', 'creator');
    store.ensureMemberOnJoin('hq', 'guest');

    // Non-creator cannot assign custom tags
    expect(store.setMemberCustomTags('hq', 'guest', 'Guest', 'guest', ['Admin']).ok).toBe(false);

    // Creator assigns sanitized, capped (max 4) custom tags
    expect(
      store.setMemberCustomTags('hq', 'creator', 'Creator', 'guest', [
        'VIP',
        'vip',
        'Mentor',
        'Design',
        'Lead',
        'Overflow',
      ]).ok,
    ).toBe(true);
    const access = store.getMemberAccess('hq', 'guest');
    expect(access.customTags).toEqual(['VIP', 'Mentor', 'Design', 'Lead']);

    // Member cannot spoof authority words via self status tag
    expect(store.setOwnStatusTag('hq', 'guest', 'Admin').ok).toBe(false);
    expect(store.setOwnStatusTag('hq', 'guest', 'Creator').ok).toBe(false);
    expect(store.setOwnStatusTag('hq', 'guest', 'Moderator').ok).toBe(false);

    // Member can set and clear safe status tags
    expect(store.setOwnStatusTag('hq', 'guest', 'Focus').ok).toBe(true);
    expect(store.getMemberAccess('hq', 'guest').statusTag).toBe('Focus');
    expect(store.setOwnStatusTag('hq', 'guest', null).ok).toBe(true);
    expect(store.getMemberAccess('hq', 'guest').statusTag).toBeNull();
  });
});
