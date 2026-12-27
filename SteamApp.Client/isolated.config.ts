import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { defineConfig, devices } from '@playwright/test';

setDefaultCACertificates([...new Set([...getCACertificates('default'), ...getCACertificates('system')])]);

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/isolated-products.live.ts',
  workers: 1,
  retries: 0,
  timeout: 120_000,
  outputDir: 'test-results/isolated-products',
  reporter: 'list',
  webServer: {
    command: 'npm start',
    url: 'https://localhost:4300/login',
    reuseExistingServer: true,
    timeout: 180_000,
  },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'https://localhost:4300',
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    trace: 'off',
  },
});
