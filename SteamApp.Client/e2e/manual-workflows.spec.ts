import { expect, test } from './support/fixtures';
import { fulfillJson, mockSteamApi, signIn } from './support/mock-api';

test('theme changes immediately and survives reload', async ({ page }) => {
  await mockSteamApi(page);
  await page.goto('/login');
  const toggle = page.getByRole('button', { name: 'Dark theme' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('member can configure and reset a numbered batch after loading products', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSteamApi(page);
  await signIn(page);
  await expect(page.getByRole('button', { name: 'Admin' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Automatic Queue' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Product Scanner', exact: true }).first().click();
  await page.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ label: 'Alpha Game' });
  await expect(page.getByRole('combobox', { name: 'Mode', exact: true })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'Batch URL' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Product List' }).selectOption({ label: 'Manual products' });
  const toggle = page.locator('summary').filter({ hasText: /^Batch$/ });
  await expect(toggle).toHaveCount(0);
  await page.route('**/api/game-url-products/10', route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    return fulfillJson(route, Array.from({ length: 10 }, (_, index) => ({
      productId: index + 1, productName: 'Product ' + (index + 1), gameUrlId: 10,
      isActive: true, tags: [], currentStock: 0, fullUrl: "https://steamcommunity.com/market/listings/440/Item" + index,
    })));
  });
  await page.getByRole('button', { name: 'Load products', exact: true }).click();
  await expect(toggle.locator('..')).toHaveJSProperty('open', false);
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
  await page.getByRole('link', { name: 'Product Scanner', exact: true }).first().click();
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
  const run = page.getByRole('button', { name: 'Run check (3)', exact: true });
  await expect(run).toBeVisible();
  console.info('Manual mode timings in ms', { openAndSelect: ready - started, loadAndRender: Date.now() - ready });
  await expect(page.locator('body')).toHaveCSS('cursor', 'auto');
  await page.getByRole('checkbox', { name: 'Select', exact: true }).nth(1).check();
  await expect(page.getByRole('button', { name: 'Run selected (1)' })).toBeVisible();
  await page.getByRole('button', { name: /My favorites/ }).click();
  await expect(page.getByRole('button', { name: 'Show all (3)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run check (2)' })).toBeVisible();
  await page.getByRole('button', { name: 'Show all (3)' }).click();
  await expect(run).toBeVisible();
});

test('admin can deactivate a shared preset without losing assignments', async ({ page }) => {
  await mockSteamApi(page, ['Admin']);
  await signIn(page);
  const preset = {
    id: 8, gameId: 1, gameUrlIds: [10], scope: 'global', name: 'Assigned', canRun: true, isActive: true,
    itemGroupId: 3, itemGroupName: 'Specials', listingLimit: 10, criteria: [],
  };
  await page.route('**/api/item-groups/game/1', route => fulfillJson(route, [{ id: 3, name: 'Specials', gameId: 1 }]));
  await page.route('**/api/manual-checks/presets?*', route => fulfillJson(route, [preset]));
  await page.route('**/api/admin/manual-check-presets/usage/1', route =>
    fulfillJson(route, [{ presetId: 8, runs: 15, lastUsed: null }]));
  await page.route('**/api/admin/manual-check-presets/8', route => {
    const input = route.request().postDataJSON();
    expect(input.gameUrlIds).toEqual([10]);
    expect(input.isActive).toBe(false);
    preset.isActive = input.isActive;
    return fulfillJson(route, preset);
  });
  await page.goto('/admin/manual-presets');
  await expect(page.getByRole('cell', { name: '15', exact: true })).toBeVisible();
  const actions = page.getByRole('button', { name: 'Open preset actions for Assigned' });
  await actions.press('Enter');
  await page.getByRole('menuitem', { name: 'Deactivate' }).click();
  await actions.click();
  await expect(page.getByRole('menuitem', { name: 'Activate', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Assignments', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Assign Assigned' })).toBeChecked();
});

test('large catalog keeps the full run scope while rendering a limited set of cards', async ({ page }) => {
  await mockSteamApi(page);
  await signIn(page);
  const started = Date.now();
  await page.getByRole('link', { name: 'Product Scanner', exact: true }).first().click();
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
  const title = page.locator('.product-title').first();
  const theme = page.getByRole('button', { name: 'Dark theme' });
  for (const dark of [false, true]) {
    if ((await theme.getAttribute('aria-pressed')) !== String(dark)) await theme.click();
    await expect(title).toHaveCSS('font-weight', '500');
    await expect(title).toHaveCSS('text-shadow', 'none');
    await expect(title).toHaveCSS('filter', 'none');
    await expect(page.locator('.product-face').first()).toHaveCSS('transform', 'none');
  }
  const pageSize = page.getByRole('combobox', { name: 'Products per page' });
  await pageSize.selectOption({ label: '50' });
  await expect(page.getByText('50. Catalog item 49', { exact: true })).toBeVisible();
  await pageSize.selectOption({ label: '100' });
  await expect(page.getByText('100. Catalog item 99', { exact: true })).toBeVisible();
  await pageSize.selectOption({ label: 'All' });
  await expect(page.getByText('1000. Catalog item 999', { exact: true })).toBeAttached();
  await pageSize.selectOption({ label: '25' });
  const nextPage = page.getByRole('button', { name: 'Next page' });
  await expect(nextPage).toHaveCount(2);
  await nextPage.last().click();
  await expect(page.getByText('26. Catalog item 25', { exact: true })).toBeVisible();
  const actions = page.getByRole('group', { name: 'Product actions', exact: true });
  const allMatches = actions.getByRole('checkbox', { name: 'Select all matches' });
  const selectPage = actions.getByRole('button', { name: 'Select this page' });
  const favorites = actions.getByRole('button', { name: /My favorites/ });
  await expect(allMatches).toBeVisible();
  expect((await selectPage.boundingBox())!.y).toBeCloseTo((await favorites.boundingBox())!.y, 0);
  await selectPage.click();
  await expect(allMatches).toHaveJSProperty('indeterminate', true);
  await allMatches.check();
  await expect(actions.getByRole('button', { name: 'Run selected (1000)' })).toBeVisible();
  await allMatches.uncheck();
  await selectPage.click();
  await expect(page.getByRole('button', { name: 'Run selected (25)' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear selection' }).click();
  const pagination = page.getByTestId('product-pagination');
  const header = page.locator('section').filter({ has: pagination }).last();
  const pagerBox = await pagination.boundingBox();
  const headerBox = await header.boundingBox();
  expect(Math.abs(headerBox!.x + headerBox!.width - pagerBox!.x - pagerBox!.width)).toBeLessThan(30);

  const moves: number[] = [];
  await page.route('**/api/game-url-products/10/order', async route => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const move = route.request().postDataJSON();
    expect(move.previousOrder).toHaveLength(1000);
    expect(move.productId).toBe(26);
    moves.push(move.position);
    await fulfillJson(route, {});
  });
  const handle = page.getByRole('button', { name: 'Move Catalog item 25', exact: true });
  await handle.scrollIntoViewIfNeeded();
  await handle.click();
  await expect(page.getByRole('dialog', { name: 'Move product' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Move product' }).getByRole('button', { name: 'Cancel' }).click();
  await handle.hover();
  await page.mouse.down();
  const edge = page.locator('[data-page-edge="-1"]');
  await expect(edge).toBeVisible();
  const box = await edge.boundingBox();
  await page.mouse.move(box!.x + 12, (await handle.boundingBox())!.y + 6);
  await expect(page.getByText('1. Catalog item 0', { exact: true })).toBeVisible();
  const first = page.locator('[data-card-index="0"]');
  await first.hover({ position: { x: 14, y: 16 } });
  await expect(first).toHaveClass(/drop-position/);
  await expect(first.getByText('1. Catalog item 25', { exact: true })).toBeHidden();
  await expect(page.locator('.moving-product')).toContainText('Catalog item 25');
  await expect(page.locator('.moving-product')).toContainText('My Inventory');
  await expect(page.getByRole('status').filter({ hasText: 'Position 1' })).toBeAttached();
  expect(moves).toEqual([]);
  await page.mouse.up();
  await expect(page.getByText('1. Catalog item 25', { exact: true })).toBeVisible();
  expect(moves).toEqual([1]);
  const moved = page.getByRole('button', { name: 'Move Catalog item 25', exact: true });
  await moved.hover();
  await page.mouse.down();
  const right = page.locator('[data-page-edge="1"]');
  await expect(right).toBeVisible();
  const rightBox = await right.boundingBox();
  await page.mouse.move(rightBox!.x + 10, (await moved.boundingBox())!.y + 6);
  await expect.poll(async () => {
    const text = await first.locator('strong').first().textContent();
    return Number.parseInt(text ?? '', 10);
  }, { intervals: [100, 150, 200] }).toBeGreaterThanOrEqual(51);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(right).toHaveCount(0);
  await expect(page.getByText('1. Catalog item 25', { exact: true })).toBeVisible();
  expect(moves).toEqual([1]);
  await expect(page.getByRole('button', { name: 'Run check (1000)' })).toBeVisible();
  await page.getByRole('button', { name: /My favorites/ }).click();
  await expect(page.getByRole('button', { name: 'Run check (100)' })).toBeVisible();
});

for (const admin of [false, true]) {
  test(`${admin ? 'admin' : 'member'} starts a check with an assigned preset when saved combinations fail`, async ({ page, expectApiError }) => {
    await mockSteamApi(page, admin ? ['User', 'Admin'] : ['User']);
    await page.route('**/api/automation-usage/me', route => fulfillJson(route, {
      unlimited: false, remainingSeconds: 300, presenceActive: true,
    }));
    await signIn(page);

    await page.getByRole('link', { name: 'Product Scanner', exact: true }).first().click();
    const game = page.getByRole('combobox', { name: 'Game', exact: true });
    await game.selectOption({ label: 'Alpha Game' });
    await page.getByRole('combobox', { name: 'Product List' }).selectOption({ label: 'Manual products' });

    await page.route('**/api/game-url-products/10', route => fulfillJson(route, [
      { gameUrlId: 10, productId: 1, productName: 'Alpha', isActive: true, isFavorite: true },
      { gameUrlId: 10, productId: 2, productName: 'Beta', isActive: true, isFavorite: false },
      { gameUrlId: 10, productId: 3, productName: 'Gamma', isActive: true, isFavorite: true },
    ]));
    await page.getByRole('button', { name: 'Load products', exact: true }).click();
    const run = page.getByRole('button', { name: 'Run check (3)', exact: true });
    expectApiError('GET', '/api/manual-checks/combinations', 500);
    await page.route('**/api/manual-checks/combinations?*', route => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      return fulfillJson(route, {}, 500);
    });
    await page.route('**/api/manual-checks/presets?*', route => fulfillJson(route, [{
      id: 8, gameId: 1, gameUrlIds: [10], scope: 'global', name: 'Assigned', canRun: true, itemGroupId: 3, itemGroupName: 'Specials',
      criteria: [], listingLimit: 20, canEdit: false, canClone: false,
    }]));
    await page.route('**/api/manual-checks/runs/77', route => fulfillJson(route, {
      id: 77, status: 'Running', results: { errors: [], productTraces: [] },
    }));
    await page.route('**/api/manual-checks/runs', route => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      return fulfillJson(route, { runId: 77 });
    });
    await expect(run).toBeEnabled();
    await run.click();
    const dialog = page.getByRole('dialog', { name: 'Run check' });
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(dialog.getByRole('combobox', { name: 'Preset 1' })).toHaveValue(/8/);
    await expect(dialog.locator('optgroup[label="Specials"]')).toHaveCount(1);
    await expect(dialog.locator('details.manual-check-dialog__details, [name=manualCheckPreset]')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /Use another preset|Use different preset/ })).toHaveCount(0);
    const refresh = dialog.getByRole('checkbox', { name: 'Refresh Steam data' });
    if (admin) {
      await refresh.check();
    } else {
      await expect(refresh).toHaveCount(0);
    }
    await dialog.getByRole('button', { name: 'Top 20', exact: true }).click();
    const limit = dialog.getByRole('spinbutton', { name: /Listings to check per product/ });
    await expect(limit).toHaveValue('20');
    expect((await limit.boundingBox())!.width).toBeLessThanOrEqual(170);
    await limit.fill('30');
    const started = page.waitForRequest(request =>
      request.method() === 'POST' && request.url().endsWith('/manual-checks/runs'));

    await dialog.getByRole('button', { name: 'Start check' }).click();
    expect((await started).postDataJSON()).toMatchObject({
      gameUrlId: 10, presetId: 8, listingLimit: 30, productIds: [1, 2, 3], bypassCache: admin,
    });
  });
}
