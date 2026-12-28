import { test, expect } from '@playwright/test';
import { hasAccount, signIn } from './helpers';

for (const key of ['matron', 'director'] as const) {
  test.describe(`P9 adaptive navigation as ${key}`, () => {
    test.skip(!hasAccount(key), `TEST_${key.toUpperCase()}_* not set in .env`);

    test('uses responsive navigation and quick actions', async ({ page }) => {
      await signIn(page, key);

      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto('/students');
      await expect(page.getByRole('navigation', { name: 'Mobile primary navigation' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Go back' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'breadcrumb' })).toBeVisible();

      const noPageScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      expect(noPageScroll).toBeTruthy();

      await page.setViewportSize({ width: 768, height: 1024 });
      await page.goto('/students');
      await expect(page.getByRole('navigation', { name: 'Mobile primary navigation' })).toBeHidden();
      await expect(page.getByRole('button', { name: 'Collapse navigation rail' })).toBeVisible();

      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/');

      if (key === 'matron') {
        await expect(page.getByRole('link', { name: 'Camera entry' })).toHaveAttribute('href', /conduct-actions#camera/);
      } else {
        await expect(page.getByRole('link', { name: 'Billing & plan' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Compliance' })).toBeVisible();
      }

      const noDesktopScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      expect(noDesktopScroll).toBeTruthy();
    });
  });
}
