import { expect, test } from './support/fixtures';

// Run only on a development database with designated test accounts.
// Authentication traces and screenshots can contain credentials and personal information.
test.skip(process.env['STEAMAPP_LIVE'] !== '1', 'Explicit local API validation only');
test.use({ trace: 'off', screenshot: 'off', video: 'off' });
test.describe.configure({ retries: 0 });

const api = 'https://localhost:7443';

for (const role of ['MEMBER', 'ADMIN']) {
  test(`local API sign-in, permissions and logout for ${role}`, async ({ page, baseURL }) => {
    test.setTimeout(180_000);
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
    await page.getByRole('button', { name: 'Privacy', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Privacy and personal data' })).toBeVisible();

    await page.getByRole('link', { name: 'Product Scanner', exact: true }).first().click();
    const game = page.getByRole('combobox', { name: 'Game', exact: true });
    await expect(game.locator('option').nth(1)).toBeAttached();
    await game.selectOption({ index: 1 });
    const list = page.getByRole('combobox', { name: 'Product List' });
    await expect(list).toBeVisible();
    await expect(list.locator('option').nth(1)).toBeAttached();
    await list.selectOption({ index: 1 });
    await page.getByRole('button', { name: 'Load products', exact: true }).click();
    const card = page.locator('.product-face').first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.locator('.product-title')).toHaveCSS('font-weight', '500');
    await expect(card.locator('.product-title')).toHaveCSS('text-shadow', 'none');
    await expect(card).toHaveCSS('transform', 'none');
    const run = page.getByRole('button', { name: /^Run check \(/ });
    if (await run.isEnabled()) {
      await run.click();
      const dialog = page.getByRole('dialog', { name: 'Run check' });
      await expect(dialog.getByRole('button', { name: 'Top 10', exact: true })).toBeVisible();
      await expect(dialog.getByText('Refresh Steam data', { exact: true })).toHaveCount(admin ? 1 : 0);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }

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
      await menu.hover();
      await page.getByRole('menuitem', { name: 'Manual presets' }).click();
      await expect(page.getByRole('heading', { name: 'Manual check presets' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create preset' })).toBeEnabled();
      await expect(page.locator('steam-manual-presets-page [role="alert"]')).toHaveCount(0);
    } else {
      await page.goto('/admin/manual-presets');
      await expect(page).toHaveURL(/\/home$/);
      await page.goto('/automatic-queue');
      await expect(page).toHaveURL(/\/home$/);
    }

    // Use only read-only surfaces here. Edit forms and callbacks use isolated fixtures.
    const paths = ['/home', '/about', '/faq', '/external-link-disclosure', '/profile', '/feedback/send', '/manual-checks'];
    if (admin) {
      paths.push('/automatic-queue', '/admin/users', '/admin/manual-presets', '/admin/automation',
        '/admin/requests', '/games', '/game-urls', '/products', '/tags');
    }
    for (const path of paths) {
      await page.goto(path);
      await expect(page.locator('main.app-shell__content > router-outlet + *')).toBeAttached();
      expect(new URL(page.url()).pathname).toBe(path);
      const toggle = page.getByRole('button', { name: 'Dark theme' });
      for (const theme of ['light', 'dark']) {
        if (await toggle.getAttribute('aria-pressed') !== String(theme === 'dark')) await toggle.click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 850 });
          await expect(page.locator('.site-header')).toBeVisible();
          await expect(page.locator('.site-footer')).toBeVisible();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          expect.soft(overflow, path + ' ' + theme + ' ' + width).toBeLessThanOrEqual(1);
        }
      }
      await page.setViewportSize({ width: 1280, height: 850 });
    }
    await page.getByRole('link', { name: 'Logout' }).click();
    await expect(page.getByRole('link', { name: 'Login', exact: true })).toBeVisible();
  });
}
