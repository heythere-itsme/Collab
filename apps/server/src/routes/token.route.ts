/**
 * @fileoverview Fastify route plugin exposing `POST /api/token` to mint 1-hour
 * LiveKit AccessToken JWTs using Zod-validated request payloads.
 * @module @collab/server/routes/token
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 */

import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { AccessToken } from 'livekit-server-sdk';
import { z } from 'zod';
import { createFastifyAuthGuard, type SupabaseTokenVerifier } from '../auth/verifySupabaseToken.js';
import type { ServerEnv } from '../config/env.js';
import type { RoomAccessRepository } from '../db/roomAccessRepository.js';
import type { RoomAccessStore } from '../state/roomAccessStore.js';

/** LiveKit token lifetime (unit: seconds; 3600s = 1 hour). */
export const TOKEN_TTL_SECONDS = 3600;

/** Strict allowlist pattern for sanitized room names and participant identities. */
const IDENTIFIER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/**
 * Normalizes and validates a room name or participant identity against the
 * safe identifier allowlist to prevent header/JWT/room injection.
 */
const SafeIdentifierSchema = z
  .string()
  .trim()
  .min(1, 'Identifier is required')
  .max(64, 'Identifier must be at most 64 characters')
  .regex(
    IDENTIFIER_PATTERN,
    'Only alphanumeric characters, dots, underscores, and hyphens are allowed (must start with alphanumeric)',
  );

/**
 * Request body schema for `POST /api/token`.
 */
export const TokenRequestSchema = z.object({
  roomName: SafeIdentifierSchema,
  identity: SafeIdentifierSchema,
  displayName: z.string().trim().min(1).max(64).optional(),
});

/**
 * Response body schema for `POST /api/token`.
 * Explicitly omits `LIVEKIT_API_SECRET` and any internal signing metadata.
 */
export const TokenResponseSchema = z.object({
  token: z.string().min(1),
  roomName: z.string().min(1),
  identity: z.string().min(1),
  expiresInSeconds: z.number().int().positive(),
  livekitUrl: z.string().url(),
});

/** Options required to register the token route plugin. */
export interface TokenRouteOptions {
  readonly env: Pick<ServerEnv, 'LIVEKIT_API_KEY' | 'LIVEKIT_API_SECRET' | 'LIVEKIT_URL'>;
  readonly accessStore?: RoomAccessStore;
  readonly authVerifier?: SupabaseTokenVerifier | null;
  readonly roomAccessRepo?: RoomAccessRepository | null;
}

/**
 * Registers `POST /api/token` on the Fastify instance using the Zod type provider.
 */
export const tokenRoute: FastifyPluginAsync<TokenRouteOptions> = async (fastify, options) => {
  const server = fastify.withTypeProvider<ZodTypeProvider>();
  const { LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LIVEKIT_URL } = options.env;
  const authGuard = createFastifyAuthGuard(options.authVerifier ?? null);

  server.post(
    '/api/token',
    {
      preHandler: authGuard,
      schema: {
        body: TokenRequestSchema,
        response: {
          200: TokenResponseSchema,
          401: z.object({
            statusCode: z.number(),
            error: z.string(),
            message: z.string(),
          }),
          403: z.object({
            statusCode: z.number(),
            error: z.string(),
            message: z.string(),
          }),
          429: z.object({
            statusCode: z.number(),
            error: z.string(),
            message: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const { roomName, displayName } = request.body;
      // WHY (DB1.4): When Supabase auth is enabled, derive LiveKit identity
      // strictly from the verified JWT `userId` and ignore client-supplied identity.
      const identity = request.supabaseAuth?.userId ?? request.body.identity;

      if (options.roomAccessRepo) {
        const dbBan = await options.roomAccessRepo.checkActiveBan(roomName, identity);
        if (dbBan.banned) {
          return reply.code(403).send({
            statusCode: 403,
            error: 'Forbidden',
            message: dbBan.reason,
          });
        }
      }

      // WHY (R1.4): Enforce persistent bans and kick rejoin cooldowns before
      // minting any LiveKit AccessToken so banned/kicked clients cannot reconnect.
      if (options.accessStore) {
        const check = options.accessStore.checkJoinRestriction(roomName, identity);
        if (!check.allowed) {
          return reply.code(check.statusCode).send({
            statusCode: check.statusCode,
            error: check.statusCode === 403 ? 'Forbidden' : 'Too Many Requests',
            message: check.reason,
          });
        }
      }

      const accessToken = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
        identity,
        name: displayName ?? identity,
        // Token expires in 1 hour (3600 seconds) to limit replay exposure.
        ttl: TOKEN_TTL_SECONDS,
      });

      // Least-privilege LiveKit VideoGrant scopes for collaborative room participants:
      // - roomJoin: allows connecting only to the specified `roomName`.
      // - room: restricts the grant strictly to this single room.
      // - canPublish: permits publishing local microphone/camera/screen tracks.
      // - canSubscribe: permits receiving remote peers' media tracks.
      // - canPublishData: permits sending lightweight WebRTC data channel packets.
      // Administrative scopes (e.g. roomCreate, roomAdmin, roomRecord) are omitted.
      accessToken.addGrant({
        roomJoin: true,
        room: roomName,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      });

      const token = await accessToken.toJwt();

      // SECURITY: Never include LIVEKIT_API_SECRET in responses or structured logs.
      return {
        token,
        roomName,
        identity,
        expiresInSeconds: TOKEN_TTL_SECONDS,
        livekitUrl: LIVEKIT_URL,
      };
    },
  );
};
