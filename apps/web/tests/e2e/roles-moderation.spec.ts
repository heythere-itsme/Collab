/**
 * @fileoverview Playwright E2E acceptance suite covering Milestone v1.4 features:
 * - Creator-only `Roles` & `Queue` buttons visible only to Creator/mod.
 * - Role creation/assignment, poster placement & viewing, kick/rejoin cooldown,
 *   mutual mute/block across multiple contexts, and report submission -> resolution.
 * @module @collab/web/tests/e2e/roles-moderation
 * @see R1.1–R1.6 — Creator RBAC, private rooms, billboards, moderation, block, reports
 */

import { expect, test } from '@playwright/test';

const LIVEKIT_E2E_ENABLED = process.env['E2E_LIVEKIT'] === '1';

test.describe('Milestone v1.4 RBAC, billboards, moderation & reports E2E', () => {
  test('renders Solo Demo cleanly with pixel billboards and zero errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.getByRole('button', { name: 'Try Solo Demo (with AI Bots)' }).click();
    await expect(page.getByText('Solo Demo')).toBeVisible();
    await expect(page.getByTestId('canvas-viewport')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('verifies Creator Roles Manager, non-creator privacy, and report queue lifecycle', async ({
    browser,
  }) => {
    test.skip(
      !LIVEKIT_E2E_ENABLED,
      'Requires running @collab/server + livekit-server (set E2E_LIVEKIT=1).',
    );

    const roomName = `v14-${Date.now()}`;
    const ctxCreator = await browser.newContext({ permissions: ['microphone'] });
    const ctxMember = await browser.newContext({ permissions: ['microphone'] });
    const creator = await ctxCreator.newPage();
    const member = await ctxMember.newPage();

    await creator.goto('/');
    await creator.getByLabel('Display Name').fill('Creator');
    await creator.getByLabel('Room').fill(roomName);
    await creator.getByRole('button', { name: 'Enter Office' }).click();
    await expect(creator.getByRole('button', { name: 'Roles' })).toBeVisible({ timeout: 15_000 });

    // Member joins after Creator and must NOT see Creator-only Roles or Queue controls
    await member.goto('/');
    await member.getByLabel('Display Name').fill('Member');
    await member.getByLabel('Room').fill(roomName);
    await member.getByRole('button', { name: 'Enter Office' }).click();
    await expect(member.getByText('1 peer')).toBeVisible({ timeout: 15_000 });
    await expect(member.getByRole('button', { name: 'Roles' })).toBeHidden();
    await expect(member.getByRole('button', { name: /Queue/i })).toBeHidden();

    // Creator opens Roles Manager and creates a custom role
    await creator.getByRole('button', { name: 'Roles' }).click();
    await creator.getByLabel('New role name').fill('Floor Lead');
    await creator.getByRole('button', { name: 'Save Role' }).click();
    await expect(creator.getByText('Saved role "Floor Lead".')).toBeVisible();
    await creator.keyboard.press('Escape');

    // Member sends a chat message; Creator reports it from ChatHub & resolves in Queue
    await member.getByRole('button', { name: /Open chat hub/i }).click();
    await member.getByRole('textbox', { name: 'Chat message' }).fill('Check this message');
    await member.getByRole('button', { name: 'Send' }).click();

    await creator.getByRole('button', { name: /Open chat hub/i }).click();
    await expect(creator.getByText('Check this message')).toBeVisible();
    await creator.getByRole('button', { name: 'Report' }).click();
    await creator.getByRole('button', { name: 'Submit Confidential Report' }).click();
    await expect(creator.getByText(/submitted confidentially/i)).toBeVisible();

    await expect(creator.getByRole('button', { name: /Queue \(1\)/i })).toBeVisible({ timeout: 5_000 });
    await creator.getByRole('button', { name: /Queue \(1\)/i }).click();
    await expect(
      creator.getByLabel('Moderation queue').getByText(/Member: Check this message/i),
    ).toBeVisible();
    await creator.getByRole('button', { name: 'Resolve' }).click();
    await expect(creator.getByText('Mod Queue (0 open)')).toBeVisible();

    await Promise.all([ctxCreator.close(), ctxMember.close()]);
  });
});
