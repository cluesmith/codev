/**
 * Spec 1967, plan phase 12: the Peers panel on Tower's home page, in a real browser.
 * Spec 2045 (R14) moved it to the home page's Machine tab, below the machine's figures.
 * Spec 2402 gave it the account's coordinator's sentence and its one control, Turn off for this
 * machine, asked once inline.
 *
 * Runs only through `playwright.peers.config.ts`, on a fresh throwaway Tower with directories of
 * its own (never port 4100, never reused). The marked states come from route-mocking the panel's
 * one read-only route, `GET /api/peer/panel`, which is deterministic; each mocks a registered
 * Tower or one with the switch on. One case reads the real route unmocked, on the fresh Tower as
 * it starts: the switch off and no cloud registration, so the section is absent (the architect's
 * ruling in phase 13: it appears once the Tower is connected or the switch is on).
 *
 * What is proven, rendered: no section on a Tower never connected with the switch off; the peer
 * list with the online hint and what each Tower may message here; the switch; a peer that is not
 * verifying, one whose clock is out of range and one shown as "cloud error", each on its own row,
 * and this Tower's own clock; with one peer and with several; through Codev Cloud, that turning
 * on and granting are done at the machine, with no control on the panel; why a list is not a
 * fresh one; that names from the route are text, never markup; and a route failure said as one.
 *
 * Spec 2402, at phone width first, then desktop: the sentence and the control; Cancel sends
 * nothing; Turn off asks once, sends one deny under the registration the panel was drawn with, and
 * shows the off sentence and the undo command with no control; the same drawn as through Codev
 * Cloud. The throwaway Tower holds no Codev Cloud registration, so an accepted no is Tower's answer
 * route-mocked; unmocked, the real route takes the page's request, locally and with the tunnel's
 * mark, as far as the registration, and its refusal is shown in its words. A real tunnel is the
 * end-to-end phase's (peer-coordinator-walkthrough).
 *
 * Run: TOWER_TEST_PORT=14102 npx playwright test --config playwright.peers.config.ts
 */

import path from 'node:path';
import { test, expect, type Page, type Request } from '@playwright/test';
import type {
  PeerCoordinatorAnswerResponse,
  PeerCoordinatorResponse,
  PeerGrantView,
  PeerListedTowerView,
  PeerMarkView,
  PeerPanelResponse,
} from '@cluesmith/codev-types';

const TOWER_URL = `http://localhost:${process.env.TOWER_TEST_PORT}`;
const LISTED_AT = Date.UTC(2026, 10, 27, 9, 30, 0);

function grant(recipient: string, mode: PeerGrantView['mode'] = 'deliver'): PeerGrantView {
  return {
    subject: 'tower',
    peerTowerId: '01JDEVVM0000000000000000AA',
    peerName: 'devvm',
    coordinatorNow: null,
    capability: 'mail',
    scope: 'architect',
    mode,
    workspacePath: '/work/codev',
    workspaceName: 'codev',
    architect: 'local',
    recipient,
    reaches: null,
    matchesNothing: null,
    createdAt: LISTED_AT,
    updatedAt: LISTED_AT,
  };
}

function mark(name: PeerMarkView['mark']): PeerMarkView {
  return { mark: name, run: name === 'clock-out-of-range' ? 1 : 5, since: LISTED_AT - 600_000, lastAt: LISTED_AT - 60_000 };
}

function tower(name: string, over: Partial<PeerListedTowerView> = {}): PeerListedTowerView {
  return {
    towerId: `01J${name.toUpperCase().padEnd(23, '0')}`,
    name,
    online: true,
    protocols: [1],
    remoteMessaging: 'on',
    mayMessage: [],
    mayRead: [],
    coordinator: false,
    asCoordinator: null,
    marks: [],
    ...over,
  };
}

/** The coordinator as a Tower with no registration gives it: no sentence, nothing shown. */
const UNREGISTERED: PeerCoordinatorResponse = {
  coordinator: { state: 'not-said' },
  listedAt: null,
  registration: null,
  towerName: null,
  remoteMessaging: 'off',
  access: { why: 'not-connected', since: null },
  may: { message: null, read: false, readDecisions: false },
  maySentence: 'may not message or read this Tower',
  sentence: null,
};

function panel(over: Partial<PeerPanelResponse> = {}): PeerPanelResponse {
  return {
    remoteMessaging: 'on',
    towerName: 'ana-s-mbp',
    tunnel: 'up',
    relay: { state: 'available', why: null },
    listing: { fresh: true, refreshedAt: LISTED_AT, problem: null, retryAfterSec: null },
    towers: [],
    clockSkewSince: null,
    coordinator: UNREGISTERED,
    viaTunnel: false,
    ...over,
  };
}

async function showPanel(page: Page, body?: PeerPanelResponse | { status: number }): Promise<void> {
  if (body !== undefined) {
    await page.route('**/api/peer/panel', (route) =>
      'status' in body && !('towers' in body)
        ? route.fulfill({ status: body.status, contentType: 'application/json', body: '{"error":"INTERNAL_ERROR"}' })
        : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }),
    );
  }
  await page.goto(`${TOWER_URL}/`);
  await page.getByRole('tab', { name: 'Machine' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Machine' }).getByTestId('peers-panel')).toBeVisible({ timeout: 15_000 });
}

test.describe('Spec 1967: the Peers panel on Tower home', () => {
  test('a fresh Tower, unmocked: no cloud registration, so the section is absent though its untouched switch reads on', async ({ page }, testInfo) => {
    const panelAnswered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/peer/panel');
    await page.goto(`${TOWER_URL}/`);
    await panelAnswered;

    // The route itself, read by the page with the key the Tower injects same-origin.
    const answer = await page.evaluate(async () => {
      const key = (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ ?? '';
      const response = await fetch('./api/peer/panel', { headers: { 'codev-tower-key': key } });
      return { status: response.status, body: (await response.json()) as PeerPanelResponse };
    });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      // Spec 2402: nobody touched the switch, so it reads on.
      remoteMessaging: 'on',
      towerName: null,
      tunnel: 'down',
      relay: { state: 'unknown' },
      listing: { fresh: false, refreshedAt: null, problem: 'not-connected' },
      towers: [],
      clockSkewSince: null,
      coordinator: { registration: null, access: { why: 'not-connected', since: null }, sentence: null },
      viaTunnel: false,
    });
    expect(Object.keys(answer.body)).not.toContain('coordinatorReminder');

    // The page rendered that answer: the home page is up, and the Peers section is not on it (nor on
    // the Machine tab, where it would be).
    await page.getByRole('tab', { name: 'Machine' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Machine' }).locator('#peers-container')).toBeAttached();
    await expect(page.locator('#peers-container')).toBeEmpty();
    await expect(page.getByTestId('peers-panel')).toHaveCount(0);
    await expect(page.getByText('Remote messaging:')).toHaveCount(0);

    await page.screenshot({ path: testInfo.outputPath('peers-hidden-unregistered.png'), fullPage: true });
  });

  test('one peer: its name, the online hint, its own switch and what it may message here', async ({ page }) => {
    await showPanel(page, panel({
      towers: [tower('devvm', { mayMessage: [grant('codev:architect:local'), grant('codev:architect:main', 'hold')] })],
    }));

    await expect(page.getByTestId('peers-switch')).toHaveAttribute('data-state', 'on');
    await expect(page.getByTestId('peers-switch')).not.toContainText('afx peer on');
    const row = page.getByTestId('peer-row');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-peer', 'devvm');
    await expect(row.getByTestId('peer-online')).toHaveText('online');
    await expect(row).toContainText('remote messaging on');
    await expect(row.getByTestId('peer-may')).toHaveText(
      'May message this Tower: codev:architect:local (deliver), codev:architect:main (hold for release)',
    );
    await expect(row.getByTestId('peer-mark')).toHaveCount(0);
    // No control for the switch or a grant here either, not only through the cloud (the
    // coordinator's one control needs a registration: its tests are below).
    await expect(page.getByTestId('peers-panel').locator('button, input, select, textarea, a[href]')).toHaveCount(0);
  });

  test('several peers: each mark on its own peer, and this Tower\'s own clock', async ({ page }, testInfo) => {
    await showPanel(page, panel({
      towers: [
        tower('devvm', { marks: [mark('not-verifying')], mayMessage: [grant('codev:architect:local')] }),
        tower('lab', { online: false, remoteMessaging: 'off', marks: [mark('clock-out-of-range')] }),
        tower('mini', { marks: [mark('cloud-error')] }),
        tower('studio', { remoteMessaging: 'unknown' }),
      ],
      clockSkewSince: LISTED_AT - 120_000,
    }));

    const rows = page.getByTestId('peer-row');
    await expect(rows).toHaveCount(4);
    const marksOf = async (peer: string) =>
      page.locator(`[data-testid="peer-row"][data-peer="${peer}"] [data-testid="peer-mark"]`).evaluateAll((els) => els.map((el) => el.getAttribute('data-mark')));
    expect(await marksOf('devvm')).toEqual(['not-verifying']);
    expect(await marksOf('lab')).toEqual(['clock-out-of-range']);
    expect(await marksOf('mini')).toEqual(['cloud-error']);
    expect(await marksOf('studio')).toEqual([]);

    const devvm = page.locator('[data-testid="peer-row"][data-peer="devvm"]');
    await expect(devvm.getByTestId('peer-mark')).toContainText('Not verifying: its last 5 messages from here were not verified there');
    const lab = page.locator('[data-testid="peer-row"][data-peer="lab"]');
    await expect(lab.getByTestId('peer-online')).toHaveText('offline');
    await expect(lab).toContainText('remote messaging off');
    await expect(lab.getByTestId('peer-mark')).toContainText('Clock out of range: it refused a message from here as clock-skew');
    await expect(page.locator('[data-testid="peer-row"][data-peer="mini"] [data-testid="peer-mark"]')).toContainText(
      'Cloud error: Codev Cloud failed the last 5 messages to it',
    );
    await expect(page.locator('[data-testid="peer-row"][data-peer="studio"]')).toContainText('remote messaging unknown');
    await expect(page.getByTestId('peers-clock')).toContainText("This Tower's clock may be out of range");

    await page.getByTestId('peers-panel').screenshot({ path: testInfo.outputPath('peers-panel-several.png') });
  });

  test('through Codev Cloud: turning on and granting are done at the machine, and the panel offers neither', async ({ page }, testInfo) => {
    await showPanel(page, panel({ remoteMessaging: 'off', viaTunnel: true, towers: [tower('devvm')] }));

    const note = page.getByTestId('peers-via-cloud');
    await expect(note).toContainText('Turning remote messaging on and granting a peer are not available through Codev Cloud');
    await expect(note).toContainText("at this Tower's own machine");
    // Through the cloud the switch line offers no command it would refuse; the note says where.
    await expect(page.getByTestId('peers-switch')).toHaveText('Remote messaging: off');
    const panelEl = page.getByTestId('peers-panel');
    await expect(panelEl.locator('button, input, select, textarea, a[href]')).toHaveCount(0);

    await panelEl.screenshot({ path: testInfo.outputPath('peers-panel-via-cloud.png') });
  });

  test('why the list is not a fresh one, a cloud with no relay, and this Tower\'s own tunnel down', async ({ page }) => {
    await showPanel(page, panel({
      tunnel: 'down',
      relay: { state: 'none', why: 'stated-none' },
      listing: { fresh: false, refreshedAt: LISTED_AT, problem: 'cloud-unreachable', retryAfterSec: null },
      towers: [tower('devvm')],
    }));

    const notes = page.getByTestId('peers-note');
    await expect(notes.filter({ hasText: 'Codev Cloud is unreachable; this is the list from' })).toHaveCount(1);
    await expect(notes.filter({ hasText: 'This Codev Cloud has no relay: remote messaging is unavailable.' })).toHaveCount(1);
    await expect(notes.filter({ hasText: "This Tower's own tunnel is down: it can send, but cannot receive" })).toHaveCount(1);
  });

  test('an account with no other Towers says so', async ({ page }) => {
    await showPanel(page, panel());
    await expect(page.getByTestId('peers-empty')).toHaveText('No other Towers are on your Codev Cloud account.');
  });

  test('names, recipients and an unknown mode from the route are text, never markup', async ({ page }) => {
    const hostile = '<img src=x onerror="window.__peersXss=1">';
    const unknownMode = '<b>later</b>' as unknown as PeerGrantView['mode'];
    await showPanel(page, panel({ towers: [tower(hostile, { mayMessage: [grant(hostile), grant('codev:architect:x', unknownMode)] })] }));

    await expect(page.getByTestId('peer-row')).toHaveCount(1);
    await expect(page.getByTestId('peers-panel').locator('img, b')).toHaveCount(0);
    await expect(page.getByTestId('peer-row').locator('.peer-name')).toHaveText(hostile);
    // A mode the page does not know is shown as it is, not relabelled as deliver.
    await expect(page.getByTestId('peer-may')).toContainText('codev:architect:x (<b>later</b>)');
    expect(await page.evaluate(() => (window as unknown as { __peersXss?: number }).__peersXss)).toBeUndefined();
  });

  test('an answer slower than the next request never replaces the newer list', async ({ page }) => {
    let calls = 0;
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let slowAnswered: () => void = () => {};
    const slowFulfilled = new Promise<void>((resolve) => { slowAnswered = resolve; });
    await page.route('**/api/peer/panel', async (route) => {
      calls += 1;
      const call = calls;
      if (call === 2) await released;
      const name = call === 1 ? 'first' : call === 2 ? 'stale' : 'fresh';
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(panel({ towers: [tower(name)] })) });
      if (call === 2) slowAnswered();
    });
    await showPanel(page);
    await expect(page.getByTestId('peer-row')).toHaveAttribute('data-peer', 'first');

    // Two refreshes: the first answered only after the second.
    await page.evaluate(() => {
      const w = window as unknown as { refreshPeers: () => Promise<void> };
      void w.refreshPeers();
      return w.refreshPeers();
    });
    await expect(page.getByTestId('peer-row')).toHaveAttribute('data-peer', 'fresh');
    release();
    await slowFulfilled;
    await page.waitForTimeout(300);
    await expect(page.getByTestId('peer-row')).toHaveAttribute('data-peer', 'fresh');
  });

  test('a route failure is said as one, not shown as an empty list', async ({ page }) => {
    await showPanel(page, { status: 500 });
    await expect(page.getByTestId('peers-error')).toContainText('The peer list could not be loaded: Tower answered 500');
    await expect(page.getByTestId('peer-row')).toHaveCount(0);
  });
});

test.describe("Spec 2402: the account's coordinator's sentence and Turn off for this machine", () => {
  const SHOTS = path.resolve(import.meta.dirname, '../../../../../../codev/reviews/2402-connecting-to-codev-cloud-give');
  const REGISTRATION = { serverUrl: 'https://cloud.example', towerId: '01JANASMBP0000000000000000' };
  const SENTENCE =
    "The account's coordinator (now mbp) may message every architect and the Machine Manager here and read this Tower: by connecting to Codev Cloud. " +
    'To turn it off for this machine: afx peer coordinator deny';
  const OFF_AT = Date.UTC(2026, 11, 16, 18, 30, 0);
  const DENIED_SENTENCE =
    `The account's coordinator (now mbp) may not message or read this Tower: turned off at this machine on 2026-12-16 18:30 UTC. ` +
    'A person at this machine turns it back on with: afx peer coordinator allow';
  const QUESTION =
    "Turn off the account's coordinator on this Tower? It will not be able to message or read this Tower. A person at this machine turns it back on with: afx peer coordinator allow";

  function connected(over: Partial<PeerCoordinatorResponse> = {}): PeerCoordinatorResponse {
    return {
      coordinator: { state: 'named', towerId: '01JMBP00000000000000000000', name: 'mbp' },
      listedAt: LISTED_AT,
      registration: REGISTRATION,
      towerName: 'ana-s-mbp',
      remoteMessaging: 'on',
      access: { why: 'connecting', since: null },
      may: { message: 'every architect and the Machine Manager here', read: true, readDecisions: false },
      maySentence: 'may message every architect and the Machine Manager here and read this Tower',
      sentence: SENTENCE,
      ...over,
    };
  }
  const DENIED = connected({
    access: { why: 'denied', since: OFF_AT },
    may: { message: null, read: false, readDecisions: false },
    maySentence: 'may not message or read this Tower',
    sentence: DENIED_SENTENCE,
  });
  const rows = (asCoordinator: string) => [
    tower('devvm', { mayMessage: [grant('codev:architect:local')] }),
    tower('mbp', { coordinator: true, asCoordinator }),
  ];
  const before = (over: Partial<PeerPanelResponse> = {}) =>
    panel({ coordinator: connected(), towers: rows('may message every architect and the Machine Manager here and read this Tower'), ...over });
  const after = (over: Partial<PeerPanelResponse> = {}) =>
    panel({ coordinator: DENIED, towers: rows('may not message or read this Tower'), ...over });

  /**
   * The panel as `before` until a no is answered, then as `after`; each no answered as Tower
   * answers one. Returns the requests the page sent.
   */
  async function denyAnswered(page: Page, drawn: PeerPanelResponse, then: PeerPanelResponse): Promise<Request[]> {
    const sent: Request[] = [];
    await page.route('**/api/peer/panel', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(sent.length === 0 ? drawn : then) }),
    );
    await page.route('**/api/peer/coordinator', (route) => {
      sent.push(route.request());
      const answer: PeerCoordinatorAnswerResponse = { answer: 'deny', changes: [], removed: [], releasedWaiting: 0, coordinator: DENIED };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
    });
    return sent;
  }

  for (const width of [390, 1280]) {
    test(`at ${width}px: the sentence, the coordinator's row, and Turn off for this machine`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await showPanel(page, before());
      const section = page.getByTestId('peers-coordinator');
      await expect(page.getByTestId('peers-coordinator-sentence')).toHaveText(SENTENCE);
      await expect(page.getByTestId('peers-coordinator-sentence').locator('code')).toHaveText('afx peer coordinator deny');
      await expect(section.getByRole('button', { name: 'Turn off for this machine' })).toBeVisible();
      await expect(page.getByTestId('peers-coordinator-reminder')).toHaveCount(0);
      const mbp = page.locator('[data-testid="peer-row"][data-peer="mbp"]');
      await expect(mbp.getByTestId('peer-as-coordinator')).toHaveText("As the account's coordinator: may message every architect and the Machine Manager here and read this Tower");
      // The one control on the panel.
      await expect(page.getByTestId('peers-panel').locator('button, input, select, textarea, a[href]')).toHaveCount(1);
      await page.getByTestId('peers-panel').screenshot({ path: path.join(SHOTS, `peers-panel-coordinator-${width}.png`) });
    });
  }

  test('Cancel closes the question and sends nothing', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const sent = await denyAnswered(page, before(), after());
    await showPanel(page);
    await page.getByRole('button', { name: 'Turn off for this machine' }).click();
    await expect(page.getByTestId('peers-coordinator-confirm')).toContainText(QUESTION);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('peers-coordinator-confirm')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toBeVisible();
    await expect(page.getByTestId('peers-coordinator-sentence')).toHaveText(SENTENCE);
    expect(sent).toEqual([]);
  });

  test('keyboard: opening the question puts the focus on Cancel', async ({ page }) => {
    await denyAnswered(page, before(), after());
    await showPanel(page);
    await page.getByRole('button', { name: 'Turn off for this machine' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('peers-coordinator-confirm')).toContainText(QUESTION);
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  });

  test('keyboard: Cancel puts the focus back on Turn off for this machine', async ({ page }) => {
    const sent = await denyAnswered(page, before(), after());
    await showPanel(page);
    await page.getByRole('button', { name: 'Turn off for this machine' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('peers-coordinator-confirm')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toBeFocused();
    expect(sent).toEqual([]);
  });

  test('keyboard: the panel drawn again (every 30 seconds) keeps the focus on the same control, and takes none it did not hold', async ({ page }) => {
    await denyAnswered(page, before(), after());
    await showPanel(page);
    /** Draws the panel again as its timer does, and says whether the control named was replaced. */
    const redrawn = async (testid: string) => {
      await page.evaluate((id) => {
        (document.querySelector(`[data-testid="${id}"]`) as HTMLElement & { __drawnBefore?: boolean }).__drawnBefore = true;
      }, testid);
      await page.evaluate(() => (window as unknown as { refreshPeers: () => Promise<void> }).refreshPeers());
      return page.evaluate(
        (id) => (document.querySelector(`[data-testid="${id}"]`) as HTMLElement & { __drawnBefore?: boolean }).__drawnBefore !== true,
        testid,
      );
    };

    const turnOff = page.getByRole('button', { name: 'Turn off for this machine' });
    await turnOff.focus();
    expect(await redrawn('peers-coordinator-turn-off')).toBe(true);
    await expect(turnOff).toBeFocused();

    await page.keyboard.press('Enter');
    const cancel = page.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    expect(await redrawn('peers-coordinator-cancel')).toBe(true);
    await expect(cancel).toBeFocused();

    const confirm = page.getByTestId('peers-coordinator-confirm').getByRole('button', { name: 'Turn off', exact: true });
    await confirm.focus();
    expect(await redrawn('peers-coordinator-confirm-off')).toBe(true);
    await expect(confirm).toBeFocused();

    // Focus outside the panel stays where it is.
    const machineTab = page.getByRole('tab', { name: 'Machine' });
    await machineTab.focus();
    expect(await redrawn('peers-coordinator-cancel')).toBe(true);
    await expect(machineTab).toBeFocused();
  });

  test('keyboard: a refused Turn off puts the focus back on Turn off for this machine', async ({ page }) => {
    await page.route('**/api/peer/panel', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(before()) }));
    await page.route('**/api/peer/coordinator', (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'NOT_CONNECTED', message: "This Tower is not connected to Codev Cloud: there is no account's coordinator to change here." }),
      }),
    );
    await showPanel(page);
    await page.getByRole('button', { name: 'Turn off for this machine' }).focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('peers-coordinator-confirm').getByRole('button', { name: 'Turn off', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('peers-coordinator-refusal')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toBeFocused();
  });

  for (const width of [390, 1280]) {
    test(`at ${width}px: Turn off asks once, sends one deny under the registration drawn with, then shows the off sentence and no control`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const dialogs: string[] = [];
      page.on('dialog', (dialog) => {
        dialogs.push(dialog.message());
        void dialog.dismiss();
      });
      const sent = await denyAnswered(page, before(), after());
      await showPanel(page);
      await page.getByRole('button', { name: 'Turn off for this machine' }).click();
      const question = page.getByTestId('peers-coordinator-confirm');
      await expect(question).toContainText(QUESTION);
      await expect(question.locator('code')).toHaveText('afx peer coordinator allow');
      await page.getByTestId('peers-panel').screenshot({ path: path.join(SHOTS, `peers-panel-turn-off-asked-${width}.png`) });

      await question.getByRole('button', { name: 'Turn off', exact: true }).click();
      await expect(page.getByTestId('peers-coordinator-sentence')).toHaveText(DENIED_SENTENCE);
      await expect(page.getByTestId('peers-coordinator-sentence').locator('code')).toHaveText('afx peer coordinator allow');
      await expect(page.getByTestId('peers-coordinator-confirm')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toHaveCount(0);
      // The panel asked again after the no: the row says what the role may do now.
      await expect(page.locator('[data-testid="peer-row"][data-peer="mbp"]').getByTestId('peer-as-coordinator')).toHaveText(
        "As the account's coordinator: may not message or read this Tower",
      );

      expect(sent).toHaveLength(1);
      expect(sent[0].method()).toBe('POST');
      expect(sent[0].headers()['content-type']).toBe('application/json');
      expect(sent[0].postDataJSON()).toEqual({ answer: 'deny', registration: REGISTRATION });
      expect(dialogs).toEqual([]);
      await page.getByTestId('peers-panel').screenshot({ path: path.join(SHOTS, `peers-panel-turned-off-${width}.png`) });
    });
  }

  test('drawn as through Codev Cloud: the control is offered there too, and Turn off is answered', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const sent = await denyAnswered(page, before({ viaTunnel: true }), after({ viaTunnel: true }));
    await showPanel(page);
    await expect(page.getByTestId('peers-via-cloud')).toBeVisible();
    await page.getByRole('button', { name: 'Turn off for this machine' }).click();
    await page.getByTestId('peers-coordinator-confirm').getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(page.getByTestId('peers-coordinator-sentence')).toHaveText(DENIED_SENTENCE);
    await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toHaveCount(0);
    expect(sent).toHaveLength(1);
    await page.getByTestId('peers-panel').screenshot({ path: path.join(SHOTS, 'peers-panel-turned-off-via-cloud-390.png') });
  });

  for (const viaTunnel of [false, true]) {
    test(`unmocked route${viaTunnel ? ', with the tunnel\'s mark' : ''}: takes the page's request, and its refusal is shown in its words`, async ({ page }) => {
      await page.route('**/api/peer/panel', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(before({ viaTunnel })) }),
      );
      if (viaTunnel) {
        // The mark the tunnel client stamps on what comes through Codev Cloud, on the browser's own request.
        await page.route('**/api/peer/coordinator', async (route) =>
          route.continue({ headers: { ...(await route.request().allHeaders()), 'x-codev-tunnel-proxy': '1' } }),
        );
      }
      const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/peer/coordinator');
      await showPanel(page);
      await page.getByRole('button', { name: 'Turn off for this machine' }).click();
      await page.getByTestId('peers-coordinator-confirm').getByRole('button', { name: 'Turn off', exact: true }).click();
      const refusal = page.getByTestId('peers-coordinator-refusal');
      await expect(refusal).toHaveText("This Tower is not connected to Codev Cloud: there is no account's coordinator to change here.");
      // Past the media type, the same-origin check and the tunnel's mark: refused only for want of a registration.
      const response = await answered;
      expect(response.request().method()).toBe('POST');
      expect(response.status()).toBe(409);
      expect(await response.json()).toEqual({
        error: 'NOT_CONNECTED',
        message: "This Tower is not connected to Codev Cloud: there is no account's coordinator to change here.",
      });
      await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toBeVisible();
    });
  }

  test('a registration changed since the panel was drawn: the route\'s words, and a reload asked for', async ({ page }) => {
    await page.route('**/api/peer/panel', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(before()) }));
    await page.route('**/api/peer/coordinator', (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'REGISTRATION_CHANGED', message: 'The answer was given under a Codev Cloud registration this Tower does not hold now: nothing was changed.' }),
      }),
    );
    await showPanel(page);
    await page.getByRole('button', { name: 'Turn off for this machine' }).click();
    await page.getByTestId('peers-coordinator-confirm').getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(page.getByTestId('peers-coordinator-refusal')).toHaveText(
      "The answer was given under a Codev Cloud registration this Tower does not hold now: nothing was changed. Reload the page to see the account's coordinator as it is now.",
    );
  });

  test('no control on the coordinator itself, nor once turned off', async ({ page }) => {
    await showPanel(page, panel({ coordinator: connected({ coordinator: { state: 'self' }, sentence: "This Tower is your account's coordinator." }) }));
    await expect(page.getByTestId('peers-coordinator-sentence')).toHaveText("This Tower is your account's coordinator.");
    await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toHaveCount(0);
    await page.unrouteAll();
    await showPanel(page, after());
    await expect(page.getByTestId('peers-coordinator-sentence')).toHaveText(DENIED_SENTENCE);
    await expect(page.getByRole('button', { name: 'Turn off for this machine' })).toHaveCount(0);
  });
});
