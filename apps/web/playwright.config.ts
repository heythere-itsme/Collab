/**
 * @fileoverview Playwright multi-peer E2E configuration launching Chromium with
 * fake media stream flags so WebRTC audio/mic prompts run headless without
 * hardware microphones or interactive browser dialogs.
 * @see Step 3.4 — Vitest unit tests, Playwright E2E, Docker, and GitHub Actions CI
 */

import { defineConfig, devices } from '@playwright/test';

const WEB_BASE_URL = process.env['E2E_WEB_URL'] ?? 'http://127.0.0.1:5173';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  reporter: process.env['CI'] ? 'github' : 'list',
  timeout: 45_000,
  use: {
    baseURL: WEB_BASE_URL,
    trace: 'on-first-retry',
    // Fake media stream flags enable automated WebRTC mic/audio verification in CI:
    // - --use-fake-ui-for-media-stream: auto-grants getUserMedia permission dialogs.
    // - --use-fake-device-for-media-stream: supplies synthetic audio/video devices.
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: process.env['E2E_WEB_URL']
    ? undefined
    : {
        command: 'pnpm dev',
        url: WEB_BASE_URL,
        reuseExistingServer: !process.env['CI'],
        timeout: 30_000,
      },
});
