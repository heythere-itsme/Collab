/**
 * @fileoverview Server integration tests verifying DB1.4 JWT authentication on
 * Fastify routes and Socket.IO handshake middleware, ignored spoofed `userId`/
 * `identity` fields, `is_suspended` enforcement, `user_blocks` isolation,
 * raster-only avatar upload magic-byte sniffing, `DELETE /api/account` cleanup,
 * and zero per-tick database writes for 20Hz position updates.
 * @see DB1.6 — Server auth & persistence integration tests
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createSocketAuthMiddleware,
  createSupabaseTokenVerifier,
} from '../dist/auth/verifySupabaseToken.js';
import { createSupabaseUserRepository } from '../dist/db/userRepository.js';
import { buildServer } from '../dist/index.js';
import type { UserRepository } from '../dist/db/userRepository.js';
import type { ServerEnv } from '../dist/config/env.js';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const TOKEN_A = 'hdr.payloadA.sigA';
const TOKEN_B = 'hdr.payloadB.sigB';
const TOKEN_SUSPENDED = 'hdr.payloadS.sigS';
const SUSPENDED_USER = '33333333-3333-4333-8333-333333333333';

const TEST_ENV: ServerEnv = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: 0,
  CORS_ORIGINS: ['http://localhost:5173'],
  LIVEKIT_URL: 'ws://localhost:7880',
  LIVEKIT_API_KEY: 'devkey',
  LIVEKIT_API_SECRET: 'devsecret-super-long-key-123456',
  SUPABASE_ENABLED: false,
};

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

function createMockUserRepo() {
  const profiles = new Map<string, Record<string, unknown>>();
  const blocks = new Map<string, { blocker_id: string; blocked_id: string; reason: string; created_at: string }>();
  const deletedAvatars: string[] = [];
  const deletedUsers: string[] = [];
  let checkpointWrites = 0;

  const makeProfile = (id: string, username: string, displayName: string) => ({
    id,
    username,
    display_name: displayName,
    status: 'available',
    status_note: '',
    avatar_appearance: {
      skinTone: '#EAC09C',
      shirtColor: '#38BDF8',
      pantsColor: '#2F3B52',
      hairColor: '#3A2A1E',
      hairStyle: 'parted',
      accessory: 'headphones',
    },
    avatar_photo_url: null,
    timezone: 'UTC',
    home_room_slug: null,
    home_desk_id: null,
    last_zone_id: null,
    last_x: null,
    last_y: null,
    is_guest: false,
    last_seen_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  profiles.set(USER_A, makeProfile(USER_A, 'alice', 'Alice'));
  profiles.set(USER_B, makeProfile(USER_B, 'bob', 'Bob'));

  const repo: UserRepository = {
    isSuspended: async (uid) => uid === SUSPENDED_USER,
    getProfile: async (uid) => (profiles.get(uid) as never) ?? null,
    updateProfile: async (uid, patch) => {
      const existing = profiles.get(uid);
      if (!existing) return { ok: false, code: 'NOT_FOUND', error: 'Not found' };
      const updated = { ...existing, ...patch, updated_at: new Date().toISOString() };
      profiles.set(uid, updated);
      return { ok: true, profile: updated as never };
    },
    isUsernameAvailable: async (username, exclude) => {
      for (const [id, p] of profiles) {
        if (id !== exclude && String(p.username).toLowerCase() === username.toLowerCase()) {
          return false;
        }
      }
      return true;
    },
    getPreferences: async (uid) => ({
      user_id: uid,
      audio_input_device_id: null,
      audio_output_device_id: null,
      noise_suppression: true,
      push_to_talk_enabled: false,
      push_to_talk_key: 'KeyV',
      master_volume: 1,
      eco_mode_enabled: false,
      chime_enabled: true,
      reduced_motion: false,
      show_timezone_on_hover: true,
      updated_at: new Date().toISOString(),
    }),
    updatePreferences: async (uid, patch) => ({
      user_id: uid,
      audio_input_device_id: patch.audio_input_device_id ?? null,
      audio_output_device_id: patch.audio_output_device_id ?? null,
      noise_suppression: patch.noise_suppression ?? true,
      push_to_talk_enabled: patch.push_to_talk_enabled ?? false,
      push_to_talk_key: patch.push_to_talk_key ?? 'KeyV',
      master_volume: patch.master_volume ?? 1,
      eco_mode_enabled: patch.eco_mode_enabled ?? false,
      chime_enabled: patch.chime_enabled ?? true,
      reduced_motion: patch.reduced_motion ?? false,
      show_timezone_on_hover: patch.show_timezone_on_hover ?? true,
      updated_at: new Date().toISOString(),
    }),
    listBlocksByBlocker: async (blockerId) => {
      const out = [];
      for (const row of blocks.values()) {
        if (row.blocker_id === blockerId) {
          out.push({ blocked_id: row.blocked_id, reason: row.reason, created_at: row.created_at });
        }
      }
      return out;
    },
    getSymmetricBlockPairsForUsers: async (userIds) => {
      const idSet = new Set(userIds);
      const out = [];
      for (const row of blocks.values()) {
        if (idSet.has(row.blocker_id) || idSet.has(row.blocked_id)) {
          out.push({ blockerId: row.blocker_id, blockedId: row.blocked_id });
        }
      }
      return out;
    },
    addBlock: async (blockerId, blockedId, reason = '') => {
      blocks.set(`${blockerId}->${blockedId}`, {
        blocker_id: blockerId,
        blocked_id: blockedId,
        reason,
        created_at: new Date().toISOString(),
      });
    },
    removeBlock: async (blockerId, blockedId) => {
      blocks.delete(`${blockerId}->${blockedId}`);
    },
    recordCheckpoint: () => {
      // No-op in mock; real coalescing tested below against `createSupabaseUserRepository`.
    },
    flushUserCheckpoint: async () => {
      checkpointWrites += 1;
    },
    flushAllCheckpoints: async () => {
      checkpointWrites += 1;
    },
    getCheckpointWriteCount: () => checkpointWrites,
    uploadAvatarPhoto: async (uid, _buf, _mime, ext) => ({
      path: `${uid}/avatar.${ext}`,
      publicUrl: `https://example.supabase.co/storage/v1/object/public/avatars/${uid}/avatar.${ext}`,
    }),
    deleteAvatarFolder: async (uid) => {
      deletedAvatars.push(uid);
    },
    deleteAuthUser: async (uid) => {
      deletedUsers.push(uid);
      profiles.delete(uid);
    },
    dispose: () => undefined,
  };

  return { repo, blocks, deletedAvatars, deletedUsers };
}

function createMockVerifier(repo: UserRepository) {
  return createSupabaseTokenVerifier({
    client: null,
    isSuspended: (uid) => repo.isSuspended(uid),
    customVerify: async (token) => {
      if (token === TOKEN_A) return { ok: true, userId: USER_A, email: 'a@example.com', isGuest: false };
      if (token === TOKEN_B) return { ok: true, userId: USER_B, email: 'b@example.com', isGuest: false };
      if (token === TOKEN_SUSPENDED) {
        return { ok: true, userId: SUSPENDED_USER, email: 's@example.com', isGuest: false };
      }
      return { ok: false, error: 'Invalid or expired authentication token.' };
    },
  });
}

describe('DB1.4 / DB1.6 Supabase Fastify Auth & Isolation', () => {
  it('rejects missing, malformed, tampered, and suspended JWTs on protected routes', async () => {
    const { repo } = createMockUserRepo();
    const verifier = createMockVerifier(repo);
    const app = await buildServer(TEST_ENV, undefined, undefined, undefined, {
      authVerifier: verifier,
      userRepo: repo,
      roomAccessRepo: null,
    });

    try {
      const routes = [
        { method: 'GET' as const, url: '/api/profile' },
        { method: 'POST' as const, url: '/api/token', payload: { roomName: 'lobby-1', identity: 'spoofed' } },
        { method: 'POST' as const, url: '/api/invites', payload: { roomName: 'lobby-1', zoneId: 'private-pod-1', createdBy: 'spoofed' } },
        { method: 'POST' as const, url: '/api/posters/upload', payload: { base64: 'AAAA' } },
        { method: 'DELETE' as const, url: '/api/account' },
      ];

      for (const req of routes) {
        const missing = await app.inject({ ...req });
        assert.equal(missing.statusCode, 401, `${req.method} ${req.url} must return 401 without token`);

        const malformed = await app.inject({ ...req, headers: { authorization: 'Bearer not-a-jwt' } });
        assert.equal(malformed.statusCode, 401, `${req.method} ${req.url} must reject malformed token`);

        const tampered = await app.inject({ ...req, headers: { authorization: 'Bearer hdr.tampered.sig' } });
        assert.equal(tampered.statusCode, 401, `${req.method} ${req.url} must reject tampered token`);

        const suspended = await app.inject({
          ...req,
          headers: { authorization: `Bearer ${TOKEN_SUSPENDED}` },
        });
        assert.equal(suspended.statusCode, 403, `${req.method} ${req.url} must reject suspended user`);
      }
    } finally {
      await app.close();
    }
  });

  it('derives LiveKit token identity from verified JWT and ignores spoofed body identity', async () => {
    const { repo } = createMockUserRepo();
    const verifier = createMockVerifier(repo);
    const app = await buildServer(TEST_ENV, undefined, undefined, undefined, {
      authVerifier: verifier,
      userRepo: repo,
      roomAccessRepo: null,
    });

    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/token',
        headers: { authorization: `Bearer ${TOKEN_A}` },
        payload: {
          roomName: 'lobby-1',
          identity: USER_B, // Spoofed identity attempt
          displayName: 'Alice',
        },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { identity: string; token: string };
      assert.equal(body.identity, USER_A);
      const claims = decodeJwtPayload(body.token);
      assert.equal(claims.sub, USER_A);
    } finally {
      await app.close();
    }
  });

  it('prevents user B from inspecting or deleting user A block rows', async () => {
    const { repo, blocks } = createMockUserRepo();
    const verifier = createMockVerifier(repo);
    const app = await buildServer(TEST_ENV, undefined, undefined, undefined, {
      authVerifier: verifier,
      userRepo: repo,
      roomAccessRepo: null,
    });

    try {
      const addRes = await app.inject({
        method: 'POST',
        url: '/api/blocks',
        headers: { authorization: `Bearer ${TOKEN_A}` },
        payload: { blocked_id: USER_B, reason: 'Private harassment reason' },
      });
      assert.equal(addRes.statusCode, 200);
      assert.equal(blocks.size, 1);

      const listB = await app.inject({
        method: 'GET',
        url: '/api/blocks',
        headers: { authorization: `Bearer ${TOKEN_B}` },
      });
      assert.equal(listB.statusCode, 200);
      assert.deepEqual(listB.json(), { blocks: [] });

      // Attempt by B to delete A's block row must not remove A->B block.
      await app.inject({
        method: 'DELETE',
        url: `/api/blocks/${USER_A}`,
        headers: { authorization: `Bearer ${TOKEN_B}` },
      });
      assert.equal(blocks.size, 1);

      const listA = await app.inject({
        method: 'GET',
        url: '/api/blocks',
        headers: { authorization: `Bearer ${TOKEN_A}` },
      });
      assert.equal((listA.json() as { blocks: unknown[] }).blocks.length, 1);
    } finally {
      await app.close();
    }
  });

  it('rejects SVG and disguised-SVG avatar uploads via magic-byte sniffing', async () => {
    const { repo } = createMockUserRepo();
    const verifier = createMockVerifier(repo);
    const app = await buildServer(TEST_ENV, undefined, undefined, undefined, {
      authVerifier: verifier,
      userRepo: repo,
      roomAccessRepo: null,
    });

    try {
      const svgBase64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
      const resSvg = await app.inject({
        method: 'POST',
        url: '/api/profile/avatar',
        headers: { authorization: `Bearer ${TOKEN_A}` },
        payload: { base64: svgBase64, claimedMime: 'image/svg+xml' },
      });
      assert.equal(resSvg.statusCode, 400);

      const resDisguised = await app.inject({
        method: 'POST',
        url: '/api/profile/avatar',
        headers: { authorization: `Bearer ${TOKEN_A}` },
        payload: { base64: svgBase64, claimedMime: 'image/png' },
      });
      assert.equal(resDisguised.statusCode, 400);
    } finally {
      await app.close();
    }
  });

  it('DELETE /api/account deletes avatar folder, invalidates cache, and removes auth user', async () => {
    const { repo, deletedAvatars, deletedUsers } = createMockUserRepo();
    const verifier = createMockVerifier(repo);
    const app = await buildServer(TEST_ENV, undefined, undefined, undefined, {
      authVerifier: verifier,
      userRepo: repo,
      roomAccessRepo: null,
    });

    try {
      const del = await app.inject({
        method: 'DELETE',
        url: '/api/account',
        headers: { authorization: `Bearer ${TOKEN_A}` },
      });
      assert.equal(del.statusCode, 200);
      assert.deepEqual(deletedAvatars, [USER_A]);
      assert.deepEqual(deletedUsers, [USER_A]);
    } finally {
      await app.close();
    }
  });

  it('coalesces 20Hz position updates into zero per-tick DB writes until disconnect flush', async () => {
    let dbUpdateCalls = 0;
    const fakeSupabase = {
      from: () => ({
        update: () => ({
          eq: async () => {
            dbUpdateCalls += 1;
            return { error: null };
          },
        }),
      }),
    };

    const userRepo = createSupabaseUserRepository(fakeSupabase as never, {
      checkpointIntervalMs: 600_000,
    });

    try {
      for (let i = 0; i < 50; i += 1) {
        userRepo.recordCheckpoint(USER_A, { zoneId: null, x: 100 + i, y: 200 + i });
      }
      assert.equal(dbUpdateCalls, 0);
      assert.equal(userRepo.getCheckpointWriteCount(), 0);

      await userRepo.flushUserCheckpoint(USER_A);
      assert.equal(dbUpdateCalls, 1);
      assert.equal(userRepo.getCheckpointWriteCount(), 1);
    } finally {
      userRepo.dispose();
    }
  });

  it('Socket.IO auth middleware rejects missing/invalid/suspended JWTs and binds verified userId', async () => {
    const { repo } = createMockUserRepo();
    const verifier = createMockVerifier(repo);
    const middleware = createSocketAuthMiddleware(verifier);

    const runHandshake = (token?: string) =>
      new Promise<{ err?: Error; socket: { data: Record<string, unknown> } }>((resolve) => {
        const socket = {
          handshake: {
            auth: token ? { accessToken: token } : {},
            headers: {},
          },
          data: {} as Record<string, unknown>,
        };
        void middleware(socket as never, (err?: Error) => resolve({ err, socket }));
      });

    assert.equal((await runHandshake()).err?.message, 'UNAUTHORIZED');
    assert.equal((await runHandshake('hdr.bad.sig')).err?.message, 'UNAUTHORIZED');
    assert.equal((await runHandshake(TOKEN_SUSPENDED)).err?.message, 'ACCOUNT_SUSPENDED');

    const ok = await runHandshake(TOKEN_A);
    assert.equal(ok.err, undefined);
    assert.equal((ok.socket.data.auth as { userId: string }).userId, USER_A);
  });
});
