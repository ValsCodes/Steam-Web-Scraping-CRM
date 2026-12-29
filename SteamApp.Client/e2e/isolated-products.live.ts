import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import type { AutomaticQueueRun } from '../src/app/models/automatic-queue.model';
import type { ManualCheckRunDetail } from '../src/app/models/manual-check.model';

const client = 'https://localhost:4300';
const developmentApi = 'https://localhost:7443';

// Observe the application's existing status polling. Additional requests compete with the UI rate limit.
async function completed<T>(page: Page, path: string): Promise<T> {
  const response = await page.waitForResponse(async result =>
    result.request().method() === 'GET' && new URL(result.url()).pathname === '/api/' + path &&
    result.ok() && (await result.json()).status === 'Succeeded', { timeout: 35_000 });
  return response.json();
}

async function startSelected(page: Page, start: Locator, path: RegExp, once: boolean): Promise<number> {
  const requested = page.waitForResponse(r => r.request().method() === 'POST' && path.test(new URL(r.url()).pathname));
  const confirmation = page.waitForEvent('dialog');
  const clicked = start.click();
  const dialog = await confirmation;
  const message = dialog.message();
  if (once) {
    await dialog.accept();
  } else {
    await dialog.dismiss();
  }
  await clicked;
  expect(message).toMatch(/once/);
  const accepted = await requested;
  expect(accepted.status()).toBe(202);
  return (await accepted.json()).runId;
}

async function signInFixture(page: Page, context: BrowserContext) {
  const api = process.env['STEAMAPP_FIXTURE_API'];
  const gate = process.env['STEAMAPP_FIXTURE_GATE'];
  const username = process.env['STEAMAPP_FIXTURE_NAME'];
  const password = process.env['STEAMAPP_FIXTURE_PASSWORD'];
  if (!password || !username || !api || !gate || !/^https:\/\/localhost:\d+$/.test(api)) {
    throw new Error('Start this workflow from PendingProductBrowserTests.');
  }

  page.setDefaultTimeout(15_000);
  const failures: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') failures.push('Browser console error');
  });
  page.on('pageerror', error => failures.push(error.name));
  page.on('requestfailed', request => {
    const reason = request.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED') failures.push(request.method() + ' ' + reason);
  });
  page.on('response', response => {
    if (response.status() >= 400) failures.push(response.status() + ' ' + new URL(response.url()).pathname);
  });

  // Send every API call to the disposable Kestrel instance. Never fall through to the regular catalog.
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === developmentApi) return route.continue({ url: api + url.pathname + url.search });
    if (url.origin === client && route.request().method() === 'GET') return route.continue();
    if (url.origin === 'https://fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    return route.abort();
  });

  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const navigate = (name: string) => page.getByRole('link', { name, exact: true }).first().click();
  await page.goto('/login');
  await page.getByLabel('Email or username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  const login = page.waitForResponse(r =>
    r.request().method() === 'POST' && new URL(r.url()).pathname.toLowerCase() === '/api/auth/login');
  await button('Log in').click();
  const response = await login;
  expect(response.status()).toBe(200);
  const token: string = (await response.json()).token;
  await expect(page).toHaveURL(/\/home$/);

  // Use the fixture user's own API views to corroborate UI state and worker outcomes.
  const read = async <T>(path: string): Promise<T> => {
    const result = await page.request.get(api + '/api/' + path, { headers: { Authorization: 'Bearer ' + token } });
    expect(result.status(), path).toBe(200);
    return result.json();
  };
  const updateListingLimit = async (runId: number, listingLimit: number) => {
    const result = await page.request.put(api + '/api/manual-checks/runs/' + runId + '/listing-limit', {
      headers: { Authorization: 'Bearer ' + token },
      data: { listingLimit },
    });
    expect(result.status()).toBe(200);
  };
  return { button, navigate, read, gate, failures, updateListingLimit };
}

test('skips and saved exclusions across manual runs and repeated queue blocks', async ({ page, context }) => {
  const { button, navigate, read, gate, failures, updateListingLimit } = await signInFixture(page, context);
  const pending = page.getByText('Queue · Pending and skipped', { exact: true });
  const product = (name: string) => page.locator('details .item').filter({ hasText: name });
  const temporary = product('Sample wrench');
  const persistent = product('Sample clamp');
  const skip = 'Skip for this run';
  const exclude = 'Exclude until restored';
  const restore = 'Remove saved exclusion';

  const saved = () => read<number[]>('manual-checks/exclusions/1');
  const savePersistent = async () => {
    await persistent.getByRole('button', { name: exclude }).click();
    await expect(persistent.getByRole('button', { name: restore })).toBeVisible();
    expect(await saved()).toEqual([4]);
  };

  try {
    await test.step('Skip, exclude and restore while paused, then resume', async () => {
      await navigate('Product Scanner');
      await expect(button('History')).toBeVisible();
      if (!await pending.count()) {
        await button('History').click();
        await button('Load').first().click();
      }
      await pending.click();
      await temporary.getByRole('button', { name: skip }).click();
      await expect(temporary.getByText('Skipped', { exact: true })).toBeVisible();
      expect(await saved()).toEqual([]);
      await temporary.getByRole('button', { name: 'Requeue' }).click();
      await expect(temporary.getByRole('button', { name: skip })).toBeEnabled();
      await temporary.getByRole('button', { name: exclude }).click();
      await expect(temporary.getByRole('button', { name: restore })).toBeVisible();
      expect(await saved()).toEqual([3]);
      await temporary.getByRole('button', { name: restore }).click();
      await expect(temporary.getByRole('button', { name: 'Requeue' })).toBeEnabled();
      await expect(temporary.getByText('Skipped', { exact: true })).toBeVisible();
      expect(await saved()).toEqual([]);
      await savePersistent();

      await updateListingLimit(1, 25);
      expect((await read<ManualCheckRunDetail>('manual-checks/runs/1')).setup.listingLimit).toBe(25);
      const completion = completed<ManualCheckRunDetail>(page, 'manual-checks/runs/1');
      await button('Resume check').click();
      writeFileSync(gate, 'ready', { flag: 'wx' });
      const resumed = await completion;
      expect(resumed.setup.listingLimit).toBe(25);
      expect(resumed.skippedProducts).toBe(2);
      expect(resumed.results.productTraces.map(product => product.productId)).toEqual([1]);

      const card = page.locator('div').filter({ has: button('Favorite Sample clamp') })
        .filter({ has: button('Product actions') }).last();
      await card.getByRole('button', { name: 'Product actions' }).click();
      await expect(page.getByRole('menuitem', { name: /Restore for future checks/ })).toBeVisible();
      await page.locator('.cdk-overlay-backdrop').click();
    });

    for (const once of [true, false]) {
      await test.step(once ? 'Check the manual selection once' : 'Apply saved exclusions to the next check', async () => {
        await navigate('Home');
        await navigate('Product Scanner');
        await page.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ index: 1 });
        await page.getByRole('combobox', { name: 'Product List' }).selectOption({ index: 1 });
        await button('Load products').click();
        await page.getByRole('checkbox', { name: 'Select all matches', exact: true }).check();
        await button('Run selected (3)').click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('select[name="manualCheckPreset"]').selectOption({ label: 'Fixture preset' });
        const start = dialog.getByRole('button', { name: 'Start check', exact: true });
        const id = await startSelected(page, start, /^\/api\/manual-checks\/runs$/, once);
        const run = await completed<ManualCheckRunDetail>(page, 'manual-checks/runs/' + id);
        expect(run.results.productTraces.some(item => item.productId === 3)).toBe(true);
        expect(run.results.productTraces.some(item => item.productId === 4)).toBe(once);
        expect(await saved()).toEqual([4]);
      });
    }

    rmSync(gate);
    await navigate('Automatic Queue');
    const run = page.getByRole('button', { name: /^Run$|play_arrowRun/ });
    const launch = async (once: boolean) => {
      await page.getByRole('button', { name: /Isolated check/ }).click();
      return startSelected(page, run, /^\/api\/automatic-check-queues\/\d+\/runs$/, once);
    };
    const verifyBlocks = async (id: number, checked: number[]) => {
      const queue = await completed<AutomaticQueueRun>(page, 'automatic-check-queues/runs/' + id);
      expect(queue.blocks).toHaveLength(2);
      for (const block of queue.blocks) {
        expect(block.skippedProducts).toBe(3 - checked.length);
        expect(block.manualCheckRunId).not.toBeNull();
        const child = await read<ManualCheckRunDetail>('manual-checks/runs/' + block.manualCheckRunId);
        expect(child.skippedProducts).toBe(3 - checked.length);
        expect(child.results.productTraces.map(item => item.productId).sort()).toEqual(checked);
      }
      await expect(run).toBeEnabled();
      expect(await saved()).toEqual([4]);
    };

    await test.step('Restore a manual exclusion and skip another product across both queue blocks', async () => {
      const id = await launch(false);
      await pending.click();
      await persistent.getByRole('button', { name: restore }).click();
      await expect(persistent.getByRole('button', { name: skip })).toBeEnabled();
      expect(await saved()).toEqual([]);
      await temporary.getByRole('button', { name: skip }).click();
      await expect(temporary.getByText('Skipped', { exact: true })).toBeVisible();
      expect(await saved()).toEqual([]);
      await savePersistent();
      writeFileSync(gate, 'ready', { flag: 'wx' });
      await verifyBlocks(id, [1]);
    });
    await test.step('Check exclusions once in both blocks', async () => {
      await verifyBlocks(await launch(true), [1, 3, 4]);
    });
    await test.step('The next queue restores ordinary checks and retains only saved exclusions', async () => {
      await verifyBlocks(await launch(false), [1, 3]);
    });
  } finally {
    if (failures.length) {
      await test.info().attach('browser-errors', { body: failures.join('\n'), contentType: 'text/plain' });
    }
  }
  expect(failures).toEqual([]);
});

test('personal order survives reload and updates the active queue', async ({ page, context }) => {
  const { navigate, read, gate, failures } = await signInFixture(page, context);
  await navigate('Automatic Queue');
  const run = page.getByRole('button', { name: /^Run$|play_arrowRun/ });
  await page.getByRole('button', { name: /Isolated check/ }).click();
  const started = page.waitForResponse(r => r.request().method() === 'POST' &&
    /^\/api\/automatic-check-queues\/\d+\/runs$/.test(new URL(r.url()).pathname));
  await run.click();
  const response = await started;
  expect(response.status()).toBe(202);
  const runPath = 'automatic-check-queues/runs/' + (await response.json()).runId;
  await expect(page.locator('.queue-block__state').first()).toHaveText('Running');

  const scanner = await context.newPage();
  const loadCards = async () => {
    await scanner.getByRole('combobox', { name: 'Game', exact: true }).selectOption({ index: 1 });
    await scanner.getByRole('combobox', { name: 'Product List' }).selectOption({ index: 1 });
    await scanner.getByRole('button', { name: 'Load products', exact: true }).click();
  };
  await scanner.goto('/manual-checks');
  await loadCards();
  const names = scanner.locator('[data-card-index] strong').filter({ hasText: /^\s*\d+\. / });
  await expect(names).toHaveText(['1. Rocket Launcher', '2. Sample wrench', '3. Sample clamp']);
  const save = scanner.waitForResponse(r => r.request().method() === 'PUT' &&
    new URL(r.url()).pathname === '/api/game-url-products/1/order');
  await scanner.getByRole('button', { name: 'Move Sample clamp', exact: true }).click();
  await scanner.getByRole('dialog', { name: 'Move product' }).getByRole('button', { name: 'Top' }).click();
  expect((await save).ok()).toBe(true);
  await scanner.reload();
  await loadCards();
  await expect(names).toHaveText(['1. Sample clamp', '2. Rocket Launcher', '3. Sample wrench']);
  await scanner.close();
  await expect(page.locator('.queue-block__state').first()).toHaveText('Running');
  const completion = completed<AutomaticQueueRun>(page, runPath);
  writeFileSync(gate, 'ready', { flag: 'wx' });
  const finished = await completion;
  expect(finished.blocks).toHaveLength(2);
  const processed: number[][] = [];
  for (const block of finished.blocks) {
    expect(block.skippedProducts).toBe(0);
    const child = await read<ManualCheckRunDetail>('manual-checks/runs/' + block.manualCheckRunId);
    expect(child.skippedProducts).toBe(0);
    processed.push(child.results.productTraces.map(item => item.productId));
  }
  expect(processed).toEqual([[1, 4, 3], [4, 1, 3]]);
  expect(failures).toEqual([]);
});
