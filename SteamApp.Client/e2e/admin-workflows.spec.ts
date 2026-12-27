import { expect, test } from './support/fixtures';
import { fulfillJson, mockSteamApi, signIn } from './support/mock-api';

test('admin can edit and delete an isolated catalog entry', async ({ page }) => {
  const state = await mockSteamApi(page, ['User', 'Admin']);
  await signIn(page);
  await page.goto('/games');
  const games = page.getByRole('row');
  await games.filter({ hasText: 'Alpha Game' }).getByRole('button', { name: 'Open game actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Game' })).toBeVisible();
  const name = page.getByLabel('Name *');
  await expect(name).toHaveValue('Alpha Game');
  await name.fill('Renamed catalog item');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const updated = games.filter({ hasText: 'Renamed catalog item' });
  await expect(updated).toBeVisible();
  await updated.getByRole('button', { name: 'Open game actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const deleted = page.waitForResponse(response =>
    response.request().method() === 'DELETE' && new URL(response.url()).pathname === '/api/games/1');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  expect((await deleted).status()).toBe(204);
  await expect(games.filter({ hasText: 'Beta Game' })).toBeVisible();
  await expect(updated).toHaveCount(0);
  expect(state.games.map(item => item.name)).toEqual(['Beta Game']);
});

test('catalog form rejects an empty name and an invalid listing URL', async ({ page }) => {
  const state = await mockSteamApi(page, ['User', 'Admin']);
  await signIn(page);
  await page.goto('/games/create');
  const save = page.getByRole('button', { name: 'Create game' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Name *').focus();
  await page.getByLabel('URL *').fill('bad-address');
  await page.getByLabel('Name *').focus();
  await expect(page.getByText('Name is required.')).toBeVisible();
  await expect(page.getByText('Valid URL is required.')).toBeVisible();
  await page.getByLabel('Name *').fill('Valid game');
  await expect(save).toBeDisabled();
  await page.getByLabel('URL *').fill('https://example.test/games/1');
  await expect(save).toBeEnabled();
  expect(state.games).toHaveLength(2);
});

test('only admins see aggregate statistics and product lists in the Admin menu', async ({ page }) => {
  await mockSteamApi(page, ['User', 'Admin']);
  await page.route('**/api/admin/statistics', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return fulfillJson(route, {
      counts: { runs: 2, checks: 12, skipped: 3, failures: 1, failedRuns: 1 },
      activeSeconds: 180, queueRuns: 1,
      features: [{ day: '2026-01-21', batchOpens: 4, selectionOpens: 8 }],
    });
  });
  await signIn(page);
  await page.getByRole('button', { name: 'Admin' }).hover();
  await expect(page.getByRole('menuitem', { name: 'Product Lists' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Automation' }).click();
  const summary = page.locator('details').filter({ hasText: 'Usage statistics' });
  await expect(summary.getByText('Products checked', { exact: true })).toBeVisible();
  await expect(summary.getByText('12', { exact: true })).toBeVisible();
  await expect(summary.getByRole('row', { name: '2026-01-21 4 8' })).toBeVisible();
});
