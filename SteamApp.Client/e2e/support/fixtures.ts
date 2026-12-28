import { test as base, expect } from '@playwright/test';

type BrowserChecks = {
  expectApiError: (method: string, path: string, status: number) => void;
};

export const test = base.extend<BrowserChecks>({
  expectApiError: [async ({ page, baseURL }, use, testInfo) => {
    const expected = new Set<string>();
    const problems: string[] = [];
    const intendedStatuses = new Set<number>();
    const consoleErrors: string[] = [];
    const origin = new URL(baseURL!).origin;
    const api = 'https://localhost:7443';
    const safePath = (url: string) => new URL(url).pathname.replace(/\d{6,}/g, ':id');

    page.on('pageerror', error => problems.push(`Uncaught ${error.name}`));
    page.on('console', message => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text().match(/status of \d{3}/)?.[0] ?? 'Unexpected browser console error');
      }
    });
    page.on('requestfailed', request => {
      const reason = request.failure()?.errorText;
      if (reason !== 'net::ERR_ABORTED') {
        problems.push(`${request.method()} ${safePath(request.url())} ${reason}`);
      }
    });
    page.on('response', response => {
      if (response.status() < 400) return;
      const key = `${response.request().method()} ${safePath(response.url())} ${response.status()}`;
      if (expected.delete(key)) {
        intendedStatuses.add(response.status());
      } else {
        problems.push(key);
      }
    });

    // Keep an unmocked mutation from reaching a development database or an external provider.
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      // Angular may inline the stylesheet in the development server's index.
      if (url.origin === 'https://fonts.gstatic.com' && request.resourceType() === 'font') {
        return route.fulfill({ status: 204 });
      }
      if (url.origin === 'https://fonts.googleapis.com' && request.resourceType() === 'stylesheet') {
        await route.fulfill({ contentType: 'text/css', body: '' });
        return;
      }
      if (url.origin === origin && ['GET', 'HEAD'].includes(request.method())) {
        await route.continue();
        return;
      }
      problems.push(`Blocked unhandled ${request.method()} ${url.origin === api ? 'API' : 'external'} request`);
      await route.abort('blockedbyclient');
    });

    await use((method, path, status) => expected.add(`${method} ${path} ${status}`));
    for (const message of consoleErrors) {
      if ([...intendedStatuses].some(status => message.includes(`status of ${status}`))) continue;
      problems.push(message.slice(0, 180));
    }
    problems.push(...[...expected].map(key => 'Missing expected response: ' + key));
    if (problems.length) {
      await testInfo.attach('browser-failures', { body: problems.join('\n'), contentType: 'text/plain' });
    }
    expect(problems, 'Browser console and network failures').toEqual([]);
  }, { auto: true }],
});

export { expect };
