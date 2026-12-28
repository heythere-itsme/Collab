/**
 * @fileoverview Vitest unit tests verifying R1.3 poster security & parsing:
 * - Magic-byte sniffing allows PNG/JPEG/WebP and rejects SVG/HTML payloads.
 * - Image URL validator blocks `javascript:`, `data:`, and `.svg` URLs.
 * - `TiledMapParser` extracts the new `billboard_slots` layer cleanly.
 * @module @collab/web/tests/unit/posters
 * @see R1.3 — Designated wall posters & information billboards
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_POSTER_IMAGE_BYTES,
  sniffRasterImageMagicBytes,
  validateSafePosterImageUrl,
} from '../../../server/src/routes/posters.route';
import { parseTiledMap } from '../../src/engine/physics/TiledMapParser';

describe('Poster upload & URL security (R1.3)', () => {
  it('accepts valid PNG/JPEG/WebP magic bytes and rejects SVG/HTML/script buffers', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const webp = Buffer.from('RIFFxxxxWEBP');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

    expect(sniffRasterImageMagicBytes(png)).toEqual({ mime: 'image/png', ext: 'png' });
    expect(sniffRasterImageMagicBytes(jpg)).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(sniffRasterImageMagicBytes(webp)).toEqual({ mime: 'image/webp', ext: 'webp' });
    expect(sniffRasterImageMagicBytes(svg)).toBeNull();
    expect(MAX_POSTER_IMAGE_BYTES).toBe(2 * 1024 * 1024);
  });

  it('rejects javascript:, data:, and .svg image URLs', () => {
    expect(validateSafePosterImageUrl('javascript:alert(1)')).toBeUndefined();
    expect(validateSafePosterImageUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeUndefined();
    expect(validateSafePosterImageUrl('https://cdn.example.com/evil.svg')).toBeUndefined();
    expect(validateSafePosterImageUrl('https://cdn.example.com/poster.png')).toBe(
      'https://cdn.example.com/poster.png',
    );
    expect(validateSafePosterImageUrl('/api/posters/media/abc-123.png')).toBe(
      '/api/posters/media/abc-123.png',
    );
  });

  it('parses all billboard_slots from the 80x56 office-floorplan.json', () => {
    const mapPath = path.resolve(process.cwd(), 'public/assets/maps/office-floorplan.json');
    const map = parseTiledMap(JSON.parse(fs.readFileSync(mapPath, 'utf8')));
    expect(map.billboardSlots.length).toBeGreaterThanOrEqual(7);
    expect(map.billboardSlots.some((s) => s.slotId === 'atrium-noticeboard')).toBe(true);
    expect(map.billboardSlots.some((s) => s.slotId === 'cafeteria-menu-board')).toBe(true);
    expect(map.billboardSlots.some((s) => s.slotId === 'video-lobby-screen')).toBe(true);
  });
});
