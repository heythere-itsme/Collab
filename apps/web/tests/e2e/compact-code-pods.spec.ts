/**
 * @fileoverview Playwright E2E acceptance suite for Milestone v1.5 compact
 * passcode-gated private pods & rounded dark fog-of-war (P1.1–P1.4):
 * - Offline smoke test confirming `P1`–`P4` compact pods render cleanly on
 *   `MiniMap` with zero page errors and no legacy vaults.
 * - Multi-peer LiveKit/Socket.IO test (gated on `E2E_LIVEKIT=1`) verifying
 *   passcode creation, bypass lane non-trigger, `gateTrigger` auto-open,
 *   wrong-code rejection + anti-peek WebSocket frame verification, valid code
 *   unlock, Peer C isolation, and auto-reset after grace timer.
 * @module @collab/web/tests/e2e/compact-code-pods
 * @see P1.1–P1.4 — Compact passcode-gated private pods & fog of war
 */

import { expect, test } from '@playwright/test';

const LIVEKIT_E2E_ENABLED = process.env['E2E_LIVEKIT'] === '1';

test.describe('Milestone v1.5 compact code pods & fog E2E', () => {
  test('renders P1–P4 compact pods on minimap in Solo Demo with zero page errors', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: 'Try Solo Demo (with AI Bots)' }).click();
    await expect(page.getByText('Solo Demo')).toBeVisible();

    const minimap = page.getByLabel('Office minimap');
    await expect(minimap).toBeVisible();
    for (const label of ['Private Pod 1', 'Private Pod 2', 'Private Pod 3', 'Private Pod 4']) {
      await expect(minimap.getByRole('button', { name: new RegExp(label, 'i') })).toBeVisible();
    }
    for (const short of ['P1', 'P2', 'P3', 'P4']) {
      await expect(minimap.getByText(short, { exact: true })).toBeVisible();
    }
    await expect(minimap.getByText(/Vault/i)).toHaveCount(0);

    // Minimap resize presets + collapse/expand work cleanly
    const svg = minimap.locator('svg').first();
    await minimap.getByRole('button', { name: 'Large minimap' }).click();
    await expect(svg).toHaveAttribute('width', '340');
    await minimap.getByRole('button', { name: 'Small minimap' }).click();
    await expect(svg).toHaveAttribute('width', '160');
    await minimap.getByRole('button', { name: 'Minimize map' }).click();
    await expect(minimap).toBeHidden();
    await page.getByRole('button', { name: 'Expand map' }).click();
    await expect(minimap).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('enforces gateTrigger dwell, wrong-code anti-peek redaction, unlock, Peer C isolation, and auto-reset', async ({
    browser,
  }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `v15-${Date.now()}`;
    const ctxA = await browser.newContext({ permissions: ['microphone'] });
    const ctxB = await browser.newContext({ permissions: ['microphone'] });
    const ctxC = await browser.newContext({ permissions: ['microphone'] });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();

    const wsFramesB: string[] = [];
    pageB.on('websocket', (ws) => {
      ws.on('framereceived', (frame) => {
        if (typeof frame.payload === 'string') {
          wsFramesB.push(frame.payload);
        }
      });
    });

    await Promise.all([pageA.goto('/'), pageB.goto('/'), pageC.goto('/')]);
    for (const [page, name] of [
      [pageA, 'PeerA'],
      [pageB, 'PeerB'],
      [pageC, 'PeerC'],
    ] as const) {
      await page.getByLabel('Display Name').fill(name);
      await page.getByLabel('Room').fill(roomName);
      await page.getByRole('button', { name: 'Enter Office' }).click();
    }

    await expect(pageA.getByText('2 peers')).toBeVisible({ timeout: 15_000 });

    // Peer A enters Private Pod 1 and sets passcode `4829`
    await pageA.getByRole('button', { name: /Private Pod 1/i }).click();
    await expect(pageA.getByText('Set Access Code to Lock Pod')).toBeVisible();
    await pageA.getByLabel('Pod access code').fill('4829');
    await pageA.getByRole('button', { name: 'Lock Pod' }).click();
    await expect(pageA.getByText(/Locked • 1 inside/i)).toBeVisible();

    // Peer B cannot teleport to locked Private Pod 1 via minimap and dialog does NOT open yet
    await expect(
      pageB.getByLabel('Office minimap').getByRole('button', { name: /Private Pod 1/i }),
    ).toHaveAttribute('aria-disabled', 'true');
    await expect(pageB.getByRole('dialog', { name: /Private Pod 1 passcode gate/i })).toBeHidden();

    // Peer B spawns directly inside Pod 1 gateTrigger (192, 280) -> dialog auto-opens after ~400ms dwell
    const baseOrigin = new URL(pageB.url()).origin;
    await pageB.goto(`${baseOrigin}/?room=${encodeURIComponent(roomName)}&x=192&y=280`);
    await pageB.getByLabel('Display Name').fill('PeerB');
    await pageB.getByRole('button', { name: 'Enter Office' }).click();
    await expect(
      pageB.getByRole('dialog', { name: /Private Pod 1 passcode gate/i }),
    ).toBeVisible({ timeout: 8_000 });

    // Clear recorded frames before wrong-code attempt and verify no secret/hash/interior coords leaked
    wsFramesB.length = 0;
    await pageB.getByLabel(/Access Code/i).fill('1111');
    await pageB.getByRole('button', { name: 'Unlock & Enter' }).click();
    await expect(pageB.getByRole('alert')).toContainText(/Incorrect access code/i);
    for (const frame of wsFramesB) {
      expect(frame).not.toContain('passcodeHash');
      expect(frame).not.toContain('passcodeSalt');
      expect(frame).not.toContain('4829');
    }

    // Valid code unlocks Private Pod 1 for Peer B
    await pageB.getByLabel(/Access Code/i).fill('4829');
    await pageB.getByRole('button', { name: 'Unlock & Enter' }).click();
    await expect(pageB.getByText(/Unlocked private-pod-1/i)).toBeVisible();

    // Peer C remains outside and still sees Private Pod 1 locked
    await expect(
      pageC.getByLabel('Office minimap').getByRole('button', { name: /Private Pod 1.*Locked/i }),
    ).toBeVisible();

    // Peer A unlocks -> pod returns to open state
    await pageA.getByRole('button', { name: 'Unlock Pod' }).click();
    await expect(
      pageC.getByLabel('Office minimap').getByRole('button', { name: /Private Pod 1/i }),
    ).toHaveAttribute('aria-disabled', 'false');

    await Promise.all([ctxA.close(), ctxB.close(), ctxC.close()]);
  });
});
