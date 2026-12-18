import '../../scripts/test-run-temp.mjs'; // first: this run's temp folder (#2293)
import { defineConfig } from '@playwright/test';

/**
 * Real-browser regressions for the dashboard terminal (Issue #1883). jsdom has
 * no IME, so mobile keyboard edits are driven through Chromium's own IME
 * pipeline (CDP) against the real xterm.js and the real Terminal component.
 * The webServer is this package's vite dev server; the fixture page mounts the
 * Terminal over a fake PTY socket.
 *
 * Spec 2136: the conversation view's scenarios (`conversation-*.spec.ts`) run
 * against the stub Tower the dev server serves when `CODEV_WEB_FIXTURES=1`
 * (`playwright/fixture/stub-tower.ts`). With `CONVERSATION_ALL_BROWSERS=1` they
 * run in Firefox and WebKit as well: once before a PR that changes the view, not
 * on every PR (plan phase 8).
 */
const CONVERSATION_SPECS = ['conversation-view.spec.ts', 'conversation-items.spec.ts', 'conversation-live.spec.ts', 'conversation-input.spec.ts', 'conversation-codex.spec.ts'];
const otherBrowsers = process.env.CONVERSATION_ALL_BROWSERS === '1'
  ? (['firefox', 'webkit'] as const).map(browserName => ({ name: browserName, testMatch: CONVERSATION_SPECS, use: { browserName } }))
  : [];

export default defineConfig({
  testDir: './playwright',
  // Loads each fixture page once, so Vite's first compile of it is done before any test starts (#2381).
  globalSetup: './playwright/global-setup.ts',
  reporter: 'list',
  use: {
    browserName: 'chromium',
    baseURL: 'http://localhost:5197',
  },
  projects: [
    { name: 'chromium', testIgnore: ['terminal-in-agent-pane.spec.ts'] },
    // Spec 2136: the terminal suites again, unchanged, with the fixture's Terminal inside AgentPane and
    // the conversation view's setting off, as the dashboard draws every agent tab now
    // (`fixture/terminal.tsx`).
    {
      name: 'terminal-in-agent-pane',
      testMatch: ['terminal-in-agent-pane.spec.ts', 'ime-replace.spec.ts', 'replay-and-dropped-keys.spec.ts'],
      use: {
        storageState: {
          cookies: [],
          origins: [{ origin: 'http://localhost:5197', localStorage: [{ name: 'codev.fixture.terminalIn', value: 'agent-pane' }] }],
        },
      },
    },
    ...otherBrowsers,
  ],
  webServer: {
    command: 'pnpm exec vite --port 5197 --strictPort',
    port: 5197,
    reuseExistingServer: !process.env.CI,
    env: { CODEV_WEB_FIXTURES: '1' },
  },
});
