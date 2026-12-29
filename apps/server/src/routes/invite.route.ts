/**
 * @fileoverview Fastify route plugin minting, validating, redeeming, and
 * revoking HMAC-SHA256 signed deep-link invite tokens (`POST /api/invites`,
 * `GET /api/invites/:token/validate`, `POST /api/invites/:token/redeem`,
 * `DELETE /api/invites/:token`). Never trusts raw unsigned `?private=true`.
 * @module @collab/server/routes/invite
 * @see F1.4 — Unified Share button & deep-link invites
 */

import {
  CreateInviteLinkRequestSchema,
  CreateInviteLinkResponseSchema,
  normalizeZoneId,
  ValidateInviteResponseSchema,
} from '@collab/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { createFastifyAuthGuard, type SupabaseTokenVerifier } from '../auth/verifySupabaseToken.js';
import type { ServerEnv } from '../config/env.js';

interface StoredInviteRecord {
  readonly id: string;
  readonly token: string;
  readonly roomName: string;
  readonly zoneId: string;
  readonly createdBy: string;
  readonly expiresAt: number;
  readonly maxUses: number | null;
  usedCount: number;
  revoked: boolean;
}

export interface InviteStore {
  readonly create: (params: {
    roomName: string;
    zoneId: string;
    createdBy: string;
    expiresInSeconds: number;
    maxUses?: number | undefined;
  }) => {
    token: string;
    roomName: string;
    zoneId: string;
    invitePath: string;
    expiresAt: number;
    maxUses: number | null;
  };
  readonly validate: (
    token: string,
    expectedRoom?: string,
    expectedZone?: string,
  ) => {
    valid: boolean;
    roomName?: string;
    zoneId?: string;
    expiresAt?: number;
    remainingUses?: number | null;
    reason?: string;
  };
  readonly redeem: (
    token: string,
    userId: string,
    expectedRoom?: string,
    expectedZone?: string,
  ) => {
    valid: boolean;
    roomName?: string;
    zoneId?: string;
    reason?: string;
  };
  readonly revoke: (token: string) => boolean;
}

function signPayload(payloadB64: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Creates an HMAC-SHA256 signed invite store with expiry, revocation, and
 * optional single-use/max-use tracking.
 */
export function createInviteStore(
  secret: string,
  options: {
    readonly now?: () => number;
    readonly onGrantAccess?: (roomName: string, zoneId: string, userId: string) => void;
  } = {},
): InviteStore {
  const now = options.now ?? (() => Date.now());
  const records = new Map<string, StoredInviteRecord>();

  const verifyInternal = (
    token: string,
    expectedRoom?: string,
    expectedZone?: string,
  ): { ok: true; record: StoredInviteRecord } | { ok: false; reason: string } => {
    const parts = token.split('.');
    if (parts.length !== 2) {
      return { ok: false, reason: 'Malformed invite token.' };
    }
    const [payloadB64, signature] = parts;
    if (!payloadB64 || !signature) {
      return { ok: false, reason: 'Malformed invite token.' };
    }

    // WHY: Constant-time HMAC verification ensures forged or tampered tokens
    // (such as guessed IDs or raw `?private=true` flags) are always rejected.
    const expectedSig = signPayload(payloadB64, secret);
    if (!safeEqual(signature, expectedSig)) {
      return { ok: false, reason: 'Invalid invite signature.' };
    }

    const record = records.get(token);
    if (!record || record.revoked) {
      return { ok: false, reason: 'Invite expired or revoked.' };
    }
    if (now() >= record.expiresAt) {
      return { ok: false, reason: 'Invite expired or revoked.' };
    }
    if (record.maxUses !== null && record.usedCount >= record.maxUses) {
      return { ok: false, reason: 'Invite has reached its usage limit.' };
    }
    if (expectedRoom && record.roomName !== expectedRoom) {
      return { ok: false, reason: 'Invite does not match this room.' };
    }
    if (expectedZone && normalizeZoneId(record.zoneId) !== normalizeZoneId(expectedZone)) {
      return { ok: false, reason: 'Invite does not match this private zone.' };
    }

    return { ok: true, record };
  };

  return {
    create: ({ roomName, zoneId, createdBy, expiresInSeconds, maxUses }) => {
      const id = randomUUID();
      const expiresAt = now() + expiresInSeconds * 1000;
      const payloadB64 = Buffer.from(
        JSON.stringify({ id, r: roomName, z: zoneId, e: expiresAt }),
        'utf8',
      ).toString('base64url');
      const token = `${payloadB64}.${signPayload(payloadB64, secret)}`;

      const record: StoredInviteRecord = {
        id,
        token,
        roomName,
        zoneId,
        createdBy,
        expiresAt,
        maxUses: maxUses ?? null,
        usedCount: 0,
        revoked: false,
      };
      records.set(token, record);

      const invitePath = `/?room=${encodeURIComponent(roomName)}&zone=${encodeURIComponent(zoneId)}&invite=${encodeURIComponent(token)}`;
      return {
        token,
        roomName,
        zoneId,
        invitePath,
        expiresAt,
        maxUses: record.maxUses,
      };
    },
    validate: (token, expectedRoom, expectedZone) => {
      const check = verifyInternal(token, expectedRoom, expectedZone);
      if (!check.ok) {
        return { valid: false, reason: check.reason };
      }
      const { record } = check;
      return {
        valid: true,
        roomName: record.roomName,
        zoneId: record.zoneId,
        expiresAt: record.expiresAt,
        remainingUses:
          record.maxUses !== null ? Math.max(0, record.maxUses - record.usedCount) : null,
      };
    },
    redeem: (token, userId, expectedRoom, expectedZone) => {
      const check = verifyInternal(token, expectedRoom, expectedZone);
      if (!check.ok) {
        return { valid: false, reason: check.reason };
      }
      check.record.usedCount += 1;
      options.onGrantAccess?.(check.record.roomName, check.record.zoneId, userId);
      return {
        valid: true,
        roomName: check.record.roomName,
        zoneId: check.record.zoneId,
      };
    },
    revoke: (token) => {
      const record = records.get(token);
      if (!record) {
        return false;
      }
      record.revoked = true;
      return true;
    },
  };
}

export interface InviteRouteOptions {
  readonly env: Pick<ServerEnv, 'LIVEKIT_API_SECRET'>;
  readonly inviteStore?: InviteStore;
  readonly authVerifier?: SupabaseTokenVerifier | null;
  readonly canMintInvite?: (roomName: string, zoneId: string, createdBy: string) => boolean;
}

const TokenParamsSchema = z.object({
  token: z.string().min(1),
});

const ValidateQuerySchema = z.object({
  room: z.string().optional(),
  zone: z.string().optional(),
});

const RedeemBodySchema = z.object({
  userId: z.string().trim().min(1).max(64),
  roomName: z.string().optional(),
  zoneId: z.string().optional(),
});

/**
 * Registers signed invite-link endpoints on Fastify.
 */
export const inviteRoute: FastifyPluginAsync<InviteRouteOptions> = async (fastify, options) => {
  const server = fastify.withTypeProvider<ZodTypeProvider>();
  const store = options.inviteStore ?? createInviteStore(options.env.LIVEKIT_API_SECRET);
  const authGuard = createFastifyAuthGuard(options.authVerifier ?? null);

  server.post(
    '/api/invites',
    {
      preHandler: authGuard,
      schema: {
        body: CreateInviteLinkRequestSchema,
        response: {
          200: CreateInviteLinkResponseSchema,
          401: z.object({
            statusCode: z.number(),
            error: z.string(),
            message: z.string(),
          }),
          403: z.union([
            z.object({ ok: z.literal(false), error: z.string() }),
            z.object({
              statusCode: z.number(),
              error: z.string(),
              message: z.string(),
            }),
          ]),
        },
      },
    },
    async (request, reply) => {
      const { roomName, zoneId, expiresInSeconds, maxUses } = request.body;
      // WHY (DB1.4): Use verified JWT `userId` as invite creator when auth is active.
      const createdBy = request.supabaseAuth?.userId ?? request.body.createdBy;
      if (options.canMintInvite && !options.canMintInvite(roomName, zoneId, createdBy)) {
        return reply.code(403).send({ ok: false, error: 'Missing manage_invites permission.' });
      }
      return store.create({
        roomName,
        zoneId,
        createdBy,
        expiresInSeconds,
        maxUses,
      });
    },
  );

  server.get(
    '/api/invites/:token/validate',
    {
      schema: {
        params: TokenParamsSchema,
        querystring: ValidateQuerySchema,
        response: {
          200: ValidateInviteResponseSchema,
        },
      },
    },
    async (request) => {
      return store.validate(request.params.token, request.query.room, request.query.zone);
    },
  );

  server.post(
    '/api/invites/:token/redeem',
    {
      preHandler: authGuard,
      schema: {
        params: TokenParamsSchema,
        body: RedeemBodySchema,
      },
    },
    async (request, reply) => {
      const userId = request.supabaseAuth?.userId ?? request.body.userId;
      const result = store.redeem(
        request.params.token,
        userId,
        request.body.roomName,
        request.body.zoneId,
      );
      if (!result.valid) {
        return reply.code(410).send({ ok: false, error: result.reason ?? 'Invite expired or revoked.' });
      }
      return { ok: true, roomName: result.roomName, zoneId: result.zoneId };
    },
  );

  server.delete(
    '/api/invites/:token',
    {
      preHandler: authGuard,
      schema: {
        params: TokenParamsSchema,
      },
    },
    async (request, reply) => {
      const revoked = store.revoke(request.params.token);
      if (!revoked) {
        return reply.code(404).send({ ok: false, error: 'Invite not found.' });
      }
      return { ok: true };
    },
  );
};
