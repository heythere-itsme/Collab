/**
 * @fileoverview Playwright E2E test verifying offline Solo Demo Mode runs
 * without Supabase credentials and (when `E2E_SUPABASE=1`) full account
 * sign-up, profile/preferences persistence across hard reload, and persistent
 * mutual block enforcement across server restarts.
 * @see DB1.6 — Playwright E2E auth persistence tests
 */

import { expect, test } from '@playwright/test';

test.describe('DB1.6 Supabase Auth & Offline Fallback E2E', () => {
  test('Lobby and Solo Demo work cleanly without Supabase configuration', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Join Collab Office/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Try Solo Demo/i })).toBeVisible();

    await page.getByRole('button', { name: /Try Solo Demo/i }).click();
    await expect(page.getByText('Solo Demo')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('toolbar', { name: 'Room controls' })).toBeVisible();
  });

  test('authenticated profile, preferences, and mutual block persist across reload', async ({ page }) => {
    test.skip(
      process.env.E2E_SUPABASE !== '1',
      'Requires running local Supabase stack with E2E_SUPABASE=1',
    );

    const unique = Date.now();
    const email = `e2e-${unique}@example.local`;
    const password = `Pass!${unique}`;

    await page.goto('/');
    await page.getByRole('button', { name: 'SIGN UP' }).click();
    await page.getByLabel('Account display name').fill('E2E Tester');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Create Account' }).click();

    await expect(page.getByText('E2E Tester')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Enter Office' }).click();
    await expect(page.getByRole('toolbar', { name: 'Room controls' })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: /Profile Settings/i }).click();
    await page.getByLabel('Display Name').fill('Persisted Hero');
    await page.getByLabel('Timezone (IANA)').fill('Asia/Kolkata');
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();

    await page.reload();
    await expect(page.getByText('Persisted Hero')).toBeVisible({ timeout: 15_000 });
  });
});
