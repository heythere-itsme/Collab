/**
 * @fileoverview Zero-dependency Node static SPA server for the production web
 * container running non-root on `node:26.15.0-alpine`.
 * @see Step 3.4 — Vitest unit tests, Playwright E2E, Docker, and GitHub Actions CI
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env['PORT'] ?? 8080);
const DIST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ogg': 'audio/ogg',
  '.map': 'application/json',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
  const safeRelative = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
  let target = path.join(DIST_DIR, safeRelative === '/' ? 'index.html' : safeRelative);

  if (!target.startsWith(DIST_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(target);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
  fs.createReadStream(target).pipe(res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`@collab/web serving ${DIST_DIR} on http://0.0.0.0:${PORT}`);
});
