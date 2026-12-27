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
  const sections = page.getByRole('navigation', { name: 'Profile sections' });
  await expect(page.getByRole('heading', { name: 'Details' })).toBeVisible();
  await sections.getByRole('button', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { name: 'Details' })).toBeHidden();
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

test('favorite scope follows the grid and clears hidden selections', async ({ page }) => {
  await mockSteamApi(page);
  await signIn(page);
  const started = Date.now();
  await page.getByRole('link', { name: 'Manual Checks', exact: true }).first().click();
  const game = page.getByRole('combobox', { name: 'Game', exact: true });
  await game.selectOption({ label: 'Alpha Game' });
  await page.getByRole('combobox', { name: 'Product List' }).selectOption({ label: 'Manual products' });
  const ready = Date.now();
  await page.route('**/api/game-url-products/10', route => fulfillJson(route, [
    { gameUrlId: 10, productId: 1, productName: 'Alpha', isActive: true, isFavorite: true },
    { gameUrlId: 10, productId: 2, productName: 'Beta', isActive: true, isFavorite: false },
    { gameUrlId: 10, productId: 3, productName: 'Gamma', isActive: true, isFavorite: true },
  ]));
  await page.getByRole('button', { name: 'Load products', exact: true }).click();
  const run = page.getByRole('button', { name: 'Run checks (3)', exact: true });
  await expect(run).toBeVisible();
  console.info('Manual mode timings in ms', { openAndSelect: ready - started, loadAndRender: Date.now() - ready });
  await expect(page.locator('body')).toHaveCSS('cursor', 'auto');
  await page.getByRole('checkbox', { name: 'Select', exact: true }).nth(1).check();
  await expect(page.getByRole('button', { name: 'Run selected (1)' })).toBeVisible();
  await page.getByRole('button', { name: /My favorites/ }).click();
  await expect(page.getByRole('button', { name: 'Show all (3)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run checks (2)' })).toBeVisible();
  await page.getByRole('button', { name: 'Show all (3)' }).click();
  await expect(run).toBeVisible();
});

test('large catalog keeps the full run scope while rendering a limited set of cards', async ({ page }) => {
  await mockSteamApi(page);
  await signIn(page);
  const started = Date.now();
  await page.getByRole('link', { name: 'Manual Checks', exact: true }).first().click();
  await page.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ label: 'Alpha Game' });
  await page.getByRole('combobox', { name: 'Product List' }).selectOption({ label: 'Manual products' });
  const ready = Date.now();
  const catalog = Array.from({ length: 1000 }, (_, index) => ({
    gameUrlId: 10, productId: index + 1, productName: 'Catalog item ' + index,
    isActive: true, isFavorite: index % 10 === 0, tags: [],
  }));
  let requests = 0;
  let received = 0;
  await page.route('**/api/game-url-products/10', route => {
    requests++;
    return fulfillJson(route, catalog);
  });
  page.on('requestfinished', request => {
    if (request.url().endsWith('/api/game-url-products/10')) received = Date.now();
  });
  const load = page.getByRole('button', { name: 'Load products', exact: true });
  const clicked = Date.now();
  await load.click();
  await expect(page.getByText('1. Catalog item 0', { exact: true })).toBeVisible();
  const visible = Date.now();
  const metrics = await page.evaluate(() => ({
    nodes: document.querySelectorAll('*').length,
    cursor: getComputedStyle(document.body).cursor,
  }));
  console.info('Catalog trace', { navigationAndSelection: ready - started, response: received - clicked,
    render: visible - received, total: visible - clicked, requests, ...metrics });
  expect(requests).toBe(1);
  expect(metrics.cursor).toBe('auto');
  expect(metrics.nodes).toBeLessThan(2500);
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('49. Catalog item 48', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run checks (1000)' })).toBeVisible();
  await page.getByRole('button', { name: /My favorites/ }).click();
  await expect(page.getByRole('button', { name: 'Run checks (100)' })).toBeVisible();
});
