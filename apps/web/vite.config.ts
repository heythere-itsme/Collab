/**
 * @fileoverview Vite 6 configuration for the `@collab/web` React 19 application.
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
