/**
 * @fileoverview Vitest unit tests verifying DB1.2/DB1.3/DB1.5 Zod schemas,
 * raster-only avatar constraints, offline Solo Demo compatibility when
 * `VITE_SUPABASE_URL` is unset, and static RLS/security invariants of the SQL
 * migration.
 * @see DB1.6 — Unit & integration tests
 */

import {
  ALLOWED_AVATAR_MIME_TYPES,
  AvatarAppearanceSchema,
  AvatarPhotoUrlSchema,
  MAX_AVATAR_PHOTO_BYTES,
  UpdateUserPreferencesSchema,
  UpdateUserProfileSchema,
  UsernameSchema,
} from '@collab/shared';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getSupabaseClient, isSupabaseConfigured } from '../../src/lib/supabaseClient';

describe('DB1.2 / DB1.5 Supabase shared Zod schemas', () => {
  it('accepts valid usernames and normalizes uppercase to lowercase', () => {
    expect(UsernameSchema.parse('  Alice_Dev42  ')).toBe('alice_dev42');
    expect(UsernameSchema.parse('bob')).toBe('bob');
  });

  it('rejects invalid usernames', () => {
    for (const bad of ['ab', 'a', 'bad-name', 'has space', 'user!name', 'a'.repeat(25)]) {
      expect(UsernameSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('rejects oversized status notes and display names', () => {
    expect(UpdateUserProfileSchema.safeParse({ status_note: 'x'.repeat(81) }).success).toBe(false);
    expect(UpdateUserProfileSchema.safeParse({ display_name: 'x'.repeat(41) }).success).toBe(false);
    expect(UpdateUserProfileSchema.safeParse({ display_name: '' }).success).toBe(false);
    expect(UpdateUserProfileSchema.safeParse({ status_note: 'Deep work', display_name: 'Alice' }).success).toBe(true);
  });

  it('rejects invalid AvatarAppearance payloads and unknown fields', () => {
    const valid = {
      skinTone: '#EAC09C',
      shirtColor: '#38BDF8',
      pantsColor: '#2F3B52',
      hairColor: '#3A2A1E',
      hairStyle: 'parted',
      accessory: 'headphones',
    };
    expect(AvatarAppearanceSchema.safeParse(valid).success).toBe(true);
    expect(AvatarAppearanceSchema.safeParse({ ...valid, extraKey: true }).success).toBe(false);
    expect(AvatarAppearanceSchema.safeParse({ ...valid, skinTone: 'red' }).success).toBe(false);
    expect(AvatarAppearanceSchema.safeParse({ ...valid, hairStyle: 'mohawk' }).success).toBe(false);
    expect(AvatarAppearanceSchema.safeParse({ ...valid, accessory: 'sword' }).success).toBe(false);
  });

  it('validates IANA timezones and rejects bogus zones', () => {
    expect(UpdateUserProfileSchema.safeParse({ timezone: 'America/New_York' }).success).toBe(true);
    expect(UpdateUserProfileSchema.safeParse({ timezone: 'Asia/Kolkata' }).success).toBe(true);
    expect(UpdateUserProfileSchema.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false);
  });

  it('rejects SVG, javascript:, data:, and http:// avatar photo URLs', () => {
    const uuid = '11111111-2222-3333-4444-555555555555';
    expect(AvatarPhotoUrlSchema.safeParse(`${uuid}/avatar.png`).success).toBe(true);
    expect(AvatarPhotoUrlSchema.safeParse('https://cdn.example.com/pic.webp').success).toBe(true);

    for (const bad of [
      'https://cdn.example.com/xss.svg',
      'https://cdn.example.com/xss.svg?v=1',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'http://insecure.example.com/pic.png',
      `${uuid}/avatar.svg`,
    ]) {
      expect(AvatarPhotoUrlSchema.safeParse(bad).success).toBe(false);
    }
    expect(ALLOWED_AVATAR_MIME_TYPES).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(MAX_AVATAR_PHOTO_BYTES).toBe(2 * 1024 * 1024);
  });

  it('rejects out-of-range master volume preferences', () => {
    expect(UpdateUserPreferencesSchema.safeParse({ master_volume: 0.75 }).success).toBe(true);
    expect(UpdateUserPreferencesSchema.safeParse({ master_volume: 1.5 }).success).toBe(false);
    expect(UpdateUserPreferencesSchema.safeParse({ master_volume: -0.1 }).success).toBe(false);
  });
});

describe('DB1.5 offline Solo Demo fallback', () => {
  it('returns unconfigured/null client cleanly when VITE_SUPABASE_URL is unset', () => {
    expect(isSupabaseConfigured()).toBe(false);
    expect(getSupabaseClient()).toBeNull();
  });
});

describe('DB1.3 SQL migration RLS & storage security invariants', () => {
  const migrationPath = resolve(
    __dirname,
    '../../../../supabase/migrations/20261229140000_init_spatial_cowork.sql',
  );
  const sql = readFileSync(migrationPath, 'utf8');

  it('enables RLS on every public table', () => {
    const tables = [
      'profiles',
      'user_private',
      'user_preferences',
      'user_blocks',
      'rooms',
      'room_roles',
      'room_member_roles',
      'room_bans',
      'user_reports',
      'moderation_audit_log',
    ];
    for (const table of tables) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }
  });

  it('uses (SELECT auth.uid()) initPlan caching and enforces strict user_blocks & user_private RLS', () => {
    expect(sql).toContain('USING (blocker_id = (SELECT auth.uid()));');
    expect(sql).toContain('WITH CHECK (blocker_id = (SELECT auth.uid()) AND blocker_id <> blocked_id);');
    expect(sql).toContain('USING (user_id = (SELECT auth.uid()));');
    expect(sql).toContain('REVOKE ALL ON public.user_private FROM anon, authenticated;');
    expect(sql).toContain(
      'REVOKE ALL ON public.room_bans, public.user_reports, public.moderation_audit_log FROM anon, authenticated;',
    );
  });

  it('pins search_path = empty string on SECURITY DEFINER functions and blocks SVG avatars', () => {
    expect(sql).toContain("SET search_path = ''");
    expect(sql).toContain("ARRAY['image/png', 'image/jpeg', 'image/webp']");
    expect(sql).toContain('2097152');
    expect(sql).not.toContain("'image/svg+xml'");
  });

  it('never writes plaintext pod passcodes or LiveKit secrets into tables', () => {
    expect(sql.toLowerCase()).not.toContain('passcode_hash');
    expect(sql.toLowerCase()).not.toContain('livekit_api_secret');
  });
});
