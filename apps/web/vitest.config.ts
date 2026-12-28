/**
 * @fileoverview Vitest 4.1 configuration for `@collab/web` unit tests.
 * @see Step 3.4 — Vitest unit tests, Playwright E2E, Docker, and GitHub Actions CI
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    globals: false,
  },
});
