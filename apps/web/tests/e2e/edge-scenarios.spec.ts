/**
 * @fileoverview Playwright edge-case acceptance test suite covering:
 * - Rapid zone-boundary crossing without audio/HUD crash or state corruption.
 * - Simultaneous screen shares across multiple nearby peers and PiP switching.
 * - Mid-call microphone switching / mute cycling without disconnecting WebRTC.
 * - Offline-safe reduced-motion & lobby device/avatar preset switching check.
 * @module @collab/web/tests/e2e/edge-scenarios
 * @see Step 4.1 — 20-peer bot load runner and edge-case acceptance scenarios
 */

import { expect, test } from '@playwright/test';

const LIVEKIT_E2E_ENABLED = process.env['E2E_LIVEKIT'] === '1';

test.describe('Collab Office edge-case acceptance scenarios', () => {
  test('switches avatar presets and respects reduced-motion without runtime errors', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      permissions: ['microphone'],
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Join Collab Office' })).toBeVisible();

    for (const label of ['Violet', 'Emerald', 'Amber', 'Sky']) {
      await page.getByRole('button', { name: label }).click();
      await expect(page.getByRole('button', { name: label })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }

    await expect(page.getByTestId('canvas-viewport')).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  });

  test('survives rapid zone-boundary crossings without flicker crashes', async ({ browser }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `edge-zone-${Date.now()}`;
    const ctx = await browser.newContext({ permissions: ['microphone'] });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByLabel('Display Name').fill('Runner');
    await page.getByLabel('Room').fill(roomName);
    await page.getByRole('button', { name: 'Enter Office' }).click();
    await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible({ timeout: 15_000 });

    // Toggle Audio Radius and Telemetry overlays during rapid oscillation.
    await page.getByRole('button', { name: 'Audio Radius' }).click();
    await page.getByRole('button', { name: 'Telemetry' }).click();

    // Move left/up toward Focus Booth A boundary and oscillate rapidly across it.
    await page.keyboard.down('KeyA');
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1100);
    await page.keyboard.up('KeyW');
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.down('KeyD');
      await page.waitForTimeout(140);
      await page.keyboard.up('KeyD');
      await page.keyboard.down('KeyA');
      await page.waitForTimeout(140);
      await page.keyboard.up('KeyA');
    }

    await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();
    expect(errors).toEqual([]);
    await ctx.close();
  });

  test('handles simultaneous screen shares with PiP viewer collapse and switching', async ({
    browser,
  }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `edge-share-${Date.now()}`;
    // Three synthetic peers in the same open-floor region; two share simultaneously.
    const ctxA = await browser.newContext({ permissions: ['microphone'] });
    const ctxB = await browser.newContext({ permissions: ['microphone'] });
    const ctxViewer = await browser.newContext({ permissions: ['microphone'] });
    const [pageA, pageB, viewer] = await Promise.all([
      ctxA.newPage(),
      ctxB.newPage(),
      ctxViewer.newPage(),
    ]);

    await Promise.all([pageA.goto('/'), pageB.goto('/'), viewer.goto('/')]);
    for (const [page, name] of [
      [pageA, 'SharerA'],
      [pageB, 'SharerB'],
      [viewer, 'Viewer'],
    ] as const) {
      await page.getByLabel('Display Name').fill(name);
      await page.getByLabel('Room').fill(roomName);
      await page.getByRole('button', { name: 'Enter Office' }).click();
    }

    await expect(viewer.getByText('2 peers')).toBeVisible({ timeout: 15_000 });
    await pageA.getByRole('button', { name: 'Open share and invite menu' }).click();
    await pageA.getByRole('button', { name: 'Share Screen' }).click();
    await pageB.getByRole('button', { name: 'Open share and invite menu' }).click();
    await pageB.getByRole('button', { name: 'Share Screen' }).click();

    const pip = viewer.getByLabel('Screen share viewer');
    await expect(pip).toBeVisible({ timeout: 15_000 });
    await expect(pip.getByRole('button', { name: 'SharerA' })).toBeVisible();
    await expect(pip.getByRole('button', { name: 'SharerB' })).toBeVisible();

    await pip.getByRole('button', { name: 'SharerB' }).click();
    await pip.getByRole('button', { name: 'Collapse' }).click();
    await expect(pip.getByRole('button', { name: 'Expand' })).toBeVisible();

    await Promise.all([ctxA.close(), ctxB.close(), ctxViewer.close()]);
  });

  test('supports mid-call mic mute cycling without dropping the room session', async ({
    browser,
  }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `edge-mic-${Date.now()}`;
    const ctx = await browser.newContext({ permissions: ['microphone'] });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByLabel('Display Name').fill('MicTester');
    await page.getByLabel('Room').fill(roomName);
    await page.getByRole('button', { name: 'Enter Office' }).click();
    await expect(page.getByRole('button', { name: 'Mute' })).toBeVisible({ timeout: 15_000 });

    for (let i = 0; i < 4; i += 1) {
      await page.getByRole('button', { name: 'Mute' }).click();
      await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible();
      await page.getByRole('button', { name: 'Unmute' }).click();
      await expect(page.getByRole('button', { name: 'Mute' })).toBeVisible();
    }

    await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();
    expect(errors).toEqual([]);
    await ctx.close();
  });
});
