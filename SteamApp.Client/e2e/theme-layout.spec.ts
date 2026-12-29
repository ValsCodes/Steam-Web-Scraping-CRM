import { expect, test } from './support/fixtures';
import { mockSteamApi, signIn } from './support/mock-api';

const publicPages = ['/home', '/about', '/faq', '/login', '/login/external?failed=1',
  '/external-link-disclosure', '/session-expired', '/missing-page'];
const signedInPages = ['/manual-checks', '/manual-checks/open-listing', '/profile',
  '/feedback/create', '/feedback/edit/1', '/feedback/send'];
const adminPages = ['/automatic-queue', '/admin/users', '/admin/manual-presets', '/admin/automation',
  '/admin/requests', ...['games', 'game-urls', 'products', 'tags'].flatMap(section =>
    ['/' + section, '/' + section + '/create', '/' + section + '/edit/1'])];

for (const [access, paths] of Object.entries({ public: publicPages, member: signedInPages, admin: adminPages })) {
  test(access + ' screens fit the viewport in both themes', async ({ page }) => {
    test.setTimeout(180_000);
    await mockSteamApi(page, access === 'admin' ? ['User', 'Admin'] : ['User']);
    if (access !== 'public') await signIn(page);

    for (const path of paths) {
      await page.goto(path);
      await expect(page.locator('main > router-outlet + *')).toBeAttached();
      await expect(page.locator('.site-footer a').first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      if (!path.includes('external?') && !path.includes('open-listing')) {
        expect.soft(new URL(page.url()).pathname, path).toBe(path);
      }
      const themeButton = page.getByRole('button', { name: 'Dark theme' });
      for (const theme of ['light', 'dark']) {
        if (await themeButton.getAttribute('aria-pressed') !== String(theme === 'dark')) await themeButton.click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        // Shared text sits on opaque panels or inherits the nearest painted background.
        const contrastIssues = await page.evaluate(() => {
          function luminance(value: string) {
            const channels = value.match(/[0-9.]+/g)!.slice(0, 3).map(Number).map(channel => {
              const c = channel / 255;
              return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
            });
            return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
          }

          const selectors = ['.site-header__nav > a', '.site-header__session a', '.site-header__user',
            '.site-footer a', '.site-footer__meta', '.site-footer__brand p', '.site-footer__brand h3',
            '.profile-page__header p', '.profile-panel h3', '.profile-panel label', '.profile-panel p'];
          return selectors.filter(selector => Array.from(document.querySelectorAll<HTMLElement>(selector)).some(el => {
            if (!el.getClientRects().length) return false;
            let surface: HTMLElement | null = el;
            while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
            if (!surface) return false;
            const fg = luminance(getComputedStyle(el).color);
            const bg = luminance(getComputedStyle(surface).backgroundColor);
            const ratio = (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
            return ratio < 4.5;
          }));
        });
        expect.soft(contrastIssues, path + ' ' + theme).toEqual([]);
        for (const width of [1280, 390]) {
          await page.setViewportSize({ width, height: 850 });
          const report = await page.evaluate(() => {
            const overflow = document.documentElement.scrollWidth - innerWidth;
            const clipped = Array.from(document.querySelectorAll<HTMLElement>('.site-header a, .site-footer a, .site-footer__meta'))
              .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent?.trim());
            return { overflow, clipped };
          });
          expect.soft(report, path + ' ' + theme + ' ' + width).toEqual({ overflow: 0, clipped: [] });
        }
        await page.setViewportSize({ width: 1280, height: 850 });
      }
    }
  });
}
