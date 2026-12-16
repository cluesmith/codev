/**
 * Spec 2388, plan phase 5: the coordinator question pressed on the Attention tab, end to end. Two
 * scratch Towers and the stand-in relay over loopback, a stand-in for Codev Cloud's path prefix in
 * front of the second, and Chromium.
 *
 * Tower a (`atlas-studio`) holds the account's coordinator role at the stand-in relay, whose
 * designation is on. Tower b (`garden-tower`) is the other machine. b's page is loaded through
 * `/t/garden-tower/` on the prefix stand-in, which marks every request as Tower's tunnel client marks
 * what Codev Cloud carries in. Commands are the CLI's own (`runAgentFarm`), run in this process
 * against the Tower they name. Nothing is mocked between the page and Tower: the question comes from
 * b's own report, and the answer goes to b's real route.
 *
 * It checks only what plan phase 4's suite (route-mocked, one throwaway Tower) cannot: a real report,
 * a real answer through the prefix with the tunnel's mark, the grants it writes and the record it
 * keeps, and two Towers. The refusal lines, the count and the Overview stay phase 4's.
 *
 * 1. b's Attention tab asks the question from b's real report, at 390 px and then 1440 px; Allow…
 *    shows the confirming words in place of the short question. a's `machine` read of b is refused.
 * 2. Two pages on b (the spec's scenario 20). "Allow atlas-studio" is pressed on one: the question
 *    goes there at once and from the other at its next read. b's switch is on and the role is
 *    granted, and a's read of b answers.
 * 3. `afx peer coordinator` on b says the yes came through Codev Cloud's address, and `afx peer log`
 *    has it as a line of its own.
 * 4. b registers again (a new Tower id): the question is back, and no person has answered under the
 *    new registration.
 * 5. Deny: the no is recorded, through Codev Cloud's address; the role's grants are gone; a's read of
 *    b is refused, naming the command that allows it.
 *
 * The steps build on each other, so none runs alone.
 *
 * When `SPEC_2388_PICTURES` names a folder, step 1 saves the question and the confirming words at
 * both widths there: pictures of the real path, not of a mock.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   SPEC_2388_PICTURES=<folder> pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2388-coordinator-question.e2e.test.ts
 *
 * It needs the `playwright` library's Chromium. Where that is not installed (CI's Tower Integration
 * job, which runs every e2e file and installs no browser) the suite is skipped, and reported as
 * skipped: the browser check CI runs is phase 4's Peers suite.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { runCli, startTwoTowers, type CliAgent, type CliRun, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { waitFor } from './helpers/tower-test-utils.js';
import { startPrefixStandIn, type PrefixStandIn } from './e2e/prefix-stand-in.js';

// The CLI's Tower client and its `cloud-config.json` both follow the runner's target Tower: its
// port, and the agent-farm directory its database is in.
vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const harness = await import('./helpers/two-towers.js');
  const { dirname } = await import('node:path');
  const module = harness.towerClientModuleFor(await importOriginal());
  return Object.defineProperty({ ...module }, 'AGENT_FARM_DIR', {
    get: () => dirname(harness.cliTarget.dbPath),
    enumerable: true,
  });
});
vi.mock('../db/index.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()),
);

const { runAgentFarm } = await import('../cli.js');

const COORDINATOR = 'atlas-studio';
const OTHER = 'garden-tower';
const HUMAN = '--a-human-explicitly-approved-this';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const HEADING = `Codev Cloud names ${COORDINATOR} as your account's coordinator.`;
const SHORT_QUESTION = 'Allow it to message every architect on this Tower and read this Tower and its Attention items?';
const THROUGH_CLOUD = "through Codev Cloud's address";
/** Long enough for b to learn of the coordinator from its listing after its tunnel comes up. */
const QUESTION_SHOWS_MS = 45_000;
/** The page reads Attention every 2 seconds. */
const NEXT_READ_MS = 10_000;

interface GrantRow {
  capability: string;
}

/** Whether the `playwright` library's Chromium is installed here (see the header). */
const CHROMIUM_INSTALLED = existsSync(chromium.executablePath());

describe.skipIf(!CHROMIUM_INSTALLED)('Spec 2388 phase 5: the coordinator question pressed on the page, through Codev Cloud, end to end', () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let standIn: PrefixStandIn;
  let browser: Browser;
  const pages: Page[] = [];

  /** Where a person or agent runs a command: no workspace is needed for any of them. */
  const somewhere = (): CliAgent => ({ cwd: towers.root });

  const afx = async (tower: HarnessTower, ...args: string[]): Promise<CliRun> => {
    const run = await runCli(tower, somewhere(), () => runAgentFarm(args));
    if (run.exitCode !== null && run.stderr.at(-1) === `[error] exit ${run.exitCode}`) run.stderr.pop();
    return run;
  };
  const printed = (run: CliRun) => [...run.stdout, ...run.stderr].join('\n');

  const configPath = () => join(b.agentFarmDir, 'cloud-config.json');
  /** b's registration as its `cloud-config.json` holds it now (the harness record names its first one only). */
  const bTowerId = () => (JSON.parse(readFileSync(configPath(), 'utf8')) as { tower_id: string }).tower_id;

  /** Until b's tunnel is up as `towerId`. */
  const waitForTunnelAs = async (towerId: string) => {
    const up = await waitFor(
      async () => (await b.tunnelStatus().catch(() => ({ state: 'down' }))).state === 'connected' && towers.relay.session(towerId) !== null,
      30_000,
      100,
    );
    expect(up, `b's tunnel as ${towerId}`).toBe(true);
  };

  /** Until a's peer list has b's registration `towerId` online: a addresses b by that list. */
  const aSees = async (towerId: string) => {
    const seen = async () =>
      (await a.json<{ towers: Array<{ towerId: string; online: boolean }> }>('GET', '/api/peer/towers')).body.towers.some(
        (t) => t.towerId === towerId && t.online,
      );
    expect(await waitFor(seen, 30_000, 1_000), `a sees ${towerId} online`).toBe(true);
  };

  const roleGrants = () =>
    (b.readDb((db) => db.prepare(`SELECT capability FROM peer_grants WHERE subject = 'coordinator' ORDER BY capability`).all()) as GrantRow[]).map(
      (row) => row.capability,
    );
  const switchOnB = async () => (await b.json<{ remoteMessaging: string }>('GET', '/api/peer/status')).body.remoteMessaging;

  /** a's `machine` read of b. */
  const readB = () => afx(a, 'machine', '--tower', OTHER);

  /** b's page through the prefix stand-in at `size`, on its Attention tab. */
  const openPage = async (size: { width: number; height: number }): Promise<Page> => {
    const context = await browser.newContext({ baseURL: standIn.base, viewport: size, deviceScaleFactor: size === PHONE ? 2 : 1 });
    const page = await context.newPage();
    pages.push(page);
    await page.goto('./');
    expect(await waitFor(() => page.evaluate(() => localStorage.getItem('codev-tower-key') !== null), 15_000)).toBe(true);
    await page.getByRole('tab', { name: /^Attention\b/ }).click();
    return page;
  };

  const closePage = async (page: Page) => {
    pages.splice(pages.indexOf(page), 1);
    await page.context().close();
  };

  const question = (page: Page) => page.getByRole('group', { name: HEADING });
  const button = (page: Page, name: string) => question(page).getByRole('button', { name, exact: true });

  /** Until the question is on `page`, or gone from it. */
  const expectQuestion = async (page: Page, shown: boolean, timeoutMs: number, why: string) => {
    const seen = await waitFor(async () => ((await question(page).count()) > 0) === shown, timeoutMs, 100);
    expect(seen, why).toBe(true);
  };

  const picture = async (page: Page, name: string) => {
    const folder = process.env.SPEC_2388_PICTURES;
    if (!folder) return;
    mkdirSync(folder, { recursive: true });
    await page.screenshot({ path: join(folder, name) });
  };

  beforeAll(async () => {
    towers = await startTwoTowers({
      relay: {
        designation: true,
        limits: {
          messagesPerTowerPerMinute: 10_000,
          messagesPerPairPerMinute: 10_000,
          queriesPerPairPerMinute: 10_000,
          listingPerTowerPerMinute: 10_000,
          statePerTowerPerMinute: 10_000,
          peerRoutesPerTowerPerMinute: 100_000,
        },
      },
      slugs: [COORDINATOR, OTHER],
      coordinator: 'a',
    });
    ({ a, b } = towers);
    // a is where the coordinator works: a person turned remote messaging on there.
    const on = await afx(a, 'peer', 'on', HUMAN);
    expect(on.exitCode, printed(on)).toBeNull();
    standIn = await startPrefixStandIn({ towerPort: b.port, tower: OTHER, tunnelMarker: true });
    browser = await chromium.launch();
  }, 240_000);

  afterEach(() => {
    process.exitCode = undefined;
  });

  afterAll(async () => {
    for (const page of [...pages]) await page.context().close().catch(() => {});
    await browser?.close();
    await standIn?.close();
    const report = await towers?.stop();
    if (report) expect(report).toEqual({ processes: [], shellpers: [], paths: [], relayListening: false });
  }, 120_000);

  it("1. b's own report asks the question, at 390 px and at 1440 px; Allow… asks again in full; a's read of b is refused", async () => {
    for (const [width, size] of [['390', PHONE], ['1440', DESKTOP]] as const) {
      const page = await openPage(size);
      await expectQuestion(page, true, QUESTION_SHOWS_MS, `the question at ${width} px`);
      await expect(question(page).textContent()).resolves.toContain(SHORT_QUESTION);
      await picture(page, `phase5-${width}-1-question.png`);

      await button(page, 'Allow…').click();
      const words = question(page).locator('.codev-machine-coordinator__confirm-words');
      await words.waitFor();
      expect(await words.textContent()).toContain(`Allow ${COORDINATOR}, your account's coordinator, to message every architect on this Tower`);
      expect(await words.textContent()).toContain('This turns remote messaging on.');
      expect(await question(page).locator('.codev-machine-coordinator__question').count()).toBe(0);
      await button(page, `Allow ${COORDINATOR}`).waitFor();
      await picture(page, `phase5-${width}-2-confirming.png`);
      await button(page, 'Cancel').click();
      await closePage(page);
    }
    expect(roleGrants()).toEqual([]);

    await aSees(b.towerId);
    const refused = await readB();
    expect(refused.exitCode, printed(refused)).toBe(1);
    expect(refused.stderr.join('\n')).toContain('remote messaging is off there');
  }, 300_000);

  it('2. two pages: "Allow atlas-studio" on one takes the question from both, turns b\'s switch on and grants the role; a\'s read now answers', async () => {
    const pressed = await openPage(PHONE);
    const other = await openPage(PHONE);
    await expectQuestion(pressed, true, QUESTION_SHOWS_MS, 'the question on the page pressed');
    await expectQuestion(other, true, QUESTION_SHOWS_MS, 'the question on the other page');

    await button(pressed, 'Allow…').click();
    await button(pressed, `Allow ${COORDINATOR}`).click();
    await expectQuestion(pressed, false, 5_000, 'gone from the page pressed, at once');
    await expectQuestion(other, false, NEXT_READ_MS, 'gone from the other page at its next read');

    expect(await switchOnB()).toBe('on');
    expect(roleGrants().length).toBeGreaterThan(0);
    // The answer went once, through the prefix, and Tower took it.
    const posts = standIn.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/api/peer/coordinator'));
    expect(posts.map((r) => r.status)).toEqual([200]);

    const answered = await waitFor(async () => (await readB()).exitCode === null, 30_000, 1_000);
    expect(answered, "a's machine read of b answers").toBe(true);
    const read = await readB();
    expect(read.stdout[0], printed(read)).toMatch(new RegExp(`^Read from ${OTHER} at \\d{4}-\\d{2}-\\d{2}T`));
    await closePage(pressed);
    await closePage(other);
  }, 180_000);

  it("3. afx peer coordinator on b says the yes came through Codev Cloud's address, and afx peer log has it as a line", async () => {
    const state = await afx(b, 'peer', 'coordinator');
    expect(state.exitCode, printed(state)).toBeNull();
    expect(printed(state)).toMatch(new RegExp(`A person allowed it at [^\\n]*, ${THROUGH_CLOUD}\\.`));

    const log = await afx(b, 'peer', 'log');
    expect(log.exitCode, printed(log)).toBeNull();
    expect(printed(log)).toContain(`a person allowed the account's coordinator, ${THROUGH_CLOUD}`);
  }, 60_000);

  it('4. b registers again: the question is back, and no person has answered under the new registration', async () => {
    const before = bTowerId();
    await b.stop();
    towers.relay.renameTower(before, `${OTHER}-was-1`);
    const again = towers.relay.addTower({ account: towers.owner, slug: OTHER });
    writeFileSync(
      configPath(),
      `${JSON.stringify({ tower_id: again.towerId, tower_name: again.slug, api_key: again.apiKey, server_url: towers.relay.url }, null, 2)}\n`,
      { mode: 0o600 },
    );
    await b.start();
    await waitForTunnelAs(again.towerId);
    expect(bTowerId()).not.toBe(before);

    const page = await openPage(PHONE);
    await expectQuestion(page, true, QUESTION_SHOWS_MS, 'the question under the new registration');
    const state = await afx(b, 'peer', 'coordinator');
    expect(printed(state)).toContain("No person has answered for the account's coordinator under this registration.");
    await closePage(page);
  }, 180_000);

  it("5. Deny: the no is recorded through Codev Cloud's address, the role's grants are gone, and a's read of b is refused", async () => {
    const page = await openPage(PHONE);
    await expectQuestion(page, true, QUESTION_SHOWS_MS, 'the question before Deny');
    await button(page, 'Deny').click();
    await expectQuestion(page, false, 5_000, 'gone after Deny, at once');
    await closePage(page);

    const state = await afx(b, 'peer', 'coordinator');
    expect(printed(state)).toMatch(new RegExp(`A person said no at [^\\n]*, ${THROUGH_CLOUD}\\.`));
    expect(roleGrants()).toEqual([]);

    // Not asked again under this registration.
    const later = await openPage(PHONE);
    // The Attention tab's own section (the Overview says the same in its block).
    await later.getByRole('region', { name: 'Attention', exact: true }).getByText('Nothing needs your attention.').waitFor({ timeout: NEXT_READ_MS });
    expect(await question(later).count()).toBe(0);
    await closePage(later);

    await aSees(bTowerId());
    const refused = await readB();
    expect(refused.exitCode, printed(refused)).toBe(1);
    expect(refused.stderr.join('\n')).toContain('afx peer coordinator allow');
  }, 180_000);
});
