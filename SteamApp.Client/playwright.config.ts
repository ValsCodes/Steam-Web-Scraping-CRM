import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { defineConfig, devices } from '@playwright/test';

// The development certificate is trusted by Windows. Node's bundled roots omit it.
setDefaultCACertificates([...new Set([...getCACertificates('default'), ...getCACertificates('system')])]);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 2 : 0,
  reporter: process.env['CI'] ? 'github' : 'list',
  timeout: 45_000,
  use: {
    baseURL: 'https://localhost:4300',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
  },
  webServer: [
    {
      command: 'dotnet run --project ../SteamApp.Server/SteamApp.WebAPI/SteamApp.WebAPI.csproj --launch-profile https',
      // A protected GET returns 401 when routing and authorization are ready.
      url: 'https://localhost:7443/api/manual-checks/runs',
      reuseExistingServer: !process.env['CI'],
      timeout: 180_000,
      stdout: 'ignore',
      stderr: 'ignore',
    },
    {
      command: 'npm start',
      url: 'https://localhost:4300/login',
      reuseExistingServer: !process.env['CI'],
      timeout: 180_000,
    },
  ],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
});
