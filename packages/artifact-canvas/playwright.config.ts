import '../../scripts/test-run-temp.mjs'; // first: this run's temp folder (#2293)
import { defineConfig } from '@playwright/test';

/**
 * Real-browser regression harness (spec 1380, plan phase 2). jsdom cannot express CSS
 * fragmentation, so the load-bearing spike findings — protection rects, tall-block caps,
 * per-fragment prose rects, self-bounding — are asserted against real Chromium layout here.
 * The webServer is the package's own vite `examples/` page in fixture mode; global setup loads it
 * once, so Vite's first compile of it is done before any test starts (#2381).
 */
export default defineConfig({
  testDir: './playwright',
  globalSetup: './playwright/global-setup.ts',
  fullyParallel: true,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    viewport: { width: 1600, height: 900 },
    baseURL: 'http://localhost:5199',
  },
  webServer: {
    command: 'pnpm exec vite examples --port 5199 --strictPort',
    port: 5199,
    reuseExistingServer: !process.env.CI,
  },
});
