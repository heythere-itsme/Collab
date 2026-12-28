/**
 * @fileoverview Entrypoint for the `@collab/server` Fastify 5 + Socket.IO server.
 * Wires fail-fast env validation, explicit CORS allowlisting, Zod type provider,
 * the `POST /api/token` LiveKit route, and the Socket.IO room relay.
 * @module @collab/server
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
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
import { tokenRoute } from './routes/token.route.js';
import { attachRoomSocketServer, type RoomSocketOptions } from './sockets/room.socket.js';
import type { ChatSocketOptions } from './sockets/chat.socket.js';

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
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: env.NODE_ENV !== 'test',
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Enforce explicit CORS origin allowlist (no wildcard `*`).
  await app.register(cors, {
    origin: [...env.CORS_ORIGINS],
    methods: ['GET', 'POST', 'OPTIONS'],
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

    // Never leak internal details or secrets on 5xx responses.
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

  await app.register(tokenRoute, { env });

  attachRoomSocketServer(app.server, {
    corsOrigins: env.CORS_ORIGINS,
    ...(chatOptions ? { chat: chatOptions } : {}),
    ...roomOptions,
  });

  return app;
}

/**
 * Starts the HTTP/WebSocket server using validated `process.env` settings.
 */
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
