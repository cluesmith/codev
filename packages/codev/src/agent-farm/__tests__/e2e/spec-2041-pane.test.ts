/**
 * Spec 2041 (plan phase 9): the Machine Manager pane, built and served by a real test Tower, mounted
 * on a bare page before phase 10's landing page hosts it. Runs only through
 * `playwright.machine-manager.config.ts`: a fresh Tower on a throwaway port, running the stub Machine
 * Manager.
 *
 * The page is a fixture on the Tower's own origin (Playwright answers its URL), under the CSP
 * Codev Cloud's proxy sends, minus nothing the spec allows. It loads `pane/machine-manager-pane.css`
 * and `pane/machine-manager-pane.js` from Tower by relative URL, mounts the pane, and hands it
 * `/api/status`'s `machineManager` on a poll, as the landing page will. It proves that:
 *
 * - the bundle adds exactly one global, `codevMachineManagerPane`, and runs with no CSP violation
 *   (no `eval`, no `new Function`, same-origin socket);
 * - the pane shows the Machine Manager's state, and its terminal connects to the stub's terminal,
 *   by a socket path built from the page's directory (not appended to the fixture's file name);
 * - Start works through `/api/machine-manager/*`, and the terminal follows the new session. Spec 2045
 *   (R16) took Stop and Restart off the pane: it offers Start only while the Machine Manager is not
 *   running, so the test stops it through the route, as `afx manager stop` does;
 * - the built pane is exactly its two files, and a static scan of them, as Tower serves them,
 *   finds no `eval`, no `Function` constructor and no `data:` font (the browser check above
 *   covers only the code that ran).
 *
 * The key is the one Tower injects into its own page, kept by that page in the browser, as a
 * person's browser keeps it; the test process never reads a key. The fixture puts it where Tower puts it
 * in the landing page (`window.__CODEV_TOWER_KEY__`), since a terminal's socket offers only a key the
 * page was served with (Issue #2403).
 */

import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { CLOUD_CSP, DATA_FONT_PATTERNS } from './prefix-stand-in.js';

const FIXTURE = 'machine-manager-pane-fixture.html';

const FIXTURE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Machine Manager pane fixture</title>
<script>
  // The landing page that hosts the pane is served by Tower with its key; this one copies the key its
  // origin keeps into the same place (Issue #2403: a terminal's socket offers only a served key).
  window.__CODEV_TOWER_KEY__ = localStorage.getItem('codev-tower-key');
  window.__violations = [];
  document.addEventListener('securitypolicyviolation', (e) => {
    window.__violations.push(e.violatedDirective + ' ' + e.blockedURI);
  });
  window.__globalsBefore = Object.getOwnPropertyNames(window);
</script>
<link rel="stylesheet" href="pane/machine-manager-pane.css">
</head>
<body style="margin:0">
<div id="pane" style="width:960px;height:640px"></div>
<script src="pane/machine-manager-pane.js"></script>
<script>
  window.__globalsAdded = Object.getOwnPropertyNames(window)
    .filter((name) => name !== '__globalsBefore' && !window.__globalsBefore.includes(name));
</script>
<script>
  (() => {
    const pane = window.codevMachineManagerPane;
    const poll = async () => {
      const response = await fetch('./api/status', { headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') } });
      if (response.ok) pane.update((await response.json()).machineManager);
    };
    pane.mount(document.getElementById('pane'));
    void poll();
    setInterval(() => { void poll(); }, 1000);
  })();
</script>
</body>
</html>
`;

const LIVE = /^(Starting|Running|Not ready)/;

interface Observed {
  sockets: string[];
  frames: string[];
  pageErrors: string[];
}

/** Open Tower's own page (which keeps its key), then the fixture on the same origin. */
async function openFixture(page: Page): Promise<Observed> {
  const observed: Observed = { sockets: [], frames: [], pageErrors: [] };
  await page.goto('/');
  await page.waitForFunction(() => localStorage.getItem('codev-tower-key') !== null);
  await page.route(`**/${FIXTURE}`, (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    headers: { 'Content-Security-Policy': CLOUD_CSP },
    body: FIXTURE_HTML,
  }));
  page.on('pageerror', (error) => observed.pageErrors.push(error.message));
  page.on('websocket', (socket) => {
    observed.sockets.push(socket.url());
    socket.on('framereceived', ({ payload }) => {
      observed.frames.push(typeof payload === 'string' ? payload : payload.toString('utf8'));
    });
  });
  await page.goto(`/${FIXTURE}`);
  return observed;
}

/** The Machine Manager's terminal id, read in the page with the page's key. */
async function machineManagerTerminalId(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const response = await fetch('./api/machine-manager', { headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' } });
    return ((await response.json()) as { terminalId: string | null }).terminalId;
  });
}

/** The pane as the package carries it: `copy-dashboard` copies apps/web/dist, pane/ included. */
const PANE_DIST = path.resolve(import.meta.dirname, '../../../../dashboard-dist/pane');

test.describe('Spec 2041 — the Machine Manager pane on a bare page', () => {
  test('the built pane is exactly two files, with no eval, no Function constructor and no data: fonts', async ({ request }) => {
    expect(fs.readdirSync(PANE_DIST).sort()).toEqual(['machine-manager-pane.css', 'machine-manager-pane.js']);

    // Keyless, as the page's <script> and <link> tags ask for them.
    const script = await request.get('/pane/machine-manager-pane.js');
    const styles = await request.get('/pane/machine-manager-pane.css');
    expect(script.status()).toBe(200);
    expect(styles.status()).toBe(200);
    const js = await script.text();
    const css = await styles.text();

    expect(js).not.toMatch(/\beval\s*\(/);
    expect(js).not.toMatch(/\bFunction\s*\(/);
    for (const text of [js, css]) {
      for (const pattern of DATA_FONT_PATTERNS) expect(text).not.toMatch(pattern);
    }
    // One script: nothing it would load beside itself.
    expect(js).not.toMatch(/\bimport\s*\(/);
  });

  test('renders the state, connects its terminal to the stub, offers no control while it runs, and Start works', async ({ page }) => {
    const observed = await openFixture(page);
    const pane = page.locator('.codev-mm-pane');
    // The pane's state line (the terminal's connection icon is a status region of its own).
    const status = pane.locator('.codev-mm-pane__status');
    await expect(status).toHaveAttribute('role', 'status');
    // The Machine Manager's controls (its terminal has buttons of its own; the pane's + Shell in its
    // line, Spec 2225, is not one of them).
    const controls = pane.locator('.codev-mm-pane__header .codev-mm-pane__controls').getByRole('button');

    // One global, and nothing the cloud's CSP refuses.
    expect(await page.evaluate(() => (window as unknown as { __globalsAdded: string[] }).__globalsAdded)).toEqual(['codevMachineManagerPane']);

    // The state from the page's poll, and the terminal for it.
    await expect(status).toHaveText(LIVE, { timeout: 30_000 });
    await expect(pane.locator('.terminal-container')).toBeVisible();
    const firstId = await machineManagerTerminalId(page);
    expect(firstId).not.toBeNull();

    // Its socket: from the page's directory, to the Machine Manager's terminal, carrying the stub's output
    // (`kind` names the window to Tower, Spec 2202).
    const origin = new URL(page.url()).host;
    await expect.poll(() => observed.sockets).toContain(`ws://${origin}/ws/terminal/${firstId}?kind=dashboard`);
    await expect.poll(() => observed.frames.join(''), { timeout: 15_000 }).toContain('stub machine manager');
    expect(observed.sockets.some((url) => url.includes(FIXTURE))).toBe(false);

    // Running: no control at all (R16).
    await expect(controls).toHaveCount(0);

    // Stopped through the route: the pane says so, offers Start, and has no terminal.
    const stopped = await page.evaluate(async () => {
      const response = await fetch('./api/machine-manager/stop', { method: 'POST', headers: { 'codev-tower-key': localStorage.getItem('codev-tower-key') ?? '' } });
      return response.status;
    });
    expect(stopped).toBe(200);
    await expect(status).toHaveText(/^Stopped/);
    await expect(controls).toHaveText(['Start']);
    await expect(pane.locator('.terminal-container')).toHaveCount(0);

    // Start: a new session, and the terminal follows it.
    const framesBefore = observed.frames.length;
    await pane.getByRole('button', { name: 'Start' }).click();
    await expect(status).toHaveText(LIVE, { timeout: 30_000 });
    await expect(pane.locator('.terminal-container')).toBeVisible();
    const secondId = await machineManagerTerminalId(page);
    expect(secondId).not.toBeNull();
    expect(secondId).not.toBe(firstId);
    await expect.poll(() => observed.sockets).toContain(`ws://${origin}/ws/terminal/${secondId}?kind=dashboard`);
    await expect.poll(() => observed.frames.slice(framesBefore).join(''), { timeout: 15_000 }).toContain('stub machine manager');
    await expect(controls).toHaveCount(0);

    expect(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);
    expect(observed.pageErrors).toEqual([]);
  });
});
