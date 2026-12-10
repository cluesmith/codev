/**
 * Issue #2193: the Tower page's Try now, in a real browser.
 *
 * A registered Tower that another Tower displaced, that the service refuses as rate limited, or
 * whose link flaps, offered only Connect, and Connect opened the new-registration form. Each of
 * those states now offers Try now, which retries this Tower's registration at once (the body-less
 * `POST /api/tunnel/connect`) and says how the try ended, and Re-register…, the new registration,
 * under its own name. A Tower that is not registered or was deregistered keeps Connect alone, and
 * a connected one shows neither.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower (never port 4100,
 * never reused). The tunnel's status and the retry's answer are route mocks; the page comes from
 * the Tower.
 *
 * The Overview's machine line names each state in short (its own one-line label, not the notice):
 * rate limited and flapping, which are not states of their own, fell through to plain
 * "Codev Cloud disconnected" before.
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts bugfix-2193
 */

import { test, expect, type Page, type Request } from '@playwright/test';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;

const REGISTERED = {
  registered: true,
  uptime: null,
  towerId: 'tw-2193',
  towerName: 'scratch-2193',
  serverUrl: 'https://cloud.example.invalid',
  accessUrl: null,
  hostname: 'scratch-host',
};
const IN_30_MIN = new Date(Date.now() + 30 * 60_000).toISOString();

const STATES: Record<string, Record<string, unknown>> = {
  displaced: {
    ...REGISTERED,
    state: 'displaced',
    lastFailure: 'displaced',
    displaced: { since: new Date(Date.now() - 5 * 60_000).toISOString(), tries: 1 },
    nextAttemptAt: IN_30_MIN,
    notice: "Another Tower signed in with this registration. Once it is gone, try again at once: 'afx tower connect --retry', or Try now on this Tower's page.",
  },
  'rate limited': {
    ...REGISTERED,
    state: 'disconnected',
    lastFailure: 'auth rejected: rate_limited',
    nextAttemptAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    notice: "The service is refusing this Tower's sign-ins for now (rate limited). Once it is gone, try again at once: 'afx tower connect --retry', or Try now on this Tower's page.",
  },
  flapping: {
    ...REGISTERED,
    state: 'disconnected',
    lastFailure: 'closed by the service (4000)',
    flapping: { closes: 3, since: new Date(Date.now() - 10 * 60_000).toISOString() },
    nextAttemptAt: new Date(Date.now() + 8_000).toISOString(),
    notice: "The link to the service keeps dropping. Once it is gone, try again at once: 'afx tower connect --retry', or Try now on this Tower's page.",
  },
};

/** Serve this tunnel status; record every connect the page sends and answer it with `answer`. */
async function mockTunnel(page: Page, status: Record<string, unknown>, answer: Record<string, unknown> = {}): Promise<Request[]> {
  const connects: Request[] = [];
  await page.route('**/api/tunnel/status', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(status) }),
  );
  await page.route('**/api/tunnel/connect', (route) => {
    connects.push(route.request());
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
  });
  return connects;
}

const cloud = (page: Page) => page.locator('#cloud-status');
const tryNow = (page: Page) => cloud(page).getByRole('button', { name: 'Try now', exact: true });
const reRegister = (page: Page) => cloud(page).getByRole('button', { name: 'Re-register…', exact: true });
const connect = (page: Page) => cloud(page).getByRole('button', { name: 'Connect', exact: true });

for (const [name, status] of Object.entries(STATES)) {
  test.describe(`issue #2193: a ${name} Tower`, () => {
    test('offers Try now beside Re-register…, and no Connect', async ({ page }) => {
      await mockTunnel(page, status);
      await page.goto(TOWER_URL);
      await expect(tryNow(page)).toBeVisible({ timeout: 10_000 });
      await expect(reRegister(page)).toBeVisible();
      await expect(connect(page)).toHaveCount(0);
      // The Tower's own words, which name the remedy, are the status line's hover title.
      await expect(cloud(page).locator('.cloud-status')).toHaveAttribute('title', /'afx tower connect --retry', or Try now/);
    });

    test('Try now retries this registration, with no form, and says it connected', async ({ page }) => {
      const connects = await mockTunnel(page, status, { success: true, tried: true, state: 'connected', lastFailure: null });
      await page.goto(TOWER_URL);
      await tryNow(page).click();

      await expect(page.locator('#toast-container .toast.success')).toHaveText('Connected to Codev Cloud');
      expect(connects).toHaveLength(1);
      expect(connects[0].method()).toBe('POST');
      expect(connects[0].postData()).toBeNull();
      await expect(page.locator('#connect-dialog')).not.toBeVisible();
    });
  });
}

test.describe('issue #2193: what a try that fails says', () => {
  test('a try refused again says why', async ({ page }) => {
    await mockTunnel(page, STATES['rate limited'], {
      success: true,
      tried: true,
      state: 'disconnected',
      lastFailure: 'auth rejected: rate_limited',
      nextAttemptAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    await page.goto(TOWER_URL);
    await tryNow(page).click();
    await expect(page.locator('#toast-container .toast.error')).toHaveText('Not connected: auth rejected: rate_limited');
  });
});

test.describe('issue #2193: Re-register… is the new registration', () => {
  test('opens the registration form and sends nothing', async ({ page }) => {
    const connects = await mockTunnel(page, STATES.displaced);
    await page.goto(TOWER_URL);
    await reRegister(page).click();
    await expect(page.locator('#connect-dialog')).toBeVisible();
    await expect(page.locator('#connect-dialog h3')).toContainText('Connect to Codev Cloud');
    expect(connects).toHaveLength(0);
  });
});

test.describe('issue #2193: states with nothing to try again', () => {
  test('a Tower that is not registered has Connect alone', async ({ page }) => {
    await mockTunnel(page, { registered: false, state: 'disconnected', hostname: 'scratch-host' });
    await page.goto(TOWER_URL);
    await expect(connect(page)).toBeVisible({ timeout: 10_000 });
    await expect(tryNow(page)).toHaveCount(0);
    await expect(reRegister(page)).toHaveCount(0);
  });

  test('a connected Tower has no Try now', async ({ page }) => {
    await mockTunnel(page, { ...REGISTERED, state: 'connected', uptime: 60_000, lastFailure: null, accessUrl: 'https://cloud.example.invalid/t/scratch-2193/' });
    await page.goto(TOWER_URL);
    await expect(cloud(page).getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 10_000 });
    await expect(tryNow(page)).toHaveCount(0);
  });
});

test.describe("issue #2193: the Overview's machine line names the state in short", () => {
  const machineLine = (page: Page) => page.getByRole('tabpanel', { name: 'Overview' }).getByRole('list', { name: 'The machine' });
  const cloudFigure = (page: Page) => machineLine(page).getByRole('listitem').filter({ hasText: /Codev Cloud/ });

  const LINE: Array<[string, Record<string, unknown>, string]> = [
    ['displaced', STATES.displaced, 'Codev Cloud disconnected: another Tower took this registration'],
    ['rate limited', STATES['rate limited'], 'Codev Cloud disconnected: rate limited'],
    ['flapping', STATES.flapping, 'Codev Cloud flapping: dropped 3 times'],
    ['flapping, up for now,', { ...STATES.flapping, state: 'connected', uptime: 20_000, lastFailure: null, nextAttemptAt: null }, 'Codev Cloud flapping: dropped 3 times'],
    ['plain disconnected', { ...REGISTERED, state: 'disconnected', lastFailure: 'connection closed (1006)', flapping: null, notice: null }, 'Codev Cloud disconnected'],
  ];
  for (const [name, status, words] of LINE) {
    test(`a ${name} Tower`, async ({ page }) => {
      await mockTunnel(page, status);
      await page.goto(TOWER_URL);
      await expect(cloudFigure(page)).toHaveText(words, { timeout: 15_000 });
      await expect(cloudFigure(page)).toHaveAttribute('data-tone', 'warning');
    });
  }

  test('a Tower that is not registered says nothing of the cloud there', async ({ page }) => {
    await mockTunnel(page, { registered: false, state: 'disconnected', hostname: 'scratch-host' });
    await page.goto(TOWER_URL);
    await expect(connect(page)).toBeVisible({ timeout: 10_000 });
    await expect(machineLine(page).getByRole('listitem').first()).toBeVisible({ timeout: 15_000 });
    await expect(cloudFigure(page)).toHaveCount(0);
  });
});

