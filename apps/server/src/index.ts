/**
 * @fileoverview Entrypoint for the `@collab/server` Fastify 5 + Socket.IO server.
 * Wires fail-fast env validation, explicit CORS allowlisting, Zod type provider,
 * LiveKit token minting, signed deep-link invite routes (F1.4), private-room
 * ACLs (F1.2), and multi-channel tagged chat (F1.3).
 * @module @collab/server
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 * @see F1.2–F1.4 — Private rooms, multi-channel chat, signed deep-link invites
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
import { loadEnv, type ServerEnv } from './config/env.js';
import { createInviteStore, inviteRoute, type InviteStore } from './routes/invite.route.js';
import { tokenRoute } from './routes/token.route.js';
import type { ChatSocketOptions } from './sockets/chat.socket.js';
import { attachRoomSocketServer, type RoomSocketOptions } from './sockets/room.socket.js';

/** Default HTTP/WebSocket listen port for local development (unit: TCP port number). */
export const DEFAULT_SERVER_PORT = 3001;

/**
 * Validates an incoming raw payload against the shared `RoomEventSchema`.
 */
export function parseRoomEvent(payload: unknown): RoomEvent {
  return RoomEventSchema.parse(payload);
}

/**
 * Builds and configures the Fastify server instance without immediately listening,
 * enabling clean integration tests via `app.inject()` or `app.listen()`.
 */
export async function buildServer(
  env: ServerEnv,
  chatOptions?: ChatSocketOptions,
  roomOptions?: Omit<RoomSocketOptions, 'corsOrigins' | 'chat'>,
  inviteOptions?: { readonly now?: () => number; readonly inviteStore?: InviteStore },
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: env.NODE_ENV !== 'test',
    // WHY (F1.4): Signed HMAC invite tokens (base64url payload + SHA-256 tag)
    // are ~180–280 chars, exceeding Fastify's default 100-char route param cap.
    routerOptions: {
      maxParamLength: 512,
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Enforce explicit CORS origin allowlist (no wildcard `*`).
  await app.register(cors, {
    origin: [...env.CORS_ORIGINS],
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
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

  const { privateRoomRelay } = attachRoomSocketServer(app.server, {
    corsOrigins: env.CORS_ORIGINS,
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

  await app.register(tokenRoute, { env });
  await app.register(inviteRoute, { env, inviteStore });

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
