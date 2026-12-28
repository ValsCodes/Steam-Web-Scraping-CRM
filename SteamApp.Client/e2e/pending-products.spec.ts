import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';
import { fulfillJson, mockSteamApi, signIn } from './support/mock-api';

async function api(page: Page, path: string, value: unknown): Promise<void> {
  await page.route('**/api/' + path, async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return fulfillJson(route, value);
  });
}

async function setupRun(page: Page, queue: boolean, products: object[] = []) {
  const run = {
    id: 17, status: 'Paused', gameId: 1, gameUrlId: 10, gameUrlName: 'Batch URL',
    presetName: 'Test preset', gameName: 'Alpha Game', totalProducts: 4, checkedProducts: 2,
    failedProducts: 0, matchedProducts: 0, skippedProducts: 1,
    setup: { products, criteria: [], listingLimit: 10 },
    results: { matches: [], productTraces: [], errors: [] },
  };
  if (queue) {
    const queueRun = {
      id: 17, queueId: 9, queueName: 'Isolated queue', status: 'Paused', blocks: [],
      currentBlockIndex: 0, totalBlocks: 2, completedBlocks: 0,
    };
    await api(page, 'automatic-check-queues', [{
      id: 9, name: queueRun.queueName, blocks: [], activeRunId: 17, canRun: true, canEdit: true,
    }]);
    await api(page, 'automatic-check-queues/runs?*', [queueRun]);
    await api(page, 'automatic-check-queues/runs/17', queueRun);
  } else {
    await api(page, 'manual-checks/runs/history?*', {
      items: [run], pageNumber: 1, pageSize: 10, totalCount: 1, totalPages: 1,
    });
    await api(page, 'manual-checks/runs/17', run);
  }
  await signIn(page);
  if (queue) {
    await page.goto('/automatic-queue');
  } else {
    await page.goto('/manual-checks');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.getByText(/Processed 2 \/ 4 .*Skipped 1/)).toBeVisible();
  }
}

test('product actions skip a pending item in this run only', async ({ page }) => {
  await mockSteamApi(page);
  const item = {
    gameUrlId: 10, productId: 42, productName: 'Sample tool', tags: [], isActive: true,
    fullUrl: 'https://steamcommunity.com/market/listings/440/Tool',
  };
  await api(page, 'game-url-products/10', [item]);
  await api(page, 'manual-checks/pending/17/10/42?*', {});
  await setupRun(page, false, [item]);
  await page.getByRole('button', { name: 'Product actions' }).click();
  const request = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/pending/17/10/42?'));
  await page.getByRole('menuitem', { name: 'Skip this run' }).click();
  const params = new URL((await request).url()).searchParams;
  expect(params.get('persistent')).toBe('false');
  expect(params.get('isQueue')).toBe('false');
  await expect(page.getByText('Skipped this run', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Product actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Skip this run' })).toHaveCount(0);
  const restored = page.waitForRequest(r => r.method() === 'DELETE' && r.url().includes('/pending/17/10/42?'));
  await page.getByRole('menuitem', { name: 'Requeue' }).click();
  await restored;
  await expect(page.getByText('Skipped this run', { exact: true })).toHaveCount(0);
});

for (const queue of [false, true]) {
  test(`${queue ? 'administrator queue' : 'member manual check'} renders run skips, saved exclusions and restoration`, async ({ page }) => {
    await mockSteamApi(page, queue ? ['User', 'Admin'] : ['User']);
    let saved = false;
    let skipped = false;
    const mutations: string[] = [];
    await page.route(/\/api\/manual-checks\/pending\/17(?:\/10\/42)?\?/, async route => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fallback();
      const url = new URL(request.url());
      expect(url.searchParams.get('isQueue')).toBe(String(queue));
      if (request.method() === 'POST') {
        expect(url.pathname).toBe('/api/manual-checks/pending/17/10/42');
        saved = url.searchParams.get('persistent') === 'true';
        skipped = true;
        mutations.push(saved ? 'save' : 'temporary');
        return fulfillJson(route, {});
      }
      return fulfillJson(route, [
        { gameUrlId: 10, gameUrlName: 'List A', productId: 42, productName: 'Test item', skipped, excluded: saved },
        { gameUrlId: 11, gameUrlName: 'List B', productId: 42, productName: 'Test item', skipped: false, excluded: false },
      ]);
    });
    await page.route('**/exclusions/10/42', async route => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      expect(route.request().method()).toBe('DELETE');
      mutations.push('restore');
      saved = false;
      return fulfillJson(route, {});
    });
    await setupRun(page, queue);
    await page.getByText('Queue · Pending and skipped', { exact: true }).click();
    const item = page.locator('details .item').filter({ hasText: 'List A' });
    await item.getByRole('button', { name: 'Exclude until restored' }).click();
    await item.getByRole('button', { name: 'Remove saved exclusion' }).click();
    await expect(item.getByText('Skipped', { exact: true })).toBeVisible();
    await expect(item.getByRole('button', { name: 'Requeue' })).toBeEnabled();
    await expect(page.locator('details .item').filter({ hasText: 'List B' }).getByRole('button', { name: 'Skip for this run' })).toBeEnabled();
    expect(mutations).toEqual(['save', 'restore']);
  });
}


for (const admin of [false, true]) {
  test(`${admin ? 'admin' : 'member'} history and run details show role-appropriate failures`, async ({ page }) => {
    await mockSteamApi(page, admin ? ['User', 'Admin'] : ['User']);
    const run = {
      id: 21, status: 'Failed', gameId: 1, gameUrlId: 10, gameUrlName: 'Batch URL',
      presetName: 'Test preset', gameName: 'Alpha Game', totalProducts: 1, checkedProducts: 1,
      failedProducts: 1, matchedProducts: 0, skippedProducts: 0,
      correlationId: 'test-trace', errorText: 'Internal listing exception',
      setup: { products: [], criteria: [], listingLimit: 10 },
      results: {
        matches: [], productTraces: [],
        errors: [{ productId: 17, productName: 'Test item', error: 'Listing diagnostic', httpStatusCode: 502 }],
      },
    };
    await api(page, 'manual-checks/runs/history?*', {
      items: [run], pageNumber: 1, pageSize: 10, totalCount: 1, totalPages: 1,
    });
    await api(page, 'manual-checks/runs/21', run);
    await signIn(page);
    await page.goto('/manual-checks');
    await page.getByRole('button', { name: 'History', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Load' })).toBeVisible();
    await expect(dialog.getByText('Internal listing exception')).toHaveCount(admin ? 1 : 0);
    await expect(dialog.getByText('Trace test-trace')).toHaveCount(admin ? 1 : 0);
    await dialog.getByRole('button', { name: 'Load' }).click();
    await expect(page.getByRole('heading', { name: /Automated check: Failed/i })).toBeVisible();
    await expect(page.getByText(admin ? 'Listing diagnostic' : 'This product could not be checked.', { exact: true })).toBeVisible();
    await expect(page.getByText('HTTP 502')).toHaveCount(admin ? 1 : 0);
    if (!admin) {
      await expect(page.getByText(/Internal listing exception|Listing diagnostic/)).toHaveCount(0);
    }
  });
}

