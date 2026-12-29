/**
 * @fileoverview Entrypoint for the `@collab/server` Fastify 5 + Socket.IO server.
 * Wires fail-fast env validation, explicit CORS allowlisting, Zod type provider,
 * LiveKit token minting (ban/cooldown gated), signed deep-link invites (F1.4),
 * poster raster upload/serving (R1.3), Creator-only RBAC/audit store (R1.1),
 * dynamic private rooms (R1.2), moderation (R1.4), mutual block (R1.5), and
 * universal reports (R1.6).
 * @module @collab/server
 * @see Step 1.3–2.5 — Core Fastify/Socket.IO server & proximity chat
 * @see F1.2–F1.4 — Private rooms, multi-channel chat, signed deep-link invites
 * @see R1.1–R1.6 — RBAC, dynamic private rooms, posters, mod suite, block, reports
 */

import cors from '@fastify/cors';
import { RoomEventSchema, type RoomEvent } from '@collab/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { pathToFileURL } from 'node:url';
import {
  createSupabaseTokenVerifier,
  type SupabaseTokenVerifier,
} from './auth/verifySupabaseToken.js';
import { loadEnv, type ServerEnv } from './config/env.js';
import {
  createRoomAccessRepository,
  type RoomAccessRepository,
} from './db/roomAccessRepository.js';
import { createSupabaseAdminClient } from './db/supabaseAdmin.js';
import { createSupabaseUserRepository, type UserRepository } from './db/userRepository.js';
import { createInviteStore, inviteRoute, type InviteStore } from './routes/invite.route.js';
import { postersRoute } from './routes/posters.route.js';
import { profileRoute } from './routes/profile.route.js';
import { tokenRoute } from './routes/token.route.js';
import type { ChatSocketOptions } from './sockets/chat.socket.js';
import { attachRoomSocketServer, type RoomSocketOptions } from './sockets/room.socket.js';
import { RoomAccessStore } from './state/roomAccessStore.js';

export const DEFAULT_SERVER_PORT = 3001;

export function parseRoomEvent(payload: unknown): RoomEvent {
  return RoomEventSchema.parse(payload);
}

export interface SupabaseBuildOverrides {
  readonly authVerifier?: SupabaseTokenVerifier | null;
  readonly userRepo?: UserRepository | null;
  readonly roomAccessRepo?: RoomAccessRepository | null;
}

export async function buildServer(
  env: ServerEnv,
  chatOptions?: ChatSocketOptions,
  roomOptions?: Omit<RoomSocketOptions, 'corsOrigins' | 'chat'>,
  inviteOptions?: { readonly now?: () => number; readonly inviteStore?: InviteStore },
  supabaseOverrides?: SupabaseBuildOverrides,
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: env.NODE_ENV !== 'test',
    // WHY (F1.4): Signed HMAC invite tokens (~180–280 chars) exceed Fastify's default 100-char cap.
    routerOptions: {
      maxParamLength: 512,
    },
    // WHY (R1.3): Allow base64-encoded 2 MB raster poster image uploads with headroom.
    bodyLimit: 4 * 1024 * 1024,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, {
    origin: [...env.CORS_ORIGINS],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  app.setErrorHandler((error, _request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      void reply.code(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Request validation failed',
        issues: error.validation.map((issue) => ({
          instancePath: issue.instancePath,
          message: issue.message,
        })),
      });
      return;
    }

    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;

    const safeMessage =
      statusCode >= 500
        ? 'Internal Server Error'
        : error instanceof Error
          ? error.message
          : 'Request Error';

    void reply.code(statusCode).send({
      statusCode,
      error: statusCode >= 500 ? 'Internal Server Error' : 'Bad Request',
      message: safeMessage,
    });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  const supabaseAdmin = createSupabaseAdminClient(env);
  const userRepo =
    supabaseOverrides?.userRepo !== undefined
      ? supabaseOverrides.userRepo
      : supabaseAdmin
        ? createSupabaseUserRepository(supabaseAdmin, {
            ...(roomOptions?.now ? { now: roomOptions.now } : {}),
          })
        : null;
  const roomAccessRepo =
    supabaseOverrides?.roomAccessRepo !== undefined
      ? supabaseOverrides.roomAccessRepo
      : supabaseAdmin
        ? createRoomAccessRepository(supabaseAdmin)
        : null;
  const authVerifier =
    supabaseOverrides?.authVerifier !== undefined
      ? supabaseOverrides.authVerifier
      : supabaseAdmin
        ? createSupabaseTokenVerifier({
            client: supabaseAdmin,
            ...(userRepo ? { isSuspended: (uid) => userRepo.isSuspended(uid) } : {}),
            ...(roomOptions?.now ? { now: roomOptions.now } : {}),
          })
        : null;

  const accessStore =
    roomOptions?.accessStore ??
    new RoomAccessStore(env.LIVEKIT_API_SECRET, {
      ...(roomOptions?.now ? { now: roomOptions.now } : {}),
      ...(roomAccessRepo
        ? {
            persistence: {
              persistCreator: roomAccessRepo.persistCreator,
              persistRoleUpsert: roomAccessRepo.persistRoleUpsert,
              persistRoleDelete: roomAccessRepo.persistRoleDelete,
              persistBan: roomAccessRepo.persistBan,
              persistUnban: roomAccessRepo.persistUnban,
              persistAudit: roomAccessRepo.persistAudit,
            },
          }
        : {}),
    });

  const { privateRoomRelay, disconnectUserEverywhere, applyExternalBlockChange } =
    attachRoomSocketServer(app.server, {
      corsOrigins: env.CORS_ORIGINS,
      accessStore,
      authVerifier,
      userRepo,
      roomAccessRepo,
      ...(chatOptions ? { chat: chatOptions } : {}),
      ...roomOptions,
      privateRooms: {
        ...roomOptions?.privateRooms,
        livekit: {
          url: env.LIVEKIT_URL,
          apiKey: env.LIVEKIT_API_KEY,
          apiSecret: env.LIVEKIT_API_SECRET,
        },
      },
    });

  const inviteStore =
    inviteOptions?.inviteStore ??
    createInviteStore(env.LIVEKIT_API_SECRET, {
      ...(inviteOptions?.now ? { now: inviteOptions.now } : {}),
      onGrantAccess: (roomName, zoneId, userId) => {
        privateRoomRelay.grantInviteAccess(roomName, zoneId, userId);
      },
    });

  await app.register(tokenRoute, { env, accessStore, authVerifier, roomAccessRepo });
  await app.register(inviteRoute, {
    env,
    inviteStore,
    authVerifier,
    // R1.4: Require Creator / `manage_invites` or active private-zone access when a room is live.
    canMintInvite: (roomName, zoneId, createdBy) => {
      if (!accessStore.getCreatorId(roomName)) return true;
      return (
        accessStore.hasPermission(roomName, createdBy, 'manage_invites') ||
        privateRoomRelay.isAuthorizedForZone(roomName, zoneId, createdBy)
      );
    },
  });
  await app.register(postersRoute, { authVerifier });
  await app.register(profileRoute, {
    verifier: authVerifier,
    userRepo,
    onAccountDeleted: async (userId) => {
      await disconnectUserEverywhere(userId);
    },
    onBlockChanged: applyExternalBlockChange,
  });

  return app;
}

async function start(): Promise<void> {
  const env = loadEnv();
  const app = await buildServer(env);
  await app.listen({ host: env.HOST, port: env.PORT });
}

const isDirectExecution =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  start().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
