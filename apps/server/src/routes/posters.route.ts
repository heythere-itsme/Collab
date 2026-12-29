/**
 * @fileoverview Fastify REST endpoints for validated raster poster image uploads
 * (`POST /api/posters/upload`) and hardened image serving (`GET /api/posters/media/:name`).
 * Enforces magic-byte sniffing (`PNG`, `JPEG`, `WEBP` ONLY), 2 MB cap, random
 * filenames, `image/svg+xml` rejection, and `X-Content-Type-Options: nosniff`.
 * @module @collab/server/routes/posters
 * @see R1.3 — Designated wall posters & information billboards
 */

import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createFastifyAuthGuard, type SupabaseTokenVerifier } from '../auth/verifySupabaseToken.js';

/** Maximum allowed decoded poster image upload size (unit: bytes; 2 MB). */
export const MAX_POSTER_IMAGE_BYTES = 2 * 1024 * 1024;

export interface DetectedImageType {
  readonly mime: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly ext: 'png' | 'jpg' | 'webp';
}

/**
 * Sniffs raw file magic bytes to validate genuine PNG, JPEG, or WebP raster
 * payloads and reject disguised SVG/HTML/script uploads regardless of claimed MIME.
 */
export function sniffRasterImageMagicBytes(buf: Buffer): DetectedImageType | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  // WEBP: "RIFF"...."WEBP"
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

/**
 * Validates optional external poster `imageUrl`, strictly rejecting `svg`,
 * `javascript:`, `data:`, and non-`http(s)` / non-local-poster paths.
 */
export function validateSafePosterImageUrl(raw: string | undefined): string | undefined {
  if (!raw || raw.trim().length === 0) return undefined;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return undefined;
  }
  if (trimmed.startsWith('/api/posters/media/')) {
    return trimmed;
  }
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    if (lower.split('?')[0]?.endsWith('.svg')) {
      return undefined;
    }
    return trimmed;
  }
  return undefined;
}

const UploadPosterImageSchema = z.object({
  base64: z.string().min(1).max(Math.ceil((MAX_POSTER_IMAGE_BYTES * 4) / 3) + 16),
  claimedMime: z.string().optional(),
});

const storedMedia = new Map<string, { readonly buffer: Buffer; readonly mime: DetectedImageType['mime'] }>();

export interface PostersRouteOptions {
  readonly authVerifier?: SupabaseTokenVerifier | null;
}

export const postersRoute: FastifyPluginAsync<PostersRouteOptions> = async (fastify, options) => {
  const server = fastify.withTypeProvider<ZodTypeProvider>();
  const authGuard = createFastifyAuthGuard(options.authVerifier ?? null);

  server.post(
    '/api/posters/upload',
    {
      preHandler: authGuard,
      schema: {
        body: UploadPosterImageSchema,
      },
    },
    async (request, reply) => {
      const { base64, claimedMime } = request.body;
      if (claimedMime && claimedMime.toLowerCase().includes('svg')) {
        return reply.code(400).send({ ok: false, error: 'SVG uploads are prohibited.' });
      }
      // Strip optional data URI prefix strictly for decoding; magic-bytes determine validity.
      const cleanBase64 = base64.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_POSTER_IMAGE_BYTES) {
        return reply.code(413).send({ ok: false, error: 'Image must be between 1 byte and 2 MB.' });
      }
      const detected = sniffRasterImageMagicBytes(buffer);
      if (!detected) {
        return reply.code(400).send({
          ok: false,
          error: 'Only valid PNG, JPEG, or WebP raster images are accepted.',
        });
      }
      const filename = `${randomUUID()}.${detected.ext}`;
      storedMedia.set(filename, { buffer, mime: detected.mime });
      return { ok: true, imageUrl: `/api/posters/media/${filename}`, mime: detected.mime };
    },
  );

  server.get('/api/posters/media/:name', async (request, reply) => {
    const { name } = request.params as { name: string };
    if (!/^[a-f0-9-]+\.(png|jpg|webp)$/.test(name)) {
      return reply.code(400).send({ error: 'Invalid media identifier' });
    }
    const entry = storedMedia.get(name);
    if (!entry) {
      return reply.code(404).send({ error: 'Poster image not found' });
    }
    void reply
      .header('Content-Type', entry.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `inline; filename="${name}"`)
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(entry.buffer);
  });
};
