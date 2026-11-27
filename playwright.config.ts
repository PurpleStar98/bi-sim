import { defineConfig, devices } from '@playwright/test';

// Browser: vorinstalliertes Chromium nutzen, falls vorhanden (sonst "npx playwright install chromium")
import fs from 'node:fs';
const exe = process.env.PW_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60000,
  retries: 0,
  use: {
    baseURL: 'http://localhost:4173',
    trace: 'off',
    launchOptions: { executablePath: exe, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: true },
  projects: [
    { name: 'smartphone', use: { ...devices['Pixel 7'] } },
    { name: 'desktop', use: { viewport: { width: 1366, height: 860 } } },
  ],
});
