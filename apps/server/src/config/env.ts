/**
 * @fileoverview Fail-fast Zod environment validation for `@collab/server`.
 * Ensures required LiveKit credentials, listen port, and explicit CORS origins
 * are valid before the HTTP or Socket.IO server starts listening.
 * @module @collab/server/config/env
 * @see Step 1.3 — Fastify LiveKit token endpoint, Socket.IO relay, and Docker Compose
 */

import { z } from 'zod';

/**
 * Parses a comma-separated list of explicit HTTP(S) CORS origins and rejects
 * wildcard (`*`) entries to enforce strict origin allowlisting.
 */
const CorsOriginsSchema = z
  .string()
  .min(1, 'CORS_ORIGINS must declare at least one explicit origin')
  .transform((raw) =>
    raw
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .url('Each CORS origin must be a valid URL')
          .refine((value) => !value.includes('*'), 'Wildcard CORS origins are not permitted'),
      )
      .min(1, 'CORS_ORIGINS must contain at least one valid origin'),
  );

/**
 * Zod schema defining all runtime configuration variables for the server.
 */
export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CORS_ORIGINS: CorsOriginsSchema,
  LIVEKIT_URL: z.string().url().default('ws://localhost:7880'),
  LIVEKIT_API_KEY: z.string().min(3, 'LIVEKIT_API_KEY must be at least 3 characters'),
  LIVEKIT_API_SECRET: z.string().min(16, 'LIVEKIT_API_SECRET must be at least 16 characters'),
});

/** Inferred validated server environment type. */
export type ServerEnv = z.infer<typeof EnvSchema>;

/**
 * Validates `source` (defaults to `process.env`) and throws immediately with
 * field-level diagnostics if any required variable is missing or invalid.
 * Never logs or prints secret values.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const result = EnvSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('\n');

    throw new Error(`Invalid server environment configuration:\n${details}`);
  }

  return result.data;
}
