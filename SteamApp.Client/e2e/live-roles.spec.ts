import { expect, test } from './support/fixtures';

// Run only on a development database with designated test accounts.
// Authentication traces and screenshots can contain credentials and personal information.
test.skip(process.env['STEAMAPP_LIVE'] !== '1', 'Explicit local API validation only');
test.use({ trace: 'off', screenshot: 'off', video: 'off' });
test.describe.configure({ retries: 0 });

const api = 'https://localhost:7443';

for (const role of ['MEMBER', 'ADMIN']) {
  test(`local API sign-in, permissions and logout for ${role}`, async ({ page, baseURL }) => {
    const username = process.env[`STEAMAPP_${role}_NAME`];
    const password = process.env[`STEAMAPP_${role}_PASS`];
    if (!username || !password || baseURL !== 'https://localhost:4300') {
      throw new Error('Local test credentials and the localhost development client are required.');
    }

    // Permit only sign-in, the browser's session heartbeat and local reads.
    await page.route(api + '/**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname.toLowerCase();
      if (['OPTIONS', 'GET'].includes(request.method()) ||
          (request.method() === 'POST' && path === '/api/auth/login') ||
          (['PUT', 'DELETE'].includes(request.method()) && /^\/api\/session-presence\/[a-f0-9-]{36}$/.test(path))) {
        return route.continue();
      }
      return route.fallback();
    });

    const responseFor = (path: string, method = 'GET') => page.waitForResponse(response =>
      response.request().method() === method && response.url().toLowerCase() === api + path);

    await page.goto('/login');
    await page.getByLabel('Email or username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    const login = responseFor('/api/auth/login', 'POST');
    await page.getByRole('button', { name: 'Log in' }).click();
    expect((await login).status(), 'Local login POST').toBe(200);
    await expect(page).toHaveURL(/\/home$/);

    const admin = role === 'ADMIN';
    const menu = page.getByRole('button', { name: 'Admin' });
    const queue = page.getByRole('link', { name: 'Automatic Queue', exact: true });
    await expect(menu).toHaveCount(admin ? 1 : 0);
    await expect(queue).toHaveCount(admin ? 1 : 0);

    const profile = responseFor('/api/auth/profile');
    await page.getByRole('link', { name: 'Profile', exact: true }).click();
    expect((await profile).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Privacy and personal data' })).toBeVisible();

    await page.getByRole('link', { name: 'Product Scanner', exact: true }).first().click();
    const game = page.getByRole('combobox', { name: 'Game', exact: true });
    await expect(game.locator('option').nth(1)).toBeAttached();
    await game.selectOption({ index: 1 });
    await expect(page.getByRole('combobox', { name: 'Product List' })).toBeVisible();

    if (admin) {
      const definitions = responseFor('/api/automatic-check-queues');
      await queue.click();
      expect((await definitions).status()).toBe(200);
      await expect(page.getByRole('heading', { name: 'Automatic Queue' })).toBeVisible();

      const statistics = responseFor('/api/admin/statistics');
      await menu.hover();
      await page.getByRole('menuitem', { name: 'Automation' }).click();
      expect((await statistics).status()).toBe(200);
      await expect(page.getByText('Usage statistics', { exact: true })).toBeVisible();
    } else {
      await page.goto('/automatic-queue');
      await expect(page).toHaveURL(/\/home$/);
    }

    await page.getByRole('link', { name: 'Logout' }).click();
    await expect(page.getByRole('link', { name: 'Login', exact: true })).toBeVisible();
  });
}
