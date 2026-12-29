/**
 * @fileoverview Protected Fastify endpoints for authenticated user profiles,
 * debounced username availability checks, preferences, persisted personal block
 * lists, raster-only avatar photo uploads, and `DELETE /api/account`.
 * @module @collab/server/routes/profile
 * @see DB1.4 — Protected `/api/profile` & `DELETE /api/account` endpoints
 * @see DB1.5 — Frontend Profile Settings modal backend integration
 */

import {
  MAX_AVATAR_PHOTO_BYTES,
  UpdateUserPreferencesSchema,
  UpdateUserProfileSchema,
  UsernameSchema,
} from '@collab/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createFastifyAuthGuard, type SupabaseTokenVerifier } from '../auth/verifySupabaseToken.js';
import type { UserRepository } from '../db/userRepository.js';
import { sniffRasterImageMagicBytes } from './posters.route.js';

export interface ProfileRouteOptions {
  readonly verifier: SupabaseTokenVerifier | null;
  readonly userRepo: UserRepository | null;
  readonly onAccountDeleted?: (userId: string) => Promise<void> | void;
  readonly onBlockChanged?: (blockerId: string, blockedId: string, added: boolean) => void;
}

const UsernameQuerySchema = z.object({
  username: UsernameSchema,
});

const AddBlockBodySchema = z.object({
  blocked_id: z.string().uuid(),
  reason: z.string().trim().max(200).optional(),
});

const BlockedIdParamSchema = z.object({
  blockedId: z.string().uuid(),
});

const UploadAvatarBodySchema = z.object({
  base64: z.string().min(1).max(Math.ceil((MAX_AVATAR_PHOTO_BYTES * 4) / 3) + 32),
  claimedMime: z.string().optional(),
});

/**
 * Registers profile, preferences, block list, avatar upload, and account
 * deletion endpoints. Every route enforces Supabase JWT authentication and
 * derives `userId` strictly from `request.supabaseAuth.userId` (ignoring any
 * client-supplied `userId` field).
 */
export const profileRoute: FastifyPluginAsync<ProfileRouteOptions> = async (fastify, options) => {
  const server = fastify.withTypeProvider<ZodTypeProvider>();
  const authGuard = createFastifyAuthGuard(options.verifier);

  const ensureConfigured = () => {
    if (!options.userRepo || !options.verifier) {
      return null;
    }
    return options.userRepo;
  };

  server.get('/api/profile', { preHandler: authGuard }, async (request, reply) => {
    const repo = ensureConfigured();
    if (!repo || !request.supabaseAuth) {
      return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
    }
    const [profile, preferences] = await Promise.all([
      repo.getProfile(request.supabaseAuth.userId),
      repo.getPreferences(request.supabaseAuth.userId),
    ]);
    if (!profile) {
      return reply.code(404).send({ error: 'Profile not found.' });
    }
    return { profile, preferences };
  });

  server.patch(
    '/api/profile',
    {
      preHandler: authGuard,
      schema: {
        body: UpdateUserProfileSchema,
      },
    },
    async (request, reply) => {
      const repo = ensureConfigured();
      if (!repo || !request.supabaseAuth) {
        return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
      }
      const result = await repo.updateProfile(request.supabaseAuth.userId, request.body);
      if (!result.ok) {
        const status = result.code === 'CONFLICT' ? 409 : result.code === 'NOT_FOUND' ? 404 : 400;
        return reply.code(status).send({ ok: false, error: result.error });
      }
      return { ok: true, profile: result.profile };
    },
  );

  server.get(
    '/api/profile/username-available',
    {
      preHandler: authGuard,
      schema: {
        querystring: UsernameQuerySchema,
      },
    },
    async (request, reply) => {
      const repo = ensureConfigured();
      if (!repo || !request.supabaseAuth) {
        return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
      }
      const available = await repo.isUsernameAvailable(
        request.query.username,
        request.supabaseAuth.userId,
      );
      return { username: request.query.username, available };
    },
  );

  server.get('/api/preferences', { preHandler: authGuard }, async (request, reply) => {
    const repo = ensureConfigured();
    if (!repo || !request.supabaseAuth) {
      return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
    }
    const preferences = await repo.getPreferences(request.supabaseAuth.userId);
    if (!preferences) {
      return reply.code(404).send({ error: 'Preferences not found.' });
    }
    return { preferences };
  });

  server.patch(
    '/api/preferences',
    {
      preHandler: authGuard,
      schema: {
        body: UpdateUserPreferencesSchema,
      },
    },
    async (request, reply) => {
      const repo = ensureConfigured();
      if (!repo || !request.supabaseAuth) {
        return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
      }
      const preferences = await repo.updatePreferences(request.supabaseAuth.userId, request.body);
      if (!preferences) {
        return reply.code(404).send({ error: 'Preferences not found.' });
      }
      return { ok: true, preferences };
    },
  );

  server.get('/api/blocks', { preHandler: authGuard }, async (request, reply) => {
    const repo = ensureConfigured();
    if (!repo || !request.supabaseAuth) {
      return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
    }
    // WHY (DB1.3): Returns strictly rows initiated by the caller so blocked peers
    // can never inspect someone else's block reason.
    const blocks = await repo.listBlocksByBlocker(request.supabaseAuth.userId);
    return { blocks };
  });

  server.post(
    '/api/blocks',
    {
      preHandler: authGuard,
      schema: {
        body: AddBlockBodySchema,
      },
    },
    async (request, reply) => {
      const repo = ensureConfigured();
      if (!repo || !request.supabaseAuth) {
        return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
      }
      if (request.body.blocked_id === request.supabaseAuth.userId) {
        return reply.code(400).send({ ok: false, error: 'You cannot block yourself.' });
      }
      await repo.addBlock(
        request.supabaseAuth.userId,
        request.body.blocked_id,
        request.body.reason,
      );
      options.onBlockChanged?.(request.supabaseAuth.userId, request.body.blocked_id, true);
      return { ok: true };
    },
  );

  server.delete(
    '/api/blocks/:blockedId',
    {
      preHandler: authGuard,
      schema: {
        params: BlockedIdParamSchema,
      },
    },
    async (request, reply) => {
      const repo = ensureConfigured();
      if (!repo || !request.supabaseAuth) {
        return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
      }
      await repo.removeBlock(request.supabaseAuth.userId, request.params.blockedId);
      options.onBlockChanged?.(request.supabaseAuth.userId, request.params.blockedId, false);
      return { ok: true };
    },
  );

  server.post(
    '/api/profile/avatar',
    {
      preHandler: authGuard,
      schema: {
        body: UploadAvatarBodySchema,
      },
    },
    async (request, reply) => {
      const repo = ensureConfigured();
      if (!repo || !request.supabaseAuth) {
        return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
      }
      const { base64, claimedMime } = request.body;
      if (claimedMime && claimedMime.toLowerCase().includes('svg')) {
        return reply.code(400).send({ ok: false, error: 'SVG avatar uploads are prohibited.' });
      }
      const cleanBase64 = base64.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_AVATAR_PHOTO_BYTES) {
        return reply.code(413).send({ ok: false, error: 'Avatar image must be between 1 byte and 2 MB.' });
      }
      // WHY (DB1.3 / DB1.6): Magic-byte sniffing blocks disguised SVG/HTML/JS scripts.
      const detected = sniffRasterImageMagicBytes(buffer);
      if (!detected) {
        return reply.code(400).send({
          ok: false,
          error: 'Only valid PNG, JPEG, or WebP raster images are accepted.',
        });
      }
      const uploaded = await repo.uploadAvatarPhoto(
        request.supabaseAuth.userId,
        buffer,
        detected.mime,
        detected.ext,
      );
      const saved = await repo.updateProfile(request.supabaseAuth.userId, {
        avatar_photo_url: uploaded.path,
      });
      if (!saved.ok) {
        return reply.code(400).send({ ok: false, error: saved.error });
      }
      return {
        ok: true,
        path: uploaded.path,
        publicUrl: uploaded.publicUrl,
        profile: saved.profile,
      };
    },
  );

  server.delete('/api/account', { preHandler: authGuard }, async (request, reply) => {
    const repo = ensureConfigured();
    if (!repo || !request.supabaseAuth || !options.verifier) {
      return reply.code(503).send({ error: 'Supabase persistence is disabled.' });
    }
    const userId = request.supabaseAuth.userId;
    // Disconnect active sockets / LiveKit sessions and drop cached JWTs before deletion.
    await options.onAccountDeleted?.(userId);
    options.verifier.invalidateUser(userId);
    await repo.deleteAvatarFolder(userId);
    await repo.deleteAuthUser(userId);
    return { ok: true };
  });
};
