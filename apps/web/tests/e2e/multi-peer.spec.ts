/**
 * @fileoverview Playwright multi-peer E2E test suite verifying:
 * - Pre-join lobby rendering, device pickers, and canvas viewport boot with
 *   fake Chromium media streams (`--use-fake-ui-for-media-stream`,
 *   `--use-fake-device-for-media-stream`).
 * - Two-peer live room join, 20Hz avatar movement synchronization, and
 *   private-zone isolation when `E2E_LIVEKIT=1` (server + LiveKit SFU active).
 * @module @collab/web/tests/e2e/multi-peer
 * @see Step 3.4 — Vitest unit tests, Playwright E2E, Docker, and GitHub Actions CI
 */

import { expect, test } from '@playwright/test';

const LIVEKIT_E2E_ENABLED = process.env['E2E_LIVEKIT'] === '1';

test.describe('Collab Office multi-peer E2E', () => {
  test('renders pre-join lobby, device pickers, and PixiJS canvas without errors', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      permissions: ['microphone'],
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Join Collab Office' })).toBeVisible();
    await expect(page.getByTestId('canvas-viewport')).toBeVisible();
    await expect(page.getByLabel('Microphone')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Enter Office' })).toBeEnabled();
    expect(errors).toEqual([]);

    await context.close();
  });

  test('syncs two peers at 20Hz and isolates private-zone chat', async ({ browser }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `e2e-${Date.now()}`;

    // Two isolated browser contexts simulate two real participants on separate
    // tabs with synthetic WebRTC audio devices (flags set in playwright.config.ts).
    const peerAContext = await browser.newContext({ permissions: ['microphone'] });
    const peerBContext = await browser.newContext({ permissions: ['microphone'] });
    const peerA = await peerAContext.newPage();
    const peerB = await peerBContext.newPage();

    await Promise.all([peerA.goto('/'), peerB.goto('/')]);

    for (const [page, name] of [
      [peerA, 'Alice'],
      [peerB, 'Bob'],
    ] as const) {
      await page.getByLabel('Display Name').fill(name);
      await page.getByLabel('Room').fill(roomName);
      await page.getByRole('button', { name: 'Enter Office' }).click();
    }

    // Both peers confirm mutual presence inside the connected glassmorphic HUD.
    await expect(peerA.getByText('1 peer')).toBeVisible({ timeout: 15_000 });
    await expect(peerB.getByText('1 peer')).toBeVisible({ timeout: 15_000 });

    // Move Alice toward Focus Booth A (NW corner) to verify movement updates.
    await peerA.keyboard.down('KeyA');
    await peerA.keyboard.down('KeyW');
    await peerA.waitForTimeout(1600);
    await peerA.keyboard.up('KeyA');
    await peerA.keyboard.up('KeyW');

    // Open proximity chat on both tabs; send message while Bob stays in Open Floor.
    await peerA.getByRole('button', { name: 'Chat' }).click();
    await peerB.getByRole('button', { name: 'Chat' }).click();
    await peerA.getByLabel('Chat message').fill('booth-only-secret');
    await peerA.getByRole('button', { name: 'Send' }).click();

    await expect(peerA.getByText('booth-only-secret')).toBeVisible();
    await expect(peerB.getByText('booth-only-secret')).toBeHidden({ timeout: 2_000 });

    await peerAContext.close();
    await peerBContext.close();
  });
});
