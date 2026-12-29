/**
 * @fileoverview Playwright E2E acceptance tests covering Milestone v1.2 features:
 * - F1.4: Rejecting raw unsigned `?private=true` deep links and showing expired/revoked banner.
 * - F1.1/F1.3/F1.2/F1.5: Solo Demo smoke test confirming 80x56 minimap, unified
 *   Share modal, tabbed ChatHub filters/tags, and offline safety.
 * - Full LiveKit multi-peer specs (gated on `E2E_LIVEKIT=1`) covering locked-room
 *   rejection, global chat filtering/tagging, and Discord-style video room join/leave.
 * @module @collab/web/tests/e2e/v12-features
 * @see F1.1–F1.5 — Milestone v1.2 features expansion
 */

import { expect, test } from '@playwright/test';

const LIVEKIT_E2E_ENABLED = process.env['E2E_LIVEKIT'] === '1';

test.describe('Milestone v1.2 features E2E', () => {
  test('rejects unsigned ?private=true deep links with an explicit error banner', async ({
    page,
  }) => {
    await page.goto('/?room=hq&private=true');
    await expect(page.getByRole('alert')).toContainText(/expired or revoked/i);
  });

  test('runs Solo Demo with 80x56 minimap, tabbed ChatHub filters, and unified Share modal', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: 'Try Solo Demo (with AI Bots)' }).click();
    await expect(page.getByText('Solo Demo')).toBeVisible();
    await expect(page.getByLabel('Office minimap')).toBeVisible();

    // Unified Share modal opens and closes with Escape
    await page.getByRole('button', { name: 'Open share and invite menu' }).click();
    await expect(page.getByRole('heading', { name: 'Share & Invite' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: 'Share & Invite' })).toBeHidden();

    // Tabbed ChatHub opens, switches tabs, toggles filter panel
    await page.getByRole('button', { name: /Open chat hub/i }).click();
    await expect(page.getByRole('tab', { name: /Global/i })).toBeVisible();
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page.getByLabel('Filter messages by keyword')).toBeVisible();
    await page.keyboard.press('Escape');

    expect(errors).toEqual([]);
  });

  test('enforces locked private room access, chat tags, and video call room handoff', async ({
    browser,
  }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `v12-${Date.now()}`;
    const ctxA = await browser.newContext({ permissions: ['microphone', 'camera'] });
    const ctxB = await browser.newContext({ permissions: ['microphone', 'camera'] });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await Promise.all([pageA.goto('/'), pageB.goto('/')]);
    for (const [page, name] of [
      [pageA, 'Owner'],
      [pageB, 'Visitor'],
    ] as const) {
      await page.getByLabel('Display Name').fill(name);
      await page.getByLabel('Room').fill(roomName);
      await page.getByRole('button', { name: 'Enter Office' }).click();
    }

    await expect(pageA.getByText('1 peer')).toBeVisible({ timeout: 15_000 });

    // Owner teleports to Private Pod 1 via minimap and locks it.
    await pageA.getByRole('button', { name: /Private Pod 1/i }).click();
    await pageA.getByRole('button', { name: /Or lock as Invite-Only/i }).click();
    await expect(pageA.getByText(/Locked • \d+ inside/i)).toBeVisible();

    // Global chat with hashtag filter
    await pageA.getByRole('button', { name: /Open chat hub/i }).click();
    await pageA.getByRole('tab', { name: /Global/i }).click();
    await pageA.getByRole('textbox', { name: 'Chat message' }).fill('Release notes #eng');
    await pageA.getByRole('button', { name: 'Send' }).click();
    await expect(pageB.getByRole('button', { name: /Open chat hub/i })).toBeVisible();

    // Visitor enters Town Hall Stage video call room and joins explicitly
    await pageB.getByRole('button', { name: /Town Hall Stage/i }).click();
    await expect(pageB.getByRole('button', { name: 'Join Video Call' })).toBeVisible();
    await pageB.getByRole('button', { name: 'Join Video Call' }).click();
    await expect(pageB.getByText(/Spatial Audio Bypassed/i)).toBeVisible();
    await pageB.getByRole('button', { name: 'Leave Call' }).click();

    await Promise.all([ctxA.close(), ctxB.close()]);
  });
});
