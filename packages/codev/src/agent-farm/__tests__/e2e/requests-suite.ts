/**
 * What the suites of requests to a workspace's `main` share (Specs 2269, 2299): throwaway workspaces whose
 * `main` is the claude stand-in, what that `main` received, the answer route, and the steps on the Tower
 * page and a workspace's Attention tab. Run through `playwright.decisions.config.ts` only.
 */

import { test, expect } from './tower-auth.js';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import type { DecisionRequest, DecisionRequests } from '@cluesmith/codev-types';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { installAgentStandIns, type AgentStandIns } from '../helpers/agent-stand-in.js';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error(
    'TOWER_TEST_PORT must be set to a throwaway Tower port for the requests suites: they write files and ' +
      'start architects, so they refuse 4100, the live Tower. Run them through playwright.decisions.config.ts.',
  );
}
export const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');
export const DEFAULT_FILE = 'codev/state/pending-decisions.md';
/** Tower leaves a temp directory's workspace off its page, so one the page must list goes here. */
const LISTED_WORKSPACES = join(homedir(), '.agent-farm', 'test-workspaces');

export const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
export const WIDTHS = [['a phone', PHONE], ['a desktop', DESKTOP]] as const;

/** One open item, so the Tower page has an item beside the request and the tab has a file to show. */
export const FIXTURE = `# Pending owner decisions — all architects (hub: main)

## Open

### main-3 · 2026-12-13 9:38 pm PT · Merge the onboarding scan fix?

- **Problem:** the onboarding scan skipped accounts that connect WhatsApp after onboarding.

**Your word:** \`accept\` / \`rework\` / \`hold\`
`;

export interface Workspace {
  root: string;
  name: string;
  url: string;
}

const folders: string[] = [];
let standIns: AgentStandIns;

/** Install the stand-ins before a suite's tests, and remove them and every workspace folder after. Called once, at a suite's top. */
export function useStandInMain(): void {
  test.beforeAll(() => {
    standIns = installAgentStandIns();
  });
  test.afterAll(() => {
    for (const dir of folders) rmSync(dir, { recursive: true, force: true });
    if (standIns) rmSync(standIns.dir, { recursive: true, force: true });
  });
}

/**
 * A throwaway workspace whose `main` is the claude stand-in, with the decisions file or without it,
 * in the OS temp dir or (`listed`) where the Tower page lists it. Not started.
 */
function makeFolder({ decisionsFile, listed }: { decisionsFile: boolean; listed: boolean }): Workspace {
  if (listed) mkdirSync(LISTED_WORKSPACES, { recursive: true });
  const root = realpathSync(mkdtempSync(join(listed ? LISTED_WORKSPACES : tmpdir(), 'requests-e2e-')));
  folders.push(root);
  if (!relative(REPO_ROOT, root).startsWith('..')) throw new Error(`refusing a test workspace inside the repo: ${root}`);
  const files: Record<string, string> = {
    '.codev/config.json': JSON.stringify({ shell: { architect: standIns.bin('claude') } }),
  };
  if (decisionsFile) files[DEFAULT_FILE] = FIXTURE;
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  // A Codev workspace has `codev/` with or without the decisions file. Without it, a launch adopts the
  // folder by running `npx codev adopt`, which fails where codev is not installed (CI).
  mkdirSync(join(root, 'codev'), { recursive: true });
  return { root, name: basename(root), url: `${TOWER_URL}/workspace/${Buffer.from(root).toString('base64url')}/` };
}

/** The stand-in runs (not a version or sign-in check) as `main` of `ws`, oldest first. */
export function mainRuns(ws: Workspace): number {
  return standIns.runs().filter((run) => run.architect === 'main' && run.cwd === ws.root && run.argv[0] !== '--version').length;
}

/** Start `ws`, and wait until its `main`, the stand-in, has started one more time than before. */
export async function launch(request: APIRequestContext, ws: Workspace): Promise<void> {
  const before = mainRuns(ws);
  const launched = await (await request.post(`${TOWER_URL}/api/launch`, { data: { workspacePath: ws.root } })).json();
  expect(launched).toMatchObject({ success: true });
  // Adopting runs `npx codev adopt`, which works only where codev is installed: never rely on it.
  expect(launched.adopted, `${ws.name} was adopted on launch: a test workspace must already have codev/`).not.toBe(true);
  await expect.poll(() => mainRuns(ws), { message: `main of ${ws.name} starts`, timeout: 20_000 }).toBe(before + 1);
}

/** Run `body` in a started workspace whose `main` is the stand-in, and stop the workspace after it. */
export async function withMain(
  request: APIRequestContext,
  options: { decisionsFile: boolean; listed: boolean },
  body: (ws: Workspace) => Promise<void>,
): Promise<void> {
  const ws = makeFolder(options);
  try {
    await launch(request, ws);
    await body(ws);
  } finally {
    await request.post(`${TOWER_URL}/api/stop`, { data: { workspacePath: ws.root } });
  }
}

/** Every line a stand-in `main` received, oldest first; a request's id names the lines of that request. */
export function receivedByMain(): string[] {
  return standIns.inputs().filter((input) => input.architect === 'main').map((input) => input.text);
}

export async function expectReceived(line: string): Promise<void> {
  await expect.poll(() => receivedByMain().some((text) => text.includes(line)), { message: `main receives "${line}"`, timeout: 30_000 }).toBe(true);
}

/** The requests of `ws`, from Tower. */
export async function readRequests(request: APIRequestContext, ws: Workspace): Promise<DecisionRequests> {
  const res = await request.get(`${ws.url}api/decisions/requests`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { requests: DecisionRequests }).requests;
}

/** The open requests of `ws`, from Tower. */
export async function openRequests(request: APIRequestContext, ws: Workspace): Promise<DecisionRequest[]> {
  return (await readRequests(request, ws)).open;
}

/** The id Tower gave the open request whose first words hold `token`. */
export async function requestIdOf(request: APIRequestContext, ws: Workspace, token: string): Promise<string> {
  let id: string | undefined;
  await expect.poll(async () => {
    id = (await openRequests(request, ws)).find((r) => r.qa[0]?.markdown.includes(token))?.id;
    return id;
  }, { message: `a request holding "${token}"` }).toBeTruthy();
  return id!;
}

/** Answer question `number` of request `id` as `main` does, through the answer route. */
export async function answerAsMain(request: APIRequestContext, ws: Workspace, id: string, number: number, answer: string): Promise<void> {
  const res = await request.post(`${ws.url}api/decisions/answer`, { data: { id, number, answer, from: 'main' } });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Whether Tower still has request `id` open, from its thread route. */
export async function threadOpen(request: APIRequestContext, ws: Workspace, id: string): Promise<boolean> {
  const res = await request.get(`${ws.url}api/decisions/thread?id=${encodeURIComponent(id)}`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { thread: { open: boolean } }).thread.open;
}

/** A card's questions and answers, one per entry. */
export function threadEntries(scope: Locator): Locator {
  return scope.getByRole('list', { name: 'Questions and answers' }).getByRole('listitem');
}

/** Whether anything on the page is wider than the screen. */
export async function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => [document.scrollingElement, document.querySelector('.decisions-content')]
    .some((el) => el !== null && el.scrollWidth > el.clientWidth));
}

/**
 * A full-page screenshot, attached to the test. The stand-in records what it is sent without drawing
 * it, so Tower's on-screen check (#1584) calls each delivery unconfirmed, and the Tower page shows a
 * toast saying so for 4 s; the screenshot waits for it to go, as the owner would see the page.
 */
export async function screenshot(page: Page, name: string): Promise<void> {
  await expect(page.locator('#toast-container .toast')).toHaveCount(0, { timeout: 10_000 });
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

/** The Tower page, on its Attention tab. */
export async function openTowerAttention(page: Page): Promise<void> {
  await page.goto(`${TOWER_URL}/`);
  await showTowerAttention(page);
}

/** On the Tower page, already loaded: its Attention tab. */
export async function showTowerAttention(page: Page): Promise<void> {
  const tab = page.getByRole('tab', { name: /^Attention\b/ });
  await expect(tab).toBeVisible({ timeout: 15_000 });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/** The workspace's dashboard, on its Attention tab. */
export async function openWorkspaceAttention(page: Page, ws: Workspace): Promise<void> {
  await page.goto(ws.url);
  const tab = page.getByRole('tab', { name: /Attention/ });
  await expect(tab).toBeVisible({ timeout: 15_000 });
  await tab.click();
  await expect(page.locator('.decisions-view')).toBeVisible({ timeout: 10_000 });
}

/** On the Tower page: choose `ws` in the form's selector, type `text` and press Send. */
export async function sendFromTowerPage(page: Page, ws: Workspace, text: string, shot?: string): Promise<void> {
  const form = page.locator('.codev-machine-decisions__form');
  const selector = form.getByRole('combobox', { name: 'Workspace to ask' });
  await expect(selector.getByRole('option', { name: ws.name, exact: true })).toHaveCount(1, { timeout: 15_000 });
  await selector.selectOption({ label: ws.name });
  const box = form.getByRole('textbox', { name: `Ask ${ws.name}'s main architect`, exact: true });
  await box.fill(text);
  if (shot) await screenshot(page, shot);
  await form.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(box).toHaveValue('', { timeout: 10_000 });
}

/** A string as a regular expression that matches it literally. */
function literally(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * On the Tower page: the row of `ws`'s request titled `title`, by its fold control, which names the request
 * open or folded (Issue #2459: an open row's card says its words, not the row).
 */
export function requestRow(page: Page, ws: Workspace, title: string): Locator {
  return page.locator('#machine-tab-panel-decisions li.codev-machine-request')
    .filter({ has: page.locator('.codev-machine-decision__ref', { hasText: ws.name }) })
    .filter({ has: page.getByRole('button', { name: new RegExp(`^(Show|Hide) ${literally(ws.name)}'s request: .*${literally(title)}`) }) });
}

/** Open a request's row in place (a lone one may have opened itself), and return its card. */
export async function openRow(row: Locator, title: string): Promise<Locator> {
  const chevron = row.locator('.codev-machine-chevron');
  await expect(chevron).toBeVisible({ timeout: 15_000 });
  await expect(async () => {
    if ((await chevron.getAttribute('aria-expanded')) !== 'true') await chevron.click();
    await expect(chevron).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  const card = row.getByRole('article', { name: title, exact: true });
  await expect(card).toBeVisible();
  return card;
}

/** Reply in a request's card, as the owner. */
export async function reply(card: Locator, text: string): Promise<void> {
  const box = card.getByRole('textbox', { name: 'Ask main', exact: true });
  await box.fill(text);
  await card.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(threadEntries(card).filter({ hasText: text })).toBeVisible({ timeout: 10_000 });
  await expect(box).toHaveValue('');
}

/** A question the stand-in got and has not answered shows the pending word, and that main is responding (Issue #2295). */
export async function expectDelivered(entry: Locator): Promise<void> {
  await expect(entry).toContainText('main is responding', { timeout: 30_000 });
  await expect(entry.locator('.decisions-pending')).toBeVisible();
}
