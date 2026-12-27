import { expect, test } from './support/fixtures';
import { fulfillJson, mockSteamApi, signIn } from './support/mock-api';

test('member can configure and reset a numbered batch without loading products', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSteamApi(page);
  await signIn(page);
  await expect(page.getByRole('button', { name: 'Admin' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Automatic Queue' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Manual Checks', exact: true }).first().click();
  await page.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ label: 'Alpha Game' });
  await expect(page.getByRole('combobox', { name: 'Mode', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Batch URL' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Product List' }).selectOption({ label: 'Manual products' });
  const toggle = page.getByRole('button', { name: /^Batch / });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const start = page.getByRole('spinbutton', { name: 'Start', exact: true });
  const size = page.getByRole('spinbutton', { name: 'Size', exact: true });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await start.fill('4');
  await size.fill('3');
  await toggle.click();
  await expect(size).toBeHidden();
  await toggle.click();
  await expect(size).toHaveValue('3');
  const steam = page.getByRole('checkbox', { name: 'Open in Steam' });
  await steam.check();
  await expect(size).toBeDisabled();
  await expect(size).toHaveValue('1');
  await steam.uncheck();
  await page.getByRole('button', { name: 'Reset batch' }).click();
  await expect(start).toHaveValue('1');
  await expect(size).toHaveValue('1');
  await expect(page.getByRole('button', { name: /Previous/ })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Product List' })).toHaveValue(/10$/);
});

test('profile export explains expired verification and retries with isolated data', async ({ page, expectApiError }) => {
  await mockSteamApi(page);
  const profile = { firstName: 'Sample', lastName: 'Member', userName: 'member', email: 'sample@example.test' };
  await page.route('**/api/**/profile', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return fulfillJson(route, profile);
  });
  let attempts = 0;
  await page.route('**/profile/export', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    if (++attempts === 1) return fulfillJson(route, { title: 'Recent sign-in required' }, 403);
    return fulfillJson(route, { profile, favorites: [12] });
  });
  await signIn(page);
  await page.goto('/profile');
  const download = page.getByRole('button', { name: 'Download my data' });
  expectApiError('POST', '/api/Auth/profile/export', 403);
  await download.click();
  await expect(page.getByRole('status').filter({ hasText: /sign in again/i })).toBeVisible();
  const saved = page.waitForEvent('download');
  await download.click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/\.json$/);
  const stream = await file.createReadStream();
  let json = '';
  for await (const chunk of stream) json += chunk;
  expect(JSON.parse(json)).toEqual({ profile, favorites: [12] });
});
