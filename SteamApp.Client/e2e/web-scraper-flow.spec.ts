import { expect, test } from './support/fixtures';
import { fulfillJson, mockSteamApi, signIn } from './support/mock-api';

test('next opens the next manual product through external link disclosure', async ({ page }) => {
  await mockSteamApi(page);
  await page.route('**/api/game-url-products/10', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return fulfillJson(route, [1, 2, 3].map(productId => ({
      productId, productName: 'Product ' + productId, gameUrlId: 10, isActive: true,
      tags: [], currentStock: 0, fullUrl: 'https://steamcommunity.com/market/listings/440/Item' + productId,
    })));
  });
  await signIn(page);
  await page.goto('/manual-checks');
  await page.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ label: 'Alpha Game' });
  await expect(page.getByRole('combobox', { name: 'Mode', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Batch URL' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Product List' }).selectOption({ label: 'Manual products' });
  await page.getByRole('button', { name: 'Load Products' }).click();
  await expect(page.getByText('1. Product 1')).toBeVisible();
  await expect(page.getByText('Unrated')).toHaveCount(0);
  await page.getByRole('button', { name: 'Product actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Your rating' }).click();
  await expect(page.getByRole('menuitemradio', { name: '10/10' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Batch / }).click();
  await page.getByRole('spinbutton', { name: 'Size', exact: true }).fill('2');
  const recorded = page.waitForResponse(response => response.url().endsWith('/opens/batch') && response.request().method() === 'POST');
  await page.getByRole('button', { name: /Next/ }).click();
  expect((await recorded).ok()).toBe(true);
  await expect(page).toHaveURL(/external-link-disclosure/);
  const target = new URL(page.url()).searchParams.get('target');
  expect(target).toBe('https://steamcommunity.com/market/listings/440/Item3');
  await page.getByRole('button', { name: /Cancel/ }).click();
  await expect(page).toHaveURL(/\/manual-checks$/);
});
