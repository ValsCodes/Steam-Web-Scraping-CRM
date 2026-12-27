import { expect, test } from './support/fixtures';

import { mockSteamApi } from './support/mock-api';

test('redirects protected routes to login and sends authenticated catalog requests after sign in', async ({ page }) => {
  const api = await mockSteamApi(page, ['User', 'Admin']);

  await page.goto('/games');
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel('Email or username').fill('e2e@example.test');
  await page.getByLabel('Password').fill('Password1');
  await page.getByRole('button', { name: 'Log in' }).click();

  await expect(page).toHaveURL(/\/home$/);
  await page.getByRole('button', { name: 'Admin' }).hover();
  await page.getByRole('menuitem', { name: 'Games' }).click();
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
  await expect(page.getByText('Alpha Game')).toBeVisible();
  await expect.poll(() => api.authHeaders.some((header) => header.startsWith('Bearer '))).toBe(true);
});

test('public navigation sets canonical URLs and sign-in stays out of search', async ({ page }) => {
  await mockSteamApi(page);
  for (const path of ['/home', '/about', '/faq', '/login']) {
    await page.goto(path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new URL(path, page.url()).href);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', path === '/login' ? 'noindex,follow' : 'index,follow');
  }
});

test('removed pages use the missing page view', async ({ page }) => {
  for (const path of ['/pricing', '/feedback', '/watch-list', '/watch-list/create', '/watch-list/edit/1']) {
    await page.goto(path);
    await expect(page.locator('.not-found__eyebrow')).toHaveText('404');
  }
});
