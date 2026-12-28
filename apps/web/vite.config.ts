/**
 * @fileoverview Vite 6 configuration for the `@collab/web` React 19 application
 * with Tailwind CSS v4 integration.
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see Step 2.5 — LiveKit screen sharing and server-enforced proximity chat
 */

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
