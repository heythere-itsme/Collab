/**
 * @fileoverview Supabase JWT verification middleware for Fastify HTTP routes and
 * Socket.IO handshakes. Enforces short-TTL verification caching, dynamic
 * suspension checks against `public.user_private.is_suspended`, and binds the
 * verified `userId` onto request/socket context so client-supplied IDs or roles
 * are never trusted.
 * @module @collab/server/auth/verifySupabaseToken
 * @see DB1.4 — Backend Supabase client, JWT auth middleware & store adapter
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import type { Socket } from 'socket.io';
import type { SupabaseAdminClient } from '../db/supabaseAdmin.js';

/** Verified identity extracted from a valid Supabase JWT. */
export interface VerifiedAuthContext {
  readonly userId: string;
  readonly email: string | null;
  readonly isGuest: boolean;
  readonly accessToken: string;
}

export type AuthVerifyResult =
  | { readonly ok: true; readonly context: VerifiedAuthContext }
  | { readonly ok: false; readonly statusCode: 401 | 403; readonly error: string };

export interface SupabaseTokenVerifier {
  readonly verifyToken: (token: string | undefined) => Promise<AuthVerifyResult>;
  readonly invalidateUser: (userId: string) => void;
  readonly clearCache: () => void;
}

export interface TokenVerifierOptions {
  readonly client: SupabaseAdminClient | null;
  readonly isSuspended?: (userId: string) => Promise<boolean>;
  readonly customVerify?: (token: string) => Promise<
    | { ok: true; userId: string; email: string | null; isGuest: boolean }
    | { ok: false; error: string }
  >;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

const DEFAULT_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 5_000;

declare module 'fastify' {
  interface FastifyRequest {
    supabaseAuth?: VerifiedAuthContext;
  }
}

/** Extracts a raw Bearer JWT from an HTTP `Authorization` header. */
export function extractBearerToken(headerValue: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : undefined;
}

function hashJwtForCache(token: string): string {
  // WHY (DB1.4): Never store raw bearer JWTs as Map keys in case of heap dumps or logs.
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Creates a reusable JWT verifier with short-TTL positive caching and live
 * `is_suspended` enforcement.
 */
export function createSupabaseTokenVerifier(options: TokenVerifierOptions): SupabaseTokenVerifier {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const cache = new Map<
    string,
    { readonly context: VerifiedAuthContext; readonly expiresAt: number }
  >();

  const pruneCache = (ts: number): void => {
    if (cache.size < MAX_CACHE_ENTRIES) return;
    for (const [key, entry] of cache) {
      if (ts >= entry.expiresAt) {
        cache.delete(key);
      }
    }
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
  };

  const verifyToken = async (rawToken: string | undefined): Promise<AuthVerifyResult> => {
    if (!rawToken || rawToken.trim().length === 0) {
      return { ok: false, statusCode: 401, error: 'Missing authentication token.' };
    }
    const token = rawToken.trim();
    if (token.split('.').length !== 3) {
      return { ok: false, statusCode: 401, error: 'Malformed authentication token.' };
    }

    const ts = now();
    const cacheKey = hashJwtForCache(token);
    const cached = cache.get(cacheKey);

    let verified: Omit<VerifiedAuthContext, 'accessToken'>;
    if (cached && ts < cached.expiresAt) {
      verified = {
        userId: cached.context.userId,
        email: cached.context.email,
        isGuest: cached.context.isGuest,
      };
    } else if (options.customVerify) {
      const res = await options.customVerify(token);
      if (!res.ok) {
        return { ok: false, statusCode: 401, error: res.error };
      }
      verified = { userId: res.userId, email: res.email, isGuest: res.isGuest };
    } else if (options.client) {
      const { data, error } = await options.client.auth.getUser(token);
      if (error || !data.user) {
        return { ok: false, statusCode: 401, error: 'Invalid or expired authentication token.' };
      }
      verified = {
        userId: data.user.id,
        email: data.user.email ?? null,
        isGuest: Boolean(data.user.is_anonymous),
      };
    } else {
      return { ok: false, statusCode: 401, error: 'Authentication service is unavailable.' };
    }

    // WHY (DB1.4): Suspension is checked on every request/handshake (even on cache
    // hit) so suspended accounts lose access immediately without waiting for JWT TTL.
    if (options.isSuspended) {
      const suspended = await options.isSuspended(verified.userId);
      if (suspended) {
        cache.delete(cacheKey);
        return { ok: false, statusCode: 403, error: 'Account is suspended.' };
      }
    }

    const context: VerifiedAuthContext = { ...verified, accessToken: token };
    if (!cached || ts >= cached.expiresAt) {
      pruneCache(ts);
      cache.set(cacheKey, { context, expiresAt: ts + cacheTtlMs });
    }
    return { ok: true, context };
  };

  const invalidateUser = (userId: string): void => {
    for (const [key, entry] of cache) {
      if (entry.context.userId === userId) {
        cache.delete(key);
      }
    }
  };

  return {
    verifyToken,
    invalidateUser,
    clearCache: () => cache.clear(),
  };
}

/**
 * Builds a Fastify `preHandler` enforcing a valid Supabase JWT when `verifier`
 * is active (no-op when `SUPABASE_ENABLED=false` and no verifier is passed).
 */
export function createFastifyAuthGuard(verifier: SupabaseTokenVerifier | null) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!verifier) return;
    const token = extractBearerToken(request.headers.authorization);
    const result = await verifier.verifyToken(token);
    if (!result.ok) {
      await reply.code(result.statusCode).send({
        statusCode: result.statusCode,
        error: result.statusCode === 401 ? 'Unauthorized' : 'Forbidden',
        message: result.error,
      });
      return;
    }
    request.supabaseAuth = result.context;
  };
}

/**
 * Builds a Socket.IO handshake middleware reading `socket.handshake.auth.accessToken`
 * (or fallback `Authorization: Bearer ...` header) and attaching verified identity
 * onto `socket.data.auth`.
 */
export function createSocketAuthMiddleware(verifier: SupabaseTokenVerifier) {
  return async (socket: Socket, next: (err?: Error) => void): Promise<void> => {
    try {
      const authPayload = socket.handshake.auth as { accessToken?: unknown } | undefined;
      const token =
        typeof authPayload?.accessToken === 'string' && authPayload.accessToken.trim().length > 0
          ? authPayload.accessToken
          : extractBearerToken(socket.handshake.headers.authorization);

      const result = await verifier.verifyToken(token);
      if (!result.ok) {
        next(new Error(result.statusCode === 403 ? 'ACCOUNT_SUSPENDED' : 'UNAUTHORIZED'));
        return;
      }

      socket.data.auth = result.context;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  };
}
