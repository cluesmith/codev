/**
 * Spec 2045 (plan phase 9), Issue #2060: the Tower page's Machine view, across its Overview, Decisions
 * and Workspaces tabs, end to end in a real browser. Runs only
 * through `playwright.machine-manager.config.ts`: a fresh Tower on a throwaway port, running the stub
 * Machine Manager, with workspace architects that run a stub (never a harness).
 *
 * - **The real path.** Three workspaces made here: `view-alpha` and `view-beta` running, each with a
 *   Decisions file (`main-1` in both, so the ids collide), and `view-gamma` known and stopped. A
 *   Decisions row expands and rules through the dashboard's own card and route; a refusal keeps the
 *   draft; an item ruled in the dashboard's tab holds the Machine list's draft; Start on a stopped
 *   workspace moves it into the tree; a stopped workspace with open decisions and a retired config
 *   shows nothing of either (Issue #2156); the escape hatch (R19b) lists and starts workspaces; the
 *   Machine Manager's pane offers Start only while it is not running, and nothing offers Restart.
 * - **Add and Stop (#2061).** `view-delta` is added through the Workspaces tab's form (a refused path keeps
 *   the form and says why) and lands open, in view and focused; its Stop asks in the row (Cancel,
 *   Escape and moving away leave it running), a refusal and a stop the next read does not show are
 *   said on the row, and a confirmed stop moves it to the stopped group with Start. Stop exists only
 *   on running workspaces' rows. `view-epsilon` is added and stopped the same way under the prefix stand-in.
 * - **Tree states.** `page.route` answers the agents and decisions reads with fixed reports, for the
 *   states a stub cannot produce: builders at a gate, working, idle, finished, asking and exited; two
 *   architects; no architect; an owner that is not running. Against them: keyboard use of the tree,
 *   a live update that keeps place, the filter, each icon's target in another tab (locally and
 *   under the prefix stand-in), the disabled IDE icon, a refused Start, and 360 px.
 * - **Under Codev Cloud's policy** (the prefix stand-in): item content stays inert (R19a), a
 *   Decisions image loads from a `blob:` URL and the item can still be ruled, and the pane's files
 *   are hashed, cached and gzipped (R19c).
 * - **The Overview (#2060, Spec 2093).** Its blocks in the owner's order (Machine, Decisions,
 *   Workspaces), the Workspaces block's table and no stopped count; each kind of row lands on its tab
 *   at its row (a decision open and in view; an agent or a workspace open, in view and focused),
 *   clearing a filter that hides the target and leaving the remembered expansion as it was; the
 *   Attention label carries what waits and what is stuck (Spec 2294), and drops each on a live update;
 *   the decisions are read every 2 s on Overview and Decisions, and more rarely elsewhere.
 * - **Questions and answers (Spec 2209).** The owner asks on an item from its row, at both widths and
 *   under the prefix stand-in, and the answer appears there; a closed row says where a question
 *   stands. The architect is the stub, so the test answers for it.
 * - **Answering by choosing (Issue #2431).** One press of an open row's send button sends the
 *   recommended word; the row leaves, the done line says so and the next row's toggle takes the focus.
 *   Esc closes a row and keeps its draft, the focus on its toggle; a closed row says `Not sent` for the
 *   owner's draft and nothing for the page's own choice.
 * - **Screenshots** of the four tabs at 1440, 1024, 700 and 360 px, and of the open Add form and a row
 *   asking to stop at 1440 and 360 px (#2061), only when
 *   `CODEV_2045_SCREENSHOTS` names a folder outside the repository. They show this machine's paths,
 *   so they stay local.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type {
  DecisionItem,
  DecisionQaEntry,
  ServedAgentState,
  MachineAgentsReport,
  MachineAgentsWorkspace,
  MachineArchitectRow,
  MachineBuilderRow,
  MachineDecisionsReport,
  MachineDecisionsWorkspace,
  MachineStatus,
  MachineUsageReport,
  MachineWorkspace,
  StuckTerminal,
} from '@cluesmith/codev-types';
import { startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';
import {
  LIVE,
  expandRow,
  keyedJson,
  launchWorkspaces,
  makeWorkspaces,
  openTower,
  removeWorkspaces,
  showMachineViewTab,
  machineManagerAction,
  machineViewTab,
  machineTree,
  stopWorkspaces,
  stoppedWorkspaceRow,
  workspaceRow,
  type Workspaces,
} from './machine-manager-page.js';

test.describe.configure({ mode: 'serial' });

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../../../');
const AFX = path.resolve(import.meta.dirname, '../../../../bin/afx.js');
const DECISIONS_FILE = 'codev/state/pending-decisions.md';
const TOWER = 'machine-view-tower';
/** The pane's script, bare or at its hashed URL (R19c): a glob would not match the query. */
const PANE_SCRIPT_URL = /\/pane\/machine-manager-pane\.js(\?|$)/;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// Made in beforeAll, removed in afterAll.
let MADE: Workspaces | undefined;
let ALPHA = '';
let BETA = '';
let GAMMA = '';
/** Added and stopped through the page (#2061), locally and under the prefix stand-in. */
let DELTA = '';
let EPSILON = '';
let STAND_IN: PrefixStandIn;

function b64url(value: string): string {
  return Buffer.from(value).toString('base64url');
}

// ---------------------------------------------------------------------------
// Decisions files
// ---------------------------------------------------------------------------

/** A stamp the parser converts: `YYYY-MM-DD HH:mm UTC`, `ago` before now. */
function stamp(ago: number): string {
  return new Date(Date.now() - ago).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

const YOUR_WORD = '**Your word:** `approve` = merge it / `check-first` = look again first / `hold`';

interface FileItem {
  id: string;
  ago: number;
  question: string;
  body?: string;
  /** Spec 2209: its `**Kind:**` line's kind; none, a decision. */
  kind?: string;
}

/** A Decisions file holding `items` under `## Open`, newest first as the hub writes it. */
function decisionsFile(items: FileItem[]): string {
  const open = [...items].sort((a, b) => a.ago - b.ago).map((item) => `### ${item.id} · ${stamp(item.ago)} · ${item.question}

${item.kind ? `**Kind:** ${item.kind}\n\n` : ''}${item.body ?? `- **Problem:** ${item.question.toLowerCase()}`}
- **Recommendation (main):** approve.

${YOUR_WORD}
`);
  return `# Pending owner decisions (hub: main)

Newest first.

## Open

${open.join('\n')}
## Ruled
`;
}

const QUESTION = {
  alpha1: 'Merge the alpha cache fix?',
  alpha2: 'Ship the alpha release notes?',
  beta1: 'Merge the beta refund rounding fix?',
};

function writeDecisions(workspace: string, text: string): void {
  const file = path.join(workspace, DECISIONS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function readDecisions(workspace: string): string {
  return fs.readFileSync(path.join(workspace, DECISIONS_FILE), 'utf8');
}

/** `text` with `inserted` on the lines after the Your-word line of the item headed `heading`: what a ruling writes. */
function withRuling(text: string, heading: string, inserted: string): string {
  const start = text.indexOf(heading);
  expect(start, `the item ${heading}`).toBeGreaterThanOrEqual(0);
  const anchor = text.indexOf(`${YOUR_WORD}\n`, start) + YOUR_WORD.length + 1;
  return `${text.slice(0, anchor)}${inserted}${text.slice(anchor)}`;
}

// ---------------------------------------------------------------------------
// The Machine view's tabs
// ---------------------------------------------------------------------------

const panel = (page: Page, tab: 'overview' | 'decisions' | 'workspaces' | 'machine') => page.locator(`#machine-tab-panel-${tab}`);
const decisionsSection = (page: Page) => panel(page, 'decisions').getByRole('region', { name: 'Attention', exact: true });
const decisionRows = (page: Page) => decisionsSection(page).locator('li.codev-machine-decision');
/**
 * Every Decisions row's `workspace › id`, in order: a folded row's link, or an open item row's fold control,
 * which names it while its link is gone (Issue #2443: the card's head then says it).
 */
const decisionRefs = (page: Page): Promise<string[]> => decisionsSection(page)
  .locator('.codev-machine-decision__ref, li.codev-machine-decision[data-expanded]:not(.codev-machine-request) > .codev-machine-decision__row > .codev-machine-chevron')
  .evaluateAll((parts) => parts.map((part) => (part.classList.contains('codev-machine-chevron')
    ? (part.getAttribute('aria-label') ?? '').replace(/^Hide /, '')
    : part.textContent ?? '')));
/**
 * A Decisions row by its `workspace › id`, open or folded: by its fold control, which names it either way, where
 * its link is there only while it is folded (Issue #2443).
 */
const decisionRow = (page: Page, ref: string) => decisionRows(page)
  .filter({ has: page.locator(`.codev-machine-chevron[aria-label="Show ${ref}"], .codev-machine-chevron[aria-label="Hide ${ref}"]`) });
const card = (scope: Locator, question: string) => scope.getByRole('article', { name: question, exact: true });
const comment = (scope: Locator) => scope.getByRole('textbox', { name: /^Your own answer/ });
/** A card's questions and answers, one per entry (Spec 2209). */
const threadEntries = (scope: Locator) => scope.getByRole('list', { name: 'Questions and answers' }).getByRole('listitem');
/** Issue #2439: on a card that takes a word, its one box holds a question, and `Ask its architect` sends it. */
const askButton = (itemCard: Locator) => itemCard.getByRole('button', { name: 'Ask its architect', exact: true });
const hatch = (page: Page) => page.locator('#machine-hatch');
/** One of the Overview's blocks, by the start of its heading ("Attention · 3 waiting", "Workspaces · …", "Machine"). */
const overviewBlock = (page: Page, heading: 'Attention' | 'Harnesses' | 'Workspaces' | 'Machine') => panel(page, 'overview').getByRole('region', { name: new RegExp(`^${heading}\\b`) });
/** A line of an Overview block, by its text. */
const overviewLine = (block: Locator, text: string | RegExp) => block.getByRole('listitem').filter({ hasText: text }).getByRole('link');
/** The Overview's Workspaces table (Spec 2093 R3). */
const workspaceTable = (block: Locator) => block.getByRole('table', { name: 'Workspaces' });
/** A workspace's link in the Overview's Workspaces table, by its name. */
const workspaceLink = (block: Locator, name: string) => workspaceTable(block).getByRole('link', { name: new RegExp(`^${name}\\b`) });
/** The Machine Manager's controls: not its terminal's, nor the pane's + Shell in its line (Spec 2225). */
const paneControls = (page: Page) => page.locator('.codev-mm-pane__header .codev-mm-pane__controls').getByRole('button');
/** The Workspaces tab's Add, its form and the form's field (#2061). */
const addButton = (page: Page) => page.getByRole('button', { name: 'Add a workspace' });
const addForm = (page: Page) => page.getByRole('form', { name: 'Add a workspace' });
const addField = (page: Page) => addForm(page).getByRole('textbox', { name: "Directory on Tower's machine" });
/** A running workspace's question before a stop, by the start of its words. */
const stopQuestion = (row: Locator, name: string) => row.getByRole('group', { name: new RegExp(`^Stop ${name}\\?`) });
const paneStatus = (page: Page) => page.locator('.codev-mm-pane__status');

/** A tree row by its name (a workspace, architect, builder, fold or group); `first` among rows of the same name. */
function treeRow(page: Page, name: string): Locator {
  return machineTree(page).getByRole('row', { name, exact: true }).first();
}

/**
 * The stopped group on the real Tower, whatever its count: Tower also knows any workspace an earlier
 * suite in this run left behind (a crashed one keeps its folder until the sweep), and this suite's own
 * stopped workspace is checked by name.
 */
function realStoppedGroup(page: Page): Locator {
  return machineTree(page).getByRole('row', { name: /^Stopped workspaces · \d+$/ }).first();
}

/** The names of the tree's rows on screen, top to bottom. */
async function rowNames(page: Page): Promise<string[]> {
  return machineTree(page).getByRole('row').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label') ?? ''));
}

/** The name of the tree row holding keyboard focus (the row itself, not a control in it), or null. */
async function focusedRow(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.activeElement;
    return active && active.getAttribute('role') === 'row' ? active.getAttribute('aria-label') : null;
  });
}

/** Collect the CSP violations the page reports, from its first script on. */
async function recordViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __violations: string[] }).__violations = seen;
    document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
}

async function violations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __violations: string[] }).__violations);
}

/** Ask the Machine view to read again, as the page does on each event from Tower (the pane's own API). */
async function nudge(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { codevMachineManagerPane: { machine: { nudge(): void } } }).codevMachineManagerPane.machine.nudge());
}

// ---------------------------------------------------------------------------
// The fixed reports, for the states a stub cannot produce
// ---------------------------------------------------------------------------

/** Where the fixture's workspaces claim to be: nothing is there, and nothing reads it. */
const FIXTURE_ROOT = '/srv/machine-fixture';
const fixturePath = (name: string) => `${FIXTURE_ROOT}/${name}`;

function iso(ago: number): string {
  return new Date(Date.now() - ago).toISOString();
}

function served(state: ServedAgentState['state'], ago: number, extra: Partial<ServedAgentState> = {}): ServedAgentState {
  const activity = state === 'working' || state === 'needs-input' || state === 'idle' ? state : null;
  return { state, since: iso(ago), source: 'harness', alive: state !== 'dead', activity, activityAt: iso(ago), backgroundWork: false, ...extra };
}

function architect(name: string, tabId: string, agentState: ServedAgentState): MachineArchitectRow {
  return { name, tabId, agentState, lastDataAt: iso(10_000) };
}

function builder(workspace: string, id: string, extra: Partial<MachineBuilderRow>): MachineBuilderRow {
  const issueId = /(\d+)$/.exec(id)![1];
  return {
    id,
    tabId: `builder-${id}`,
    issueId,
    issueTitle: `Issue ${issueId}`,
    protocol: id.split('-')[0],
    phase: 'implement',
    protocolPhase: 'implement',
    planPhases: [],
    progress: 50,
    estimate: null,
    blockedGate: null,
    blockedSince: null,
    spawnedByArchitect: 'main',
    worktreePath: `${fixturePath(workspace)}/.builders/${id}`,
    roleId: `builder-${id}`,
    pr: null,
    agentState: served('idle', 20 * MIN),
    lastDataAt: iso(20 * MIN),
    ...extra,
  };
}

function running(name: string, architects: MachineArchitectRow[], builders: MachineBuilderRow[]): MachineAgentsWorkspace {
  return { path: fixturePath(name), name, running: true, lastUsed: iso(HOUR), error: null, architects, builders };
}

function stopped(name: string, lastUsedAgo: number): MachineAgentsWorkspace {
  return { path: fixturePath(name), name, running: false, lastUsed: iso(lastUsedAgo), error: null, architects: [], builders: [] };
}

/** `air-2044`'s served state, which the live-update test changes. */
type AirState = 'working' | 'asking';

/**
 * The machine: `codev` with architects `main` and `review` (and builders owned by `ide`, which is not
 * running), `shop-api` with no architect, `docs-site` whose architect is asking, `mobile-app` idle
 * for two days, and three stopped workspaces.
 */
function agentsFixture(air: AirState = 'working', ide = { available: true, reason: null as string | null }): MachineAgentsReport {
  const airState = air === 'working'
    ? served('working', 2 * MIN)
    : served('needs-input', 30_000, { needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm test' } });
  const codevBuilders = [
    builder('codev', 'aspir-2045', {
      issueTitle: 'Tower page: the right panel as a Machine view',
      phase: 'review',
      protocolPhase: 'review',
      blockedGate: 'pr',
      blockedSince: iso(12 * MIN),
      pr: { number: 2051, merged: false, draft: false },
      agentState: served('blocked', 12 * MIN, { activity: 'idle' }),
    }),
    builder('codev', 'air-2044', {
      issueTitle: 'Afx send: quote the target in errors',
      phase: 'phase_2',
      planPhases: [
        { id: 'phase_1', title: 'One', status: 'complete' },
        { id: 'phase_2', title: 'Two', status: 'in_progress' },
        { id: 'phase_3', title: 'Three', status: 'pending' },
      ],
      agentState: airState,
      lastDataAt: iso(2_000),
    }),
    builder('codev', 'bugfix-2039', { issueTitle: 'Overview cache drops a title', spawnedByArchitect: null }),
    builder('codev', 'spir-2010', { phase: 'verified', protocolPhase: 'verified', progress: 100 }),
    builder('codev', 'bugfix-2001', { pr: { number: 2002, merged: true, draft: false }, agentState: served('dead', 3 * HOUR) }),
    builder('codev', 'aspir-1990', {
      issueTitle: 'Caching designs for the overview read',
      spawnedByArchitect: 'review',
      pr: { number: 1998, merged: false, draft: true },
      agentState: served('idle', 40 * MIN),
    }),
    builder('codev', 'aspir-2033', { spawnedByArchitect: 'review', agentState: served('dead', 2 * HOUR) }),
    builder('codev', 'pir-1980', { issueTitle: 'IDE: open a builder worktree', spawnedByArchitect: 'ide' }),
  ];
  return {
    generatedAt: new Date().toISOString(),
    ide,
    workspaces: [
      running('codev', [
        architect('main', 'architect', served('working', 2 * MIN)),
        architect('review', 'architect:review', served('idle', 40 * MIN)),
      ], codevBuilders),
      running('shop-api', [], [builder('shop-api', 'bugfix-321', { spawnedByArchitect: null, pr: { number: 321, merged: false, draft: null } })]),
      running('docs-site', [
        architect('main', 'architect', served('needs-input', 4 * MIN, { needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm run deploy:preview' } })),
      ], []),
      running('mobile-app', [architect('main', 'architect', served('idle', 2 * DAY + HOUR))], []),
      stopped('old-api', 3 * DAY),
      stopped('blog', 9 * DAY),
      stopped('infra', 20 * DAY),
    ],
  };
}

function item(id: string, ago: number, question: string, body: string): DecisionItem {
  return {
    id,
    stamp: { raw: stamp(ago), instant: iso(ago) },
    question,
    bodyMarkdown: body,
    options: [
      { word: 'approve', description: 'merge it', recommended: true },
      { word: 'check-first', description: 'look again first', recommended: false },
    ],
    currentRuling: '',
    qa: [],
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
  };
}

function decisionsWorkspace(name: string, items: DecisionItem[]): MachineDecisionsWorkspace {
  return {
    path: fixturePath(name),
    name,
    hasFile: true,
    filePath: DECISIONS_FILE,
    open: { path: DECISIONS_FILE, version: `v-${name}`, items, problems: [] },
    reason: null,
  };
}

/** Open decisions in two workspaces: `codev` (two) and `shop-api` (one). */
function decisionsFixture(): MachineDecisionsReport {
  return {
    generatedAt: new Date().toISOString(),
    workspaces: [
      decisionsWorkspace('codev', [
        item('main-96', 12 * MIN, 'Merge PR #2051, the Machine view for the Tower page?', '- **Problem:** the right panel answers what exists, not what needs you.\n- **Fix:** the Machine view.'),
        item('review-7', DAY, 'Which of two caching designs for the overview read?', '- **Options:** (a) `approve` = design B (b) `check-first` = compare again'),
      ]),
      decisionsWorkspace('shop-api', [item('main-14', 2 * HOUR, 'Merge PR #321, the refund rounding fix?', '- **Problem:** refunds round down.')]),
      decisionsWorkspace('docs-site', []),
      decisionsWorkspace('mobile-app', []),
    ],
  };
}

/** The fixture's decisions with `docs-site`'s architect stuck at the permission prompt it asks with (Spec 2294). */
function withStuck(report: MachineDecisionsReport): MachineDecisionsReport {
  const stuck: StuckTerminal = {
    id: 'stuck.architect.main',
    kind: 'architect',
    agent: 'main',
    cause: 'asks',
    since: iso(4 * MIN),
    why: 'It asks permission: Bash npm run deploy:preview.',
    action: 'Read the prompt in its terminal and answer it there.',
    heldMessages: 0,
    tabId: 'architect',
    terminalId: 'docs-main',
    harness: 'claude',
  };
  return { ...report, machineManagerStuck: null, workspaces: report.workspaces.map((ws) => ({ ...ws, stuck: ws.name === 'docs-site' ? [stuck] : [] })) };
}

interface Fixture {
  agents: MachineAgentsReport;
  decisions: MachineDecisionsReport;
  /** The owner's minutes per fixture workspace name (Spec 2093); none given, every row has none. */
  minutes?: Record<string, number>;
  /** Claude tokens per fixture workspace name (Spec 2093); none given, every row has none. */
  tokens?: Record<string, number>;
}

/**
 * The usage read, made up (Spec 2093): a day of load and memory peaks, no quota, and the tokens and
 * the owner's minutes per fixture workspace. Tower's own answer is not used: its record of the
 * owner's input depends on what other tests typed.
 */
function usageFixture(minutes: Record<string, number>, tokens: Record<string, number>): MachineUsageReport {
  const bucketMs = 5 * MIN;
  const end = Math.floor(Date.now() / bucketMs) * bucketMs;
  const buckets = Array.from({ length: 288 }, (_, i) => ({
    at: new Date(end - (288 - i) * bucketMs).toISOString(),
    loadPeak: 3 + 2 * Math.sin(i / 20) + (i % 37 === 0 ? 6 : 0),
    memoryUsedPeak: (20 + 4 * Math.sin(i / 50)) * 1024 ** 3,
  }));
  return {
    generatedAt: new Date().toISOString(),
    load: {
      since: new Date(end - DAY).toISOString(),
      bucketMinutes: 5,
      cpus: 12,
      memoryTotal: 32 * 1024 ** 3,
      loadReason: null,
      buckets,
      latest: { at: new Date(end).toISOString(), load: 3.4, memoryUsed: 21 * 1024 ** 3 },
    },
    usage: {
      windowStart: new Date(end - DAY).toISOString(),
      windowEnd: new Date().toISOString(),
      rows: [...new Set([...Object.keys(minutes), ...Object.keys(tokens)])].map((name) => {
        const n = tokens[name] ?? 0;
        const input = Math.round(n * 0.12);
        const output = Math.round(n * 0.06);
        return {
          path: fixturePath(name),
          tokens: n > 0 ? [{ harness: 'claude' as const, input, cachedInput: n - input - output, output }] : [],
          minutes: minutes[name] ?? 0,
        };
      }),
      tokens: {
        state: 'read',
        asOf: new Date(end).toISOString(),
        sources: [
          { harness: 'claude', state: 'read', reason: null },
          { harness: 'codex', state: 'read', reason: null },
          { harness: 'gemini', state: 'not-recorded', reason: 'Gemini keeps no session records Codev can read' },
        ],
      },
      time: { state: 'read', since: null, reason: null },
      quota: [],
    },
    usageReason: null,
  };
}

/**
 * Answer the page's three machine reads from `fixture` (read at each request, so a test changes what
 * the next read sees), and every navigation to a fixture workspace's dashboard or to the IDE with a
 * stand-in page, so a new tab's URL can be checked without a real workspace behind it.
 */
/**
 * A fixture workspace as `/api/machine` lists a running one, its decisions fields made as the real
 * route makes them from the same read (`machineWorkspaceDecisions`: the unruled items under `## Open`,
 * null with a reason when there is no file or it cannot be read). Nothing else of it is read.
 */
function fixtureMachineWorkspace(ws: MachineDecisionsWorkspace): MachineWorkspace {
  const decisions = ws.open !== null
    ? { decisionsFile: true, openDecisions: ws.open.items.filter((entry) => entry.currentRuling === '').length, decisionsReason: null }
    : ws.hasFile === false
      ? { decisionsFile: false, openDecisions: null, decisionsReason: `there is no Decisions file in ${ws.name}` }
      : { decisionsFile: ws.hasFile, openDecisions: null, decisionsReason: ws.reason ?? 'no reason given' };
  return { path: ws.path, name: ws.name, running: true, agents: [], repository: null, repositoryReason: 'not read: a fixture workspace', ...decisions };
}

async function serveFixture(page: Page, context: BrowserContext, fixture: Fixture): Promise<void> {
  // #2250: off Overview and Attention the page takes each workspace's waiting count from
  // `/api/machine`. Tower's own answer lists Tower's workspaces, not the fixture's, so it is served
  // with the fixture's running workspaces in their place, as the real route would list them.
  // The page polls this read, so one can still be on its way to Tower when the test ends: the
  // `afterEach` below unroutes it.
  await page.route('**/api/machine', async (route) => {
    const response = await route.fetch();
    const machine = (await response.json()) as MachineStatus;
    await route.fulfill({ response, json: { ...machine, workspaces: fixture.decisions.workspaces.map(fixtureMachineWorkspace) } });
  });
  await page.route('**/api/machine/agents', (route) => route.fulfill({ json: fixture.agents }));
  await page.route('**/api/machine/decisions', (route) => route.fulfill({ json: fixture.decisions }));
  await page.route('**/api/machine/usage', (route) => route.fulfill({ json: usageFixture(fixture.minutes ?? {}, fixture.tokens ?? {}) }));
  await page.route('**/api/ide/session', (route) => route.fulfill({ status: 200, json: { ok: true } }));
  await context.route(
    (url) => url.pathname.includes('/workspace/') || url.pathname.endsWith('/ide/'),
    (route) => (route.request().isNavigationRequest()
      ? route.fulfill({ status: 200, contentType: 'text/html', body: '<title>stand-in</title>' })
      : route.continue()),
  );
}

/** The URL of the tab a click on `target` opens, the tab closed after. */
async function openedUrl(context: BrowserContext, target: Locator): Promise<URL> {
  const [opened] = await Promise.all([context.waitForEvent('page'), target.click()]);
  await expect.poll(() => opened.url()).not.toBe('about:blank');
  const url = new URL(opened.url());
  await opened.close();
  return url;
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

// #2250: a fixture's `/api/machine` read still on its way to Tower when its test ends has no page
// left to answer; dropped here, so it is not raised in the next test.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test.beforeAll(async ({ browser }) => {
  MADE = makeWorkspaces('spec-2045-machine-view', ['view-alpha', 'view-beta', 'view-gamma', 'view-delta', 'view-epsilon']);
  [ALPHA, BETA, GAMMA, DELTA, EPSILON] = MADE.paths;
  writeDecisions(ALPHA, decisionsFile([
    { id: 'main-1', ago: 3 * HOUR, question: QUESTION.alpha1 },
    { id: 'main-2', ago: HOUR, question: QUESTION.alpha2 },
  ]));
  writeDecisions(BETA, decisionsFile([{ id: 'main-1', ago: 2 * HOUR, question: QUESTION.beta1 }]));
  STAND_IN = await startPrefixStandIn({ towerPort: Number(process.env.TOWER_TEST_PORT), tower: TOWER });
  const page = await browser.newPage();
  await openTower(page);
  // Gamma is launched once, so Tower knows it, and stopped: the stopped workspace of these tests.
  await launchWorkspaces(page, [ALPHA, BETA, GAMMA]);
  await stopWorkspaces(page, [GAMMA]);
  await expectRunning(page, GAMMA, false);
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await openTower(page);
  try {
    await stopWorkspaces(page, [ALPHA, BETA, GAMMA, DELTA, EPSILON]);
  } finally {
    await page.close();
    await STAND_IN?.close();
    removeWorkspaces(MADE);
  }
});

/** Wait until the page's Tower lists `workspace` as running, or as not running. */
async function expectRunning(page: Page, workspace: string, isRunning: boolean): Promise<void> {
  await expect.poll(async () => {
    const status = await keyedJson<{ instances: Array<{ workspacePath: string; running: boolean }> }>(page, './api/status');
    return status.json.instances.some((i) => i.workspacePath === workspace && i.running);
  }, { timeout: 30_000 }).toBe(isRunning);
}

// ---------------------------------------------------------------------------
// The real path
// ---------------------------------------------------------------------------

test.describe('Spec 2045 — the Machine view on a real Tower', () => {
  test('Attention lists every open item of every running workspace, oldest first, ids colliding across workspaces; a row rules through the shared card and leaves the list', async ({ page }) => {
    await openTower(page);
    await showMachineViewTab(page, 'Attention');
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-alpha › main-1', 'view-beta › main-1', 'view-alpha › main-2']);
    await expect(decisionsSection(page).locator('.codev-machine-decisions__count')).toHaveText('· 3 waiting');
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 3');
    for (const row of await decisionRows(page).all()) await expect(row).toContainText('main recommends approve');
    // Three rows: all start collapsed.
    await expect(decisionsSection(page).getByRole('article')).toHaveCount(0);
    // The workspaces' rows carry their counts.
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'view-alpha')).toContainText('2 waiting on you');
    await expect(workspaceRow(page, 'view-beta')).toContainText('1 waiting on you');

    // Beta's main-1 opens in place to the Decisions tab's own card and form.
    await showMachineViewTab(page, 'Attention');
    const beta = decisionRow(page, 'view-beta › main-1');
    await beta.getByRole('button', { name: 'Show view-beta › main-1' }).click();
    const betaCard = card(beta, QUESTION.beta1);
    await expect(betaCard).toBeVisible();
    // Issue #2439: the page chooses no word, not even the recommended one, and the button says what it needs.
    await expect(betaCard.getByRole('button', { pressed: true })).toHaveCount(0);
    await expect(betaCard.getByRole('button', { name: 'Choose a word or type your answer', exact: true })).toHaveAttribute('aria-disabled', 'true');

    // Rule it: the word lands under beta's item, and nothing in alpha's file (whose main-1 shares the id).
    const alphaBefore = readDecisions(ALPHA);
    const betaBefore = readDecisions(BETA);
    const text = 'approve; the rounding test covers it.';
    await betaCard.getByRole('button', { name: /^approve/ }).click();
    await comment(betaCard).fill(text);
    await betaCard.getByRole('button', { name: /^Send “/ }).click();

    // It leaves the list without a reload; the file holds exactly the inserted lines.
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-alpha › main-1', 'view-alpha › main-2']);
    await expect(decisionsSection(page).locator('.codev-machine-decisions__count')).toHaveText('· 2 waiting');
    expect(readDecisions(BETA)).toBe(withRuling(betaBefore, `### main-1 · `, `approve\n\n${text}\n`));
    expect(readDecisions(ALPHA)).toBe(alphaBefore);
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 2');
    // Its workspace's row loses its chip.
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'view-beta')).not.toContainText('waiting on you');
  });

  test("a refused ruling shows on the card and keeps the draft", async ({ page }) => {
    await openTower(page);
    await showMachineViewTab(page, 'Attention');
    const alpha = decisionRow(page, 'view-alpha › main-1');
    await expect(alpha).toBeVisible({ timeout: 15_000 });
    await alpha.getByRole('button', { name: 'Show view-alpha › main-1' }).click();
    const alphaCard = card(alpha, QUESTION.alpha1);
    await alphaCard.getByRole('button', { name: /^check-first/ }).click();
    const draft = 'check the cache keys first.';
    await comment(alphaCard).fill(draft);

    // The route refuses an item that changed since it was shown. The request carries a fingerprint
    // the item no longer has, as if it had changed meanwhile, so Tower itself refuses it.
    const before = readDecisions(ALPHA);
    await page.route('**/api/decisions/rule', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
      await route.continue({ postData: JSON.stringify({ ...body, fingerprint: 'a-fingerprint-from-before' }) });
    }, { times: 1 });
    const [ruled] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/decisions/rule')),
      alphaCard.getByRole('button', { name: /^Send “/ }).click(),
    ]);
    expect(ruled.status()).toBe(409);
    await expect(alphaCard.getByRole('alert')).toHaveText('Item main-1 changed since it was shown; review it and submit again.');
    await expect(alphaCard.getByRole('button', { name: /^check-first/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(comment(alphaCard)).toHaveValue(draft);
    expect(readDecisions(ALPHA)).toBe(before);
    // The draft survives the list's re-reads (every 2 s).
    await page.waitForTimeout(4_500);
    await expect(comment(alphaCard)).toHaveValue(draft);
  });

  test("an item ruled in the dashboard's Attention tab holds the Machine list's draft, named with its workspace, until discarded", async ({ page, context }) => {
    await openTower(page);
    await showMachineViewTab(page, 'Attention');
    const row = decisionRow(page, 'view-alpha › main-2');
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.getByRole('button', { name: 'Show view-alpha › main-2' }).click();
    const machineCard = card(row, QUESTION.alpha2);
    await machineCard.getByRole('button', { name: /^check-first/ }).click();
    await comment(machineCard).fill('hold the notes for the review.');

    // The same item, ruled in the workspace's dashboard (its Decisions tab).
    const dashboard = await context.newPage();
    await dashboard.goto(`/workspace/${b64url(ALPHA)}/?tab=decisions`);
    const tabCard = card(dashboard.locator('.decisions-view'), QUESTION.alpha2);
    await expect(tabCard).toBeVisible({ timeout: 15_000 });
    await tabCard.getByRole('button', { name: /^approve/ }).click();
    await tabCard.getByRole('button', { name: /^Send “/ }).click();
    await expect(tabCard.locator('pre.decisions-ruling-text')).toHaveText('approve');
    await dashboard.close();

    // The Machine list holds the draft at its top, read-only, and the item has left the list.
    const held = decisionsSection(page).getByRole('article', { name: 'Held draft for main-2 in view-alpha' });
    await expect(held).toBeVisible({ timeout: 15_000 });
    await expect(held.getByRole('note')).toHaveText('Text has been written under main-2 since you started this draft, so the tab no longer writes to it, and this draft was not sent.');
    await expect(held.locator('pre')).toHaveText('check-first\n\nhold the notes for the review.');
    await expect.poll(() => decisionRefs(page)).toEqual(['view-alpha › main-1']);
    await held.getByRole('button', { name: 'Discard' }).click();
    await expect(held).toHaveCount(0);
  });

  test('Start on a stopped workspace launches it, and it moves into the running tree', async ({ page }) => {
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    const group = realStoppedGroup(page);
    await expect(group).toBeVisible({ timeout: 15_000 });
    await expandRow(group);
    const gamma = stoppedWorkspaceRow(page, 'view-gamma');
    // Its path is its tooltip.
    await expect(gamma.locator('.codev-machine-row')).toHaveAttribute('title', GAMMA);
    await gamma.getByRole('button', { name: 'Start view-gamma' }).click();
    await expect(workspaceRow(page, 'view-gamma')).toBeVisible({ timeout: 30_000 });
    await expect(stoppedWorkspaceRow(page, 'view-gamma')).toHaveCount(0);
    await stopWorkspaces(page, [GAMMA]);
    await expectRunning(page, GAMMA, false);
  });

  // Issue #2156: Tower serves information only on running workspaces. Gamma, stopped, is given an
  // open decision and a retired config file: the page shows neither, and Tower reads neither.
  test('a stopped workspace with open decisions and a broken config shows no count and no error (Issue #2156)', async ({ page }) => {
    const retired = path.join(GAMMA, 'af-config.json');
    writeDecisions(GAMMA, decisionsFile([{ id: 'main-7', ago: HOUR, question: 'Merge the gamma fix?' }]));
    fs.writeFileSync(retired, '{}');
    try {
      await openTower(page);
      const report = await keyedJson<{ workspaces: Array<Record<string, unknown>> }>(page, './api/machine');
      expect(report.json.workspaces.find((w) => w.path === GAMMA)).toMatchObject({
        name: 'view-gamma', running: false, agents: [],
        repository: null, repositoryReason: null, decisionsFile: null, openDecisions: null, decisionsReason: null,
      });
      const route = await keyedJson<{ ok: boolean; code: string; message: string }>(page, `./workspace/${b64url(GAMMA)}/api/decisions`);
      expect(route).toEqual({
        status: 409,
        json: { ok: false, code: 'workspace-stopped', message: 'view-gamma is not running, so its Attention items are not read. Start it to see them.' },
      });

      // Workspaces: the stopped group's label counts workspaces only, and gamma's row carries no chip and no error.
      await showMachineViewTab(page, 'Workspaces');
      const group = realStoppedGroup(page);
      await expect(group).toBeVisible({ timeout: 15_000 });
      await expandRow(group);
      const gamma = stoppedWorkspaceRow(page, 'view-gamma');
      await expect(gamma).toBeVisible();
      await expect(gamma.locator('.codev-machine-chip')).toHaveCount(0);
      await expect(gamma.getByRole('alert')).toHaveCount(0);
      await expect(gamma.getByRole('button', { name: 'Start view-gamma' })).toBeEnabled();
      const folder = process.env.CODEV_2045_SCREENSHOTS;
      if (folder) {
        const out = path.resolve(folder);
        if (!path.relative(REPO_ROOT, out).startsWith('..')) throw new Error(`Screenshots show this machine's paths; refusing a folder inside the repository: ${out}`);
        fs.mkdirSync(out, { recursive: true });
        await page.screenshot({ path: path.join(out, 'issue-2156-stopped-broken-config.png') });
      }

      // Decisions: once read (rows, or none open), nothing of gamma's.
      await showMachineViewTab(page, 'Attention');
      await expect(decisionRows(page).first().or(decisionsSection(page).getByText('Nothing needs your attention.'))).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => (await decisionRefs(page)).filter((ref) => ref.includes('view-gamma'))).toEqual([]);
      await expect(decisionsSection(page).getByRole('alert')).toHaveCount(0);
    } finally {
      fs.rmSync(retired, { force: true });
      fs.rmSync(path.join(GAMMA, DECISIONS_FILE), { force: true });
    }
  });

  test("with the pane's script blocked, the hatch on Overview lists the running workspaces: a link opens a dashboard in another tab, and Start starts a stopped one (R19b)", async ({ page, context }) => {
    await page.route(PANE_SCRIPT_URL, (route) => route.fulfill({ status: 404, body: 'not found' }));
    await openTower(page);
    await expect(machineViewTab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
    await expect(panel(page, 'overview').locator('#machine-hatch')).toBeVisible();
    await expect(page.locator('#machine-hatch-reason')).toHaveText("The Machine view could not be shown: the pane's script did not load");
    await expect(hatch(page).getByRole('heading')).toHaveText(['Running workspaces', 'Stopped workspaces']);
    for (const name of ['view-alpha', 'view-beta']) await expect(hatch(page).getByRole('link', { name, exact: true })).toBeVisible({ timeout: 15_000 });
    // Decisions and Workspaces say why, and where the list is; their labels carry no count.
    for (const [name, tab] of [['Attention', 'decisions'], ['Workspaces', 'workspaces']] as const) {
      await showMachineViewTab(page, name);
      await expect(machineViewTab(page, name)).toHaveText(name);
      await expect(panel(page, tab).locator('.machine-hatch-elsewhere')).toHaveText("The Machine view could not be shown: the pane's script did not load. Overview lists the workspaces.");
    }
    await showMachineViewTab(page, 'Overview');

    const home = page.url();
    const [dashboard] = await Promise.all([context.waitForEvent('page'), hatch(page).getByRole('link', { name: 'view-beta', exact: true }).click()]);
    await dashboard.waitForLoadState();
    expect(new URL(dashboard.url()).pathname).toBe(`/workspace/${b64url(BETA)}/`);
    await dashboard.close();
    expect(page.url()).toBe(home);

    await hatch(page).getByRole('button', { name: 'Start view-gamma' }).click();
    await expectRunning(page, GAMMA, true);
    // The hatch follows the status poll: gamma becomes a link.
    await expect(hatch(page).getByRole('link', { name: 'view-gamma', exact: true })).toBeVisible({ timeout: 15_000 });
    await stopWorkspaces(page, [GAMMA]);
    await expectRunning(page, GAMMA, false);
  });

  test("Add: a refused path keeps the form and says why; an added directory's row lands open, in view and focused, noting its adoption for the visit (#2061)", async ({ page }) => {
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'view-alpha')).toBeVisible({ timeout: 15_000 });
    // By keyboard: Add sits just before the filter.
    await page.getByRole('searchbox').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(addButton(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(addField(page)).toBeFocused();
    await expect(addForm(page)).toContainText("A directory without codev/ is adopted: Codev's files are added to it.");
    await expect(addForm(page)).toContainText('To clone a repository first, ask the Machine Manager.');
    // Escape cancels, the focus back on Add.
    await page.keyboard.press('Escape');
    await expect(addForm(page)).toHaveCount(0);
    await expect(addButton(page)).toBeFocused();

    // A path that is not there: Tower refuses it; the form stays, with the path, and says why.
    await page.keyboard.press('Enter');
    const missing = path.join(MADE!.root, 'not-there');
    await addField(page).fill(missing);
    await page.keyboard.press('Enter');
    await expect(addForm(page).getByRole('alert')).toHaveText(`Could not add it: Path does not exist: ${missing}`, { timeout: 15_000 });
    await expect(addField(page)).toHaveValue(missing);
    await expect(addField(page)).toBeFocused();

    // A directory Tower launches. Its answer is the route's own, marked adopted as Tower marks a
    // directory it adopts (this one has codev/, so nothing is run in it).
    await page.route('**/api/launch', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), adopted: true } });
    }, { times: 1 });
    await addField(page).fill(DELTA);
    await page.keyboard.press('Enter');
    await expect(addForm(page)).toHaveCount(0, { timeout: 30_000 });
    const delta = workspaceRow(page, 'view-delta');
    await expect(delta).toBeFocused({ timeout: 30_000 });
    await expect(delta).toHaveAttribute('aria-expanded', 'true');
    await expect(delta).toBeInViewport();
    await expect(delta).toContainText("Adopted: Codev's files were added to it.");
    await expectRunning(page, DELTA, true);
    // The note is for the visit.
    await showMachineViewTab(page, 'Overview');
    await showMachineViewTab(page, 'Workspaces');
    await expect(delta).toBeVisible();
    await expect(delta).not.toContainText('Adopted');
  });

  test('Stop asks in the row first: Cancel, Escape and moving away leave it running; a refusal and an unseen stop are said on the row; confirmed, the workspace moves to the stopped group with Start (#2061)', async ({ page }) => {
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    const delta = workspaceRow(page, 'view-delta');
    await expect(delta).toBeVisible({ timeout: 15_000 });
    const stop = delta.getByRole('button', { name: 'Stop view-delta' });
    const question = stopQuestion(delta, 'view-delta');
    const confirm = question.getByRole('button', { name: 'Stop', exact: true });
    const posted: string[] = [];
    page.on('request', (request) => { if (request.url().endsWith('/api/stop')) posted.push(request.url()); });

    // The tree's own counts: one architect, no builders.
    await stop.click();
    await expect(question).toHaveAccessibleName('Stop view-delta? Its 1 architect stops.');
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    await expect(stop).toBeFocused();
    // By keyboard: Enter asks, Escape puts the row back.
    await page.keyboard.press('Enter');
    await expect(question).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(stop).toBeFocused();
    // Moving away puts it back.
    await stop.click();
    await expect(question).toBeVisible();
    await page.getByRole('searchbox').focus();
    await expect(question).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(posted).toEqual([]);
    await expectRunning(page, DELTA, true);

    // A refusal: said on the row, which stays running.
    await page.route('**/api/stop', (route) => route.fulfill({ json: { success: false, error: 'Tower is still starting up. Try again shortly.' } }), { times: 1 });
    await stop.click();
    await confirm.click();
    await expect(delta.getByRole('alert')).toHaveText('Could not stop it: Tower is still starting up. Try again shortly.');
    await expect(stop).toBeEnabled();
    // Tower says it stopped, but the next read shows it running: the page reports no stop it has not seen.
    await page.route('**/api/stop', (route) => route.fulfill({ json: { success: true, stopped: [] } }), { times: 1 });
    await stop.click();
    await confirm.click();
    await expect(delta.getByRole('alert')).toHaveText('Tower answered the stop, but the next read still shows it running.', { timeout: 15_000 });
    await expectRunning(page, DELTA, true);

    // Confirmed by keyboard: the row says Stopping… with its Stop disabled until Tower answers, then
    // the workspace is in the stopped group, with Start, focused.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/stop', async (route) => { await held; await route.continue(); }, { times: 1 });
    await stop.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(stop).toHaveText('Stopping…');
    await expect(stop).toBeDisabled();
    await expect(delta).toBeFocused();
    release();
    const stopped = stoppedWorkspaceRow(page, 'view-delta');
    await expect(stopped).toBeFocused({ timeout: 30_000 });
    await expect(stopped).toBeInViewport();
    await expect(stopped.getByRole('button', { name: 'Start view-delta' })).toBeVisible();
    await expect(delta).toHaveCount(0);
    await expectRunning(page, DELTA, false);
  });

  test("Stop is only on running workspaces' rows and acts only after its confirmation; nothing offers Restart; the Machine Manager pane offers Start only while the Machine Manager is not running (R15, R16, #2061)", async ({ page }) => {
    // The two panes (Issue #2376): the Machine Manager's pane beside the tree.
    await openTower(page, '/?pane=both');
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(paneControls(page)).toHaveCount(0);
    // Every row open, so every control the tree has is on the page.
    await showMachineViewTab(page, 'Workspaces');
    for (const name of ['view-alpha', 'view-beta']) await expandRow(workspaceRow(page, name));
    await expandRow(realStoppedGroup(page));
    await expect(page.getByRole('button', { name: /^Restart\b/ })).toHaveCount(0);
    const stops = page.getByRole('button', { name: /^Stop\b/ });
    const running = machineTree(page).locator('.codev-machine-row--workspace');
    expect(await stops.count()).toBe(await running.count());
    for (const button of await stops.all()) {
      expect(await button.evaluate((el) => el.closest('[data-row-key]')?.classList.contains('codev-machine-row--workspace'))).toBe(true);
    }
    // Asking does nothing: no stop is posted until it is confirmed.
    const posted: string[] = [];
    page.on('request', (request) => { if (request.url().endsWith('/api/stop')) posted.push(request.url()); });
    const alpha = workspaceRow(page, 'view-alpha');
    await alpha.getByRole('button', { name: 'Stop view-alpha' }).click();
    await expect(stopQuestion(alpha, 'view-alpha')).toBeVisible();
    await page.waitForTimeout(500);
    expect(posted).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(stopQuestion(alpha, 'view-alpha')).toHaveCount(0);
    await expectRunning(page, ALPHA, true);

    expect(await machineManagerAction(page, 'stop')).toBe(200);
    await expect(paneStatus(page)).toHaveText(/^Stopped/, { timeout: 15_000 });
    await expect(paneControls(page)).toHaveText(['Start']);
    await expect(page.getByRole('button', { name: /^Restart\b/ })).toHaveCount(0);
    await paneControls(page).click();
    await expect(paneStatus(page)).toHaveText(LIVE, { timeout: 30_000 });
    await expect(paneControls(page)).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// Tree states, from fixed reports
// ---------------------------------------------------------------------------

test.describe('Spec 2045 — the tree, from fixed reports', () => {
  test('the rows, their states and their order, with the default expansion', async ({ page, context }) => {
    const fixture = { agents: agentsFixture(), decisions: decisionsFixture() };
    await serveFixture(page, context, fixture);
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });

    // Workspaces: by name (Issue #2138), so shop-api's open decision and docs-site's asking architect
    // do not move them ahead; open where something needs or does work. Architects: main, then by name
    // (`ide`, not running, included). Builders: asking, gate, working, idle, exited.
    // The Machine Manager first (Issue #2376), then the workspaces.
    expect(await rowNames(page)).toEqual([
      'Machine Manager',
      'codev', 'main', 'aspir-2045', 'air-2044', 'bugfix-2039', '2 finished builders',
      'ide', 'pir-1980', 'review', 'aspir-1990', 'aspir-2033',
      'docs-site', 'main',
      'mobile-app',
      'shop-api', 'no architect', 'bugfix-321',
      'Stopped workspaces · 3',
    ]);
    await expect(treeRow(page, 'codev')).toContainText('2 architects · 8 builders');
    await expect(treeRow(page, 'codev')).toContainText('2 waiting on you');
    // Its architect's row says what it asks; the workspace's carries no "1 asking" (Spec 2294).
    await expect(treeRow(page, 'docs-site')).not.toContainText(/\d asking/);
    await expect(treeRow(page, 'mobile-app')).toHaveAttribute('aria-expanded', 'false');
    await expect(treeRow(page, 'mobile-app')).toContainText('idle 2 d');
    await expect(treeRow(page, 'main')).toContainText('Working · 2 min');
    await expect(treeRow(page, 'ide')).toContainText('Stopped');
    await expect(machineTree(page).getByRole('row', { name: 'main', exact: true }).nth(1)).toContainText('Asking · at a permission prompt: Bash npm run deploy:preview · 4 min');
    const gated = treeRow(page, 'aspir-2045');
    await expect(gated).toContainText('at pr gate · 12 min');
    await expect(gated).toContainText('PR #2051');
    await expect(gated.getByRole('img')).toHaveAttribute('aria-label', /^Idle/);
    await expect(treeRow(page, 'air-2044')).toContainText('implement 2 of 3');
    await expect(treeRow(page, 'aspir-1990')).toContainText('PR #1998 · draft');
    await expect(treeRow(page, 'aspir-2033').getByRole('img')).toHaveAttribute('aria-label', /^Exited/);

    // The fold opens in place to the finished builders.
    await expandRow(treeRow(page, '2 finished builders'));
    await expect(treeRow(page, 'spir-2010')).toBeVisible();
    await expect(treeRow(page, 'bugfix-2001')).toContainText('PR #2002 · merged');

    // The footer: the legend, and where workspace actions are asked for.
    await expect(page.getByRole('list', { name: 'States' })).toHaveText(/Working.*Asking.*Idle.*Stopped/);
    await expect(page.getByText('To restart or remove a workspace, ask the Machine Manager.')).toBeVisible();
    await expect(page.getByRole('searchbox')).toHaveAttribute('placeholder', 'workspace, agent or issue');

    // The Decisions list: oldest first, credited recommendations.
    await showMachineViewTab(page, 'Attention');
    await expect.poll(() => decisionRefs(page)).toEqual(['codev › review-7', 'shop-api › main-14', 'codev › main-96']);
    await expect(decisionRow(page, 'codev › review-7')).toContainText('review recommends approve');
  });

  test('keyboard: arrows move between rows, Right and Left open and close, Home and End, and Tab enters a row', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });

    // From the filter, Tab enters the tree at its first row, the Machine Manager's (Issue #2376).
    await page.getByRole('searchbox').focus();
    await page.keyboard.press('Tab');
    expect(await focusedRow(page)).toBe('Machine Manager');
    await page.keyboard.press('ArrowDown');
    expect(await focusedRow(page)).toBe('codev');
    await page.keyboard.press('ArrowDown');
    expect(await focusedRow(page)).toBe('main');
    await page.keyboard.press('ArrowDown');
    expect(await focusedRow(page)).toBe('aspir-2045');
    await page.keyboard.press('ArrowUp');
    expect(await focusedRow(page)).toBe('main');

    // Left closes an open row; Right opens it again.
    await page.keyboard.press('ArrowLeft');
    await expect(treeRow(page, 'main')).toHaveAttribute('aria-expanded', 'false');
    await expect(treeRow(page, 'aspir-2045')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(treeRow(page, 'main')).toHaveAttribute('aria-expanded', 'true');
    // Left on a leaf moves to its parent.
    await page.keyboard.press('ArrowDown');
    expect(await focusedRow(page)).toBe('aspir-2045');
    await page.keyboard.press('ArrowLeft');
    expect(await focusedRow(page)).toBe('main');

    // End and Home: the last row (the stopped group) and the first.
    await page.keyboard.press('End');
    expect(await focusedRow(page)).toBe('Stopped workspaces · 3');
    await page.keyboard.press('ArrowRight');
    await expect(treeRow(page, 'Stopped workspaces · 3')).toHaveAttribute('aria-expanded', 'true');
    // Stopped workspaces by name too, not by when each was last used (Issue #2138).
    await page.keyboard.press('ArrowDown');
    expect(await focusedRow(page)).toBe('blog');
    await page.keyboard.press('Home');
    expect(await focusedRow(page)).toBe('Machine Manager');
    await page.keyboard.press('ArrowDown');
    expect(await focusedRow(page)).toBe('codev');

    // Tab enters the row's own links and buttons; focus is visible there.
    await page.keyboard.press('Tab');
    const inRow = await page.evaluate(() => {
      const active = document.activeElement;
      const row = active?.closest('[role="row"]');
      return { row: row?.getAttribute('aria-label') ?? null, isRow: active?.getAttribute('role') === 'row', tag: active?.tagName ?? null };
    });
    expect(inRow.row).toBe('codev');
    expect(inRow.isRow).toBe(false);
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
    expect(outline).not.toBe('none');
  });

  test('a live update (working → asking → working) changes the row in place, keeping expansion, scroll and the focused row', async ({ page, context }) => {
    const fixture = { agents: agentsFixture(), decisions: decisionsFixture() };
    await serveFixture(page, context, fixture);
    await page.setViewportSize({ width: 1280, height: 520 });
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });

    // What the person opened and closed, focus on a row, and a scroll position.
    await expandRow(treeRow(page, '2 finished builders'));
    await treeRow(page, 'docs-site').locator('.codev-machine-chevron').click();
    await expect(treeRow(page, 'docs-site')).toHaveAttribute('aria-expanded', 'false');
    await treeRow(page, 'review').focus();
    // Scrolled within the tree's header, so no row above the view's top edge changes: a row that
    // grows or moves above it would be held still by the browser's scroll anchoring, which moves
    // scrollTop to keep the person's place (on Workspaces the tree starts at the top of its panel;
    // before #2060 the machine line and the Decisions list above it held the anchor).
    const workspaces = panel(page, 'workspaces');
    const scrollTop = await workspaces.evaluate((el) => {
      const first = el.querySelector('[role="row"]')!;
      el.scrollTop = Math.floor((first.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop) / 2);
      return el.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(10);
    const rowsBefore = await rowNames(page);

    for (const [air, glyph] of [['asking', /^Asking/], ['working', /^Working/]] as const) {
      fixture.agents = agentsFixture(air);
      await nudge(page);
      await expect(treeRow(page, 'air-2044').getByRole('img')).toHaveAttribute('aria-label', glyph, { timeout: 10_000 });
      if (air === 'asking') {
        await expect(treeRow(page, 'air-2044')).toContainText('at a permission prompt: Bash npm test');
        // An asking builder sorts first under its architect.
        expect((await rowNames(page)).slice(3, 5)).toEqual(['air-2044', 'aspir-2045']);
      }
      expect(await focusedRow(page)).toBe('review');
      expect(await workspaces.evaluate((el) => el.scrollTop)).toBe(scrollTop);
      await expect(treeRow(page, '2 finished builders')).toHaveAttribute('aria-expanded', 'true');
      await expect(treeRow(page, 'docs-site')).toHaveAttribute('aria-expanded', 'false');
    }
    expect(await rowNames(page)).toEqual(rowsBefore);
  });

  test('the filter narrows the tree, opening the ancestors of a match; clearing it restores what was open', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
    await openTower(page);
    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });
    // Closed by the person, so remembered closed.
    await treeRow(page, 'codev').locator('.codev-machine-chevron').click();
    await expect(treeRow(page, 'codev')).toHaveAttribute('aria-expanded', 'false');

    const filter = page.getByRole('searchbox');
    await filter.fill('2044');
    await expect.poll(() => rowNames(page)).toEqual(['codev', 'main', 'air-2044']);
    await expect(treeRow(page, 'codev')).toHaveAttribute('aria-expanded', 'true');
    // By issue title, case-insensitive; a finished builder that matches is shown unfolded.
    await filter.fill('ISSUE 2010');
    await expect.poll(() => rowNames(page)).toEqual(['codev', 'main', '2 finished builders', 'spir-2010']);
    // By architect name: the architect and its workspace.
    await filter.fill('review');
    await expect.poll(() => rowNames(page)).toContain('review');
    await filter.fill('no-such-thing');
    await expect(page.getByText('Nothing matches “no-such-thing”.')).toBeVisible();

    await filter.fill('');
    await expect(treeRow(page, 'codev')).toHaveAttribute('aria-expanded', 'false');
    await expect(treeRow(page, 'docs-site')).toHaveAttribute('aria-expanded', 'true');
  });

  for (const where of ['locally', 'under the prefix stand-in'] as const) {
    test(`each icon opens its target in another tab, ${where}; a builder's IDE icon opens its worktree`, async ({ page, context }) => {
      await recordViolations(page);
      await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
      const root = where === 'locally' ? `http://localhost:${process.env.TOWER_TEST_PORT}/` : STAND_IN.base;
      await openTower(page, root);
      await showMachineViewTab(page, 'Workspaces');
      await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });
      const home = page.url();
      const dashboard = (name: string) => `${new URL(root).pathname}workspace/${b64url(fixturePath(name))}/`;
      const expectTarget = async (target: Locator, pathname: string, params: Record<string, string>) => {
        const url = await openedUrl(context, target);
        expect(url.origin).toBe(new URL(root).origin);
        expect(url.pathname).toBe(pathname);
        expect(Object.fromEntries(url.searchParams)).toEqual(params);
      };
      const icon = (row: Locator, name: string) => row.getByRole('link', { name, exact: true }).or(row.getByRole('button', { name, exact: true }));

      // Workspace row: its dashboard, and the workspace in the IDE.
      await expectTarget(icon(treeRow(page, 'codev'), "Open codev's dashboard"), dashboard('codev'), {});
      await expectTarget(icon(treeRow(page, 'codev'), 'Open codev in the Codev IDE'), `${new URL(root).pathname}ide/`, { folder: fixturePath('codev') });
      // Its name is a link with the same target.
      await expectTarget(treeRow(page, 'codev').getByRole('link', { name: 'codev', exact: true }), dashboard('codev'), {});
      // Architect rows: their terminals; a second architect's tab carries its name.
      await expectTarget(icon(treeRow(page, 'main'), "Open main's terminal in the dashboard"), dashboard('codev'), { tab: 'architect' });
      await expectTarget(icon(treeRow(page, 'review'), "Open review's terminal in the dashboard"), dashboard('codev'), { tab: 'architect:review' });
      await expectTarget(icon(treeRow(page, 'review'), 'Open codev in the Codev IDE'), `${new URL(root).pathname}ide/`, { folder: fixturePath('codev') });
      // An architect that is not running and the "no architect" row: the workspace's dashboard, named so.
      await expectTarget(icon(treeRow(page, 'ide'), "Open codev's dashboard"), dashboard('codev'), {});
      await expectTarget(icon(treeRow(page, 'no architect'), "Open shop-api's dashboard"), dashboard('shop-api'), {});
      // Builder rows: the builder's terminal, and its worktree in the IDE.
      await expectTarget(icon(treeRow(page, 'air-2044'), "Open air-2044's terminal in the dashboard"), dashboard('codev'), { tab: 'builder-air-2044' });
      await expectTarget(
        icon(treeRow(page, 'air-2044'), "Open air-2044's worktree in the Codev IDE"),
        `${new URL(root).pathname}ide/`,
        { folder: `${fixturePath('codev')}/.builders/air-2044` },
      );
      // An exited builder has no terminal: its workspace's dashboard; its worktree still opens.
      await expectTarget(icon(treeRow(page, 'aspir-2033'), "Open codev's dashboard"), dashboard('codev'), {});
      await expectTarget(
        icon(treeRow(page, 'aspir-2033'), "Open aspir-2033's worktree in the Codev IDE"),
        `${new URL(root).pathname}ide/`,
        { folder: `${fixturePath('codev')}/.builders/aspir-2033` },
      );
      // A Decisions row: the Decisions tab at its item, and its workspace in the IDE.
      await showMachineViewTab(page, 'Attention');
      const decision = decisionRow(page, 'shop-api › main-14');
      await expectTarget(icon(decision, "Open main-14 in shop-api's Attention tab"), dashboard('shop-api'), { tab: 'decisions', item: 'main-14' });
      await expectTarget(decision.getByRole('link', { name: 'shop-api › main-14', exact: true }), dashboard('shop-api'), { tab: 'decisions', item: 'main-14' });
      await expectTarget(icon(decision, 'Open shop-api in the Codev IDE'), `${new URL(root).pathname}ide/`, { folder: fixturePath('shop-api') });

      // Nothing replaced the page.
      expect(page.url()).toBe(home);
      await expect(page.locator('iframe')).toHaveCount(0);
      if (where !== 'locally') {
        expect(STAND_IN.refused).toEqual([]);
        expect(await violations(page)).toEqual([]);
      }
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    });
  }

  test('with no IDE server the IDE icon is disabled with the reason, keeping the row its shape; a refused Start says why', async ({ page, context }) => {
    const reason = 'The Codev IDE server is not running.';
    await serveFixture(page, context, { agents: agentsFixture('working', { available: false, reason }), decisions: decisionsFixture() });
    await openTower(page);
    for (const [tab, row, label] of [
      ['Attention', () => decisionRow(page, 'codev › main-96'), 'Open codev in the Codev IDE'],
      ['Workspaces', () => treeRow(page, 'codev'), 'Open codev in the Codev IDE'],
      ['Workspaces', () => treeRow(page, 'air-2044'), "Open air-2044's worktree in the Codev IDE"],
    ] as const) {
      await showMachineViewTab(page, tab);
      const ide = row().getByRole('button', { name: `${label} (not available: ${reason})`, exact: true });
      await expect(ide).toBeVisible({ timeout: 15_000 });
      await expect(ide).toBeDisabled();
      await expect(row().locator('.codev-machine-icon-tip').nth(1)).toHaveAttribute('title', `Not available: ${reason}`);
      await expect(row().getByRole('link', { name: /dashboard|Attention tab/ })).toBeEnabled();
    }

    // A stopped workspace that is not there: Start asks Tower, and says beside the button why it could not.
    await expandRow(treeRow(page, 'Stopped workspaces · 3'));
    const oldApi = stoppedWorkspaceRow(page, 'old-api');
    await oldApi.getByRole('button', { name: 'Start old-api' }).click();
    await expect(oldApi.getByRole('alert')).toContainText('Could not start it:');
  });

  test('Tower tabs are touch-sized and do not overflow at 360 or 390 px', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
      await serveFixture(page, context, { agents: agentsFixture('asking'), decisions: withStuck(decisionsFixture()) });
      await openTower(page);
      await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 3 1 stuck', { timeout: 15_000 });
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      const tabs = page.locator('#machine-tabs');
      await expect(tabs.getByRole('tab')).toHaveCount(4);
      for (const width of [390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        const rowTops = new Set<number>();
        for (const tab of await tabs.getByRole('tab').all()) {
          const box = (await tab.boundingBox())!;
          rowTops.add(box.y);
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        expect(rowTops.size).toBe(1);
        expect(await tabs.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await context.close();
    }
  });

  test('at 360 px nothing scrolls sideways on any tab, the four tabs fit, and every row keeps its icons on its right', async ({ page, context }) => {
    const fixture = { agents: agentsFixture('asking'), decisions: withStuck(decisionsFixture()) };
    await serveFixture(page, context, fixture);
    await page.setViewportSize({ width: 360, height: 800 });
    await openTower(page);
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 3 1 stuck', { timeout: 15_000 });
    await expect(machineViewTab(page, 'Workspaces')).toHaveText('Workspaces');
    const overflow = (tab: string) => page.evaluate((tab) => {
      const panel = document.getElementById(`machine-tab-panel-${tab}`)!;
      const tabs = document.getElementById('machine-tabs')!;
      const doc = document.scrollingElement!;
      return { doc: doc.scrollWidth - doc.clientWidth, panel: panel.scrollWidth - panel.clientWidth, tabs: tabs.scrollWidth - tabs.clientWidth };
    }, tab);
    // Every tab of the strip within the page's width, and on one line (architect, Spec 2209): with the
    // number and what is stuck showing, Machine does not drop to a second line of its own.
    const tabBoxes = await page.locator('#machine-tabs [role="tab"]').evaluateAll((tabs) => tabs.map((t) => {
      const box = t.getBoundingClientRect();
      return { right: box.right, top: box.top, width: box.width };
    }));
    for (const box of tabBoxes) expect(box.right).toBeLessThanOrEqual(360);
    expect(new Set(tabBoxes.map((box) => box.top)).size, JSON.stringify(tabBoxes)).toBe(1);
    await expect(overviewBlock(page, 'Attention')).toContainText('docs-site › main');
    expect(await overflow('overview')).toEqual({ doc: 0, panel: 0, tabs: 0 });
    await showMachineViewTab(page, 'Machine');
    await expect(panel(page, 'machine').getByRole('heading', { name: 'Load and memory' })).toBeVisible({ timeout: 15_000 });
    expect(await overflow('machine')).toEqual({ doc: 0, panel: 0, tabs: 0 });

    await showMachineViewTab(page, 'Attention');
    await decisionRow(page, 'codev › main-96').getByRole('button', { name: 'Show codev › main-96' }).click();
    await expect(card(decisionRow(page, 'codev › main-96'), 'Merge PR #2051, the Machine view for the Tower page?')).toBeVisible();
    expect(await overflow('decisions')).toEqual({ doc: 0, panel: 0, tabs: 0 });
    const decisionIcons = await rowIcons(page);

    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });
    await expandRow(treeRow(page, '2 finished builders'));
    expect(await overflow('workspaces')).toEqual({ doc: 0, panel: 0, tabs: 0 });
    const rows = [...decisionIcons, ...await rowIcons(page)];
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) {
      expect(row.right, `${row.row}: icons at the right edge`).toBeGreaterThan(row.rowRight - 12);
      expect(row.right, `${row.row}: icons inside the row`).toBeLessThanOrEqual(row.rowRight + 0.5);
      expect(row.left, `${row.row}: icons on the right`).toBeGreaterThan(360 / 2);
      expect(row.top, `${row.row}: icons within the row`).toBeGreaterThanOrEqual(row.rowTop - 0.5);
      expect(row.bottom, `${row.row}: icons within the row`).toBeLessThanOrEqual(row.rowBottom + 0.5);
    }
    // Some rows wrap to a second line rather than widening the panel.
    const lineHeight = Math.min(...rows.map((row) => row.height));
    expect(rows.some((row) => row.height > lineHeight * 1.5)).toBe(true);
  });

  /** Each visible row with icons: where the row and its icons sit. */
  async function rowIcons(page: Page) {
    return page.locator('.codev-machine-row:has(.codev-machine-icons):visible, .codev-machine-decision__row:visible').evaluateAll((elements) => elements.map((row) => {
      const box = row.getBoundingClientRect();
      const icons = row.querySelector('.codev-machine-icons')!.getBoundingClientRect();
      return { row: row.textContent?.slice(0, 40), rowRight: box.right, rowTop: box.top, rowBottom: box.bottom, height: box.height, left: icons.left, right: icons.right, top: icons.top, bottom: icons.bottom };
    }));
  }

  test('screenshots of the four tabs at 1440, 1024, 700 and 360 px (only with CODEV_2045_SCREENSHOTS)', async ({ page, context }) => {
    const folder = process.env.CODEV_2045_SCREENSHOTS;
    test.skip(!folder, 'Set CODEV_2045_SCREENSHOTS to a folder outside the repository to take them.');
    const out = path.resolve(folder!);
    if (!path.relative(REPO_ROOT, out).startsWith('..')) throw new Error(`Screenshots show this machine's paths; refusing a folder inside the repository: ${out}`);
    fs.mkdirSync(out, { recursive: true });

    // A builder working (air-2044) and an architect asking (docs-site's main); the asking builder is
    // its own shot below.
    const fixture = { agents: agentsFixture(), decisions: decisionsFixture() };
    await serveFixture(page, context, fixture);
    const shoot = async (tab: 'overview' | 'decisions' | 'workspaces' | 'machine', name: string) => {
      // Opening rows at the bottom scrolls the panel: show it from its top.
      await panel(page, tab).evaluate((el) => { el.scrollTop = 0; });
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(out, name) });
    };
    for (const [width, height] of [[1440, 1400], [1024, 1500], [700, 1800], [360, 2400]] as const) {
      await page.setViewportSize({ width, height });
      await openTower(page);
      // The page remembers the tab last shown (Machine, from the width before).
      await showMachineViewTab(page, 'Overview');
      await expect(overviewBlock(page, 'Attention')).toHaveAccessibleName('Attention · 3 waiting', { timeout: 15_000 });
      await expect(overviewBlock(page, 'Workspaces')).toContainText('codev');
      await expect(overviewBlock(page, 'Machine')).toContainText('Machine details', { timeout: 15_000 });
      await shoot('overview', `overview-${width}.png`);
      await showMachineViewTab(page, 'Attention');
      await decisionRow(page, 'codev › main-96').getByRole('button', { name: 'Show codev › main-96' }).click();
      await shoot('decisions', `decisions-${width}.png`);
      await showMachineViewTab(page, 'Workspaces');
      await expandRow(treeRow(page, '2 finished builders'));
      await expandRow(treeRow(page, 'Stopped workspaces · 3'));
      await shoot('workspaces', `workspaces-${width}.png`);
      await showMachineViewTab(page, 'Machine');
      await expect(panel(page, 'machine').getByRole('heading', { name: 'Load and memory' })).toBeVisible({ timeout: 15_000 });
      await shoot('machine', `machine-${width}.png`);
    }
    // The filter matching a workspace by its own name (it has no ancestors to open), and a builder.
    await page.setViewportSize({ width: 1440, height: 900 });
    await showMachineViewTab(page, 'Workspaces');
    for (const query of ['mobile', '2044']) {
      await page.getByRole('searchbox').fill(query);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(out, `workspaces-1440-filter-${query}.png`) });
    }
    // The builder asking, at a width where its prompt wraps.
    await page.getByRole('searchbox').fill('');
    await page.setViewportSize({ width: 700, height: 1400 });
    fixture.agents = agentsFixture('asking');
    await nudge(page);
    await expect(treeRow(page, 'air-2044').getByRole('img')).toHaveAttribute('aria-label', /^Asking/, { timeout: 10_000 });
    await shoot('workspaces', 'workspaces-700-asking-builder.png');
  });
});

test.describe('Issue #2061 — screenshots of Add and Stop, from fixed reports', () => {
  test('the open Add form and a row asking to stop, at 1440 and 360 px (only with CODEV_2045_SCREENSHOTS)', async ({ page, context }) => {
    const folder = process.env.CODEV_2045_SCREENSHOTS;
    test.skip(!folder, 'Set CODEV_2045_SCREENSHOTS to a folder outside the repository to take them.');
    const out = path.resolve(folder!);
    if (!path.relative(REPO_ROOT, out).startsWith('..')) throw new Error(`Screenshots show this machine's paths; refusing a folder inside the repository: ${out}`);
    fs.mkdirSync(out, { recursive: true });
    // Fixed reports: nothing here reaches a real workspace, and the stop is asked, never confirmed.
    await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
    for (const [width, height] of [[1440, 900], [360, 1200]] as const) {
      await page.setViewportSize({ width, height });
      await openTower(page);
      await showMachineViewTab(page, 'Workspaces');
      await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });
      await addButton(page).click();
      await addField(page).fill('~/Development/new-project');
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(out, `workspaces-${width}-add-form.png`) });
      await page.keyboard.press('Escape');
      const codev = treeRow(page, 'codev');
      await codev.getByRole('button', { name: 'Stop codev' }).click();
      await expect(stopQuestion(codev, 'codev')).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(out, `workspaces-${width}-stop-question.png`) });
      await page.keyboard.press('Escape');
    }
  });
});

// ---------------------------------------------------------------------------
// The Overview (Issue #2060), from fixed reports
// ---------------------------------------------------------------------------

/** The fixture's decisions with five more in shop-api: eight open, so the Overview says "and 3 more". */
function manyDecisionsFixture(): MachineDecisionsReport {
  const report = decisionsFixture();
  const shop = report.workspaces.find((ws) => ws.name === 'shop-api')!;
  shop.open!.items.push(...[3, 4, 5, 6, 7].map((n) => item(`main-${n}`, n * DAY, `Older question ${n}?`, `- **Problem:** older ${n}.`)));
  return report;
}

/** Whether keyboard focus is in the Decisions row `ref` (on its chevron, where a landing puts it). */
async function focusInDecision(page: Page, ref: string): Promise<boolean> {
  return page.evaluate((ref) => {
    const row = document.activeElement?.closest('li.codev-machine-decision');
    return row?.querySelector('.codev-machine-chevron')?.getAttribute('aria-label')?.replace(/^(Show|Hide) /, '') === ref;
  }, ref);
}

test.describe('Issue #2060 — the Overview, from fixed reports', () => {
  test('four blocks from the same reads as the tabs, in the owner\'s order; each heading, and Machine details, switches to its tab', async ({ page, context }) => {
    await serveFixture(page, context, {
      agents: agentsFixture(),
      decisions: decisionsFixture(),
      minutes: { codev: 108, 'shop-api': 36 },
      tokens: { codev: 18_400_000, 'shop-api': 4_100_000, 'docs-site': 920_000 },
    });
    await openTower(page);
    await expect(machineViewTab(page, 'Overview')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#machine-tabs [role="tab"]')).toHaveText(['Overview', 'Attention 3', 'Workspaces', 'Machine'], { timeout: 15_000 });
    // Spec 2093 R0: Machine, then Decisions, then Harnesses, then Workspaces.
    await expect(panel(page, 'overview').getByRole('region')).toHaveText([/^Machine/, /^Attention · 3 waiting/, /^Harnesses/, /^Workspaces · 4 running/]);

    const decisions = overviewBlock(page, 'Attention');
    await expect(decisions).toHaveAccessibleName('Attention · 3 waiting');
    await expect(decisions.getByRole('listitem')).toHaveCount(3);
    await expect(decisions.locator('.codev-machine-overview__ref')).toHaveText(['codev › review-7', 'shop-api › main-14', 'codev › main-96']);
    await expect(overviewLine(decisions, 'codev › review-7')).toContainText('Which of two caching designs for the overview read?');
    await expect(overviewLine(decisions, 'codev › review-7')).toContainText('1 d');

    const workspaces = overviewBlock(page, 'Workspaces');
    // Spec 2093 R3: the running count only; three are stopped, and the block never says so.
    await expect(workspaces).toHaveAccessibleName('Workspaces · 4 running');
    await expect(workspaces).not.toContainText(/stopped|old-api|blog|infra/i);
    // Who asks is not listed here (Spec 2294): what is stuck is in the Attention block.
    await expect(workspaces.getByRole('listitem')).toHaveCount(0);
    await expect(workspaces).not.toContainText(/asking/i);
    const table = workspaceTable(workspaces);
    await expect(table.getByRole('columnheader')).toHaveText(['Workspace', 'Agents', 'Tokens · 24 h', 'Your time']);
    await expect(table.locator('tbody tr')).toHaveText([
      // main and review; aspir-2045, air-2044, bugfix-2039, aspir-1990 and pir-1980 (under the
      // architect that is not running); main and air-2044 working. The finished spir-2010 and
      // bugfix-2001, and the exited aspir-2033, are left out.
      /^codev.*2 waiting on you.*2 architects · 5 builders · 2 working18\.4M1 h 48 min$/,
      /^docs-site.*1 architect920K0 min$/,
      /^mobile-app.*1 architect00 min$/,
      /^shop-api.*1 waiting on you.*1 builder4\.1M36 min$/,
    ], { timeout: 15_000 });
    await expect(table.locator('tfoot tr')).toHaveText(/^All23\.4M2 h 24 min$/);
    await expect(workspaces.locator('.codev-machine-overview__table-note')).toHaveText(
      /^Tokens from Claude and Codex session records, as of .+\. Gemini keeps no session records Codev can read\. Your time is an estimate, in 6-minute blocks/,
    );
    await expect(overviewBlock(page, 'Machine')).toContainText('Machine details', { timeout: 15_000 });
    // Nothing of the Decisions card, the tree or the footer is on the Overview.
    await expect(panel(page, 'overview').getByRole('treegrid')).toHaveCount(0);
    await expect(panel(page, 'overview').getByRole('article')).toHaveCount(0);
    // Every heading and row is an ordinary link to one of the page's tabs, and nothing else is a
    // control: no Dashboard or IDE link, no button.
    await expect(panel(page, 'overview').getByRole('button')).toHaveCount(0);
    const hrefs = await panel(page, 'overview').getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    // The Harnesses heading (Spec 2093) leads to Machine; its rows are not links.
    expect(hrefs).toHaveLength(12);
    for (const href of hrefs) expect(href).toMatch(/^#machine-tab-panel-(decisions|workspaces|machine)$/);

    for (const [heading, tab] of [['Attention', 'Attention'], ['Harnesses', 'Machine'], ['Workspaces', 'Workspaces'], ['Machine', 'Machine']] as const) {
      await showMachineViewTab(page, 'Overview');
      await overviewBlock(page, heading).getByRole('heading').getByRole('link').click();
      await expect(machineViewTab(page, tab)).toHaveAttribute('aria-selected', 'true');
    }
    await showMachineViewTab(page, 'Overview');
    await overviewBlock(page, 'Machine').getByRole('link', { name: 'Machine details' }).click();
    await expect(machineViewTab(page, 'Machine')).toHaveAttribute('aria-selected', 'true');
    // Following one switches tabs in place: the page's address is unchanged.
    expect(new URL(page.url()).hash).toBe('');
  });

  test('a decision line lands on the Attention tab with the item open and in view; "and N more" opens the tab', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: manyDecisionsFixture() });
    await page.setViewportSize({ width: 1280, height: 600 });
    await openTower(page);
    const decisions = overviewBlock(page, 'Attention');
    await expect(decisions).toHaveAccessibleName('Attention · 8 waiting', { timeout: 15_000 });
    await expect(decisions.locator('.codev-machine-overview__ref')).toHaveText([
      'shop-api › main-7', 'shop-api › main-6', 'shop-api › main-5', 'shop-api › main-4', 'shop-api › main-3',
    ]);
    await expect(overviewLine(decisions, 'and 3 more')).toBeVisible();

    // The fifth: far enough down the list that landing on it scrolls.
    await overviewLine(decisions, 'shop-api › main-3').click();
    await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
    const row = decisionRow(page, 'shop-api › main-3');
    await expect(card(row, 'Older question 3?')).toBeVisible();
    await expect(row).toBeInViewport();
    expect(await focusInDecision(page, 'shop-api › main-3')).toBe(true);
    // Only that item was opened.
    await expect(decisionsSection(page).getByRole('article')).toHaveCount(1);

    await showMachineViewTab(page, 'Overview');
    await overviewLine(decisions, 'and 3 more').click();
    await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
  });

  test('a stuck terminal\'s line comes first, and by keyboard lands on the Attention tab at its card, in view and focused (Spec 2294)', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: withStuck(decisionsFixture()) });
    await page.setViewportSize({ width: 1280, height: 520 });
    await openTower(page);
    const attention = overviewBlock(page, 'Attention');
    await expect(attention).toHaveAccessibleName('Attention · 3 waiting · 1 stuck', { timeout: 15_000 });
    await expect(attention.locator('.codev-machine-overview__ref')).toHaveText(['docs-site › main', 'codev › review-7', 'shop-api › main-14', 'codev › main-96']);
    const line = overviewLine(attention, 'docs-site › main');
    await expect(line).toContainText('It asks permission: Bash npm run deploy:preview.');
    await expect(line).toContainText(/Stuck.*4 min/);
    await attention.getByRole('heading').getByRole('link').focus();
    await page.keyboard.press('Tab');
    await expect(line).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(machineViewTab(page, 'Attention')).toHaveAttribute('aria-selected', 'true');
    const stuck = decisionsSection(page).getByRole('article', { name: 'docs-site › main' });
    await expect(stuck).toBeFocused();
    await expect(stuck).toBeInViewport();
    await expect(stuck).toContainText('Read the prompt in its terminal and answer it there.');
  });

  test('a workspace\'s table row, by keyboard, opens a workspace the person closed for the visit only: the remembered expansion is kept', async ({ page, context }) => {
    const fixture = { agents: agentsFixture('asking'), decisions: decisionsFixture() };
    await serveFixture(page, context, fixture);
    await page.setViewportSize({ width: 1280, height: 520 });
    await openTower(page);
    // The person closes codev on the Workspaces tab: remembered closed.
    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toBeVisible({ timeout: 15_000 });
    await treeRow(page, 'codev').locator('.codev-machine-chevron').click();
    await expect(treeRow(page, 'codev')).toHaveAttribute('aria-expanded', 'false');

    // The Overview's rows are ordinary links in tab order: Tab from the block's heading reaches the first.
    await showMachineViewTab(page, 'Overview');
    const workspaces = overviewBlock(page, 'Workspaces');
    await expect(workspaceTable(workspaces).locator('tbody tr')).toHaveCount(4);
    await workspaces.getByRole('heading').getByRole('link').focus();
    await page.keyboard.press('Tab');
    await expect(workspaceLink(workspaces, 'codev')).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(machineViewTab(page, 'Workspaces')).toHaveAttribute('aria-selected', 'true');
    await expect(treeRow(page, 'codev')).toHaveAttribute('aria-expanded', 'true');
    await expect(treeRow(page, 'codev')).toBeInViewport();
    await expect.poll(() => focusedRow(page)).toBe('codev');

    // The visit ends with another tab: codev is as the person left it.
    await showMachineViewTab(page, 'Machine');
    await showMachineViewTab(page, 'Workspaces');
    await expect(treeRow(page, 'codev')).toHaveAttribute('aria-expanded', 'false');
  });

  test('a workspace\'s table row opens its workspace, in view and focused; a filter that hides it is cleared, one that shows it is kept', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
    await page.setViewportSize({ width: 1280, height: 520 });
    await openTower(page);
    const workspaces = overviewBlock(page, 'Workspaces');
    await expect(workspaceTable(workspaces).locator('tbody tr')).toHaveCount(4, { timeout: 15_000 });

    // mobile-app is closed by default (idle two days); its row opens it.
    await workspaceLink(workspaces, 'mobile-app').click();
    await expect(machineViewTab(page, 'Workspaces')).toHaveAttribute('aria-selected', 'true');
    await expect(treeRow(page, 'mobile-app')).toHaveAttribute('aria-expanded', 'true');
    await expect(treeRow(page, 'mobile-app')).toBeInViewport();
    await expect.poll(() => focusedRow(page)).toBe('mobile-app');

    // A filter that shows the target stays.
    const filter = page.getByRole('searchbox');
    await filter.fill('docs');
    // docs-site is open (its architect is asking).
    await expect.poll(() => rowNames(page)).toEqual(['docs-site', 'main']);
    await showMachineViewTab(page, 'Overview');
    await workspaceLink(workspaces, 'docs-site').click();
    await expect.poll(() => focusedRow(page)).toBe('docs-site');
    await expect(filter).toHaveValue('docs');

    // One that hides it is cleared.
    await filter.fill('2039');
    await expect.poll(() => rowNames(page)).toEqual(['codev', 'main', 'bugfix-2039']);
    await showMachineViewTab(page, 'Overview');
    await workspaceLink(workspaces, 'shop-api').click();
    await expect(filter).toHaveValue('');
    await expect.poll(() => focusedRow(page)).toBe('shop-api');
    await expect(treeRow(page, 'shop-api')).toBeInViewport();
  });

  test('the Attention label carries the open decisions and what is stuck, and drops each on a live update, on the other tabs too; no other label has a number (Spec 2294)', async ({ page, context }) => {
    const fixture = { agents: agentsFixture('asking'), decisions: decisionsFixture() };
    await serveFixture(page, context, fixture);
    await openTower(page);
    const labels = page.locator('#machine-tabs [role="tab"]');
    // Two agents ask: no label says so by itself.
    await expect(labels).toHaveText(['Overview', 'Attention 3', 'Workspaces', 'Machine'], { timeout: 15_000 });

    // The decisions read, every 2 s on the Overview.
    fixture.decisions = withStuck(decisionsFixture());
    await expect(labels).toHaveText(['Overview', 'Attention 3 1 stuck', 'Workspaces', 'Machine'], { timeout: 10_000 });

    // On another tab, where it is read every 5 s while something is stuck: cleared there, the number goes.
    await showMachineViewTab(page, 'Workspaces');
    fixture.decisions = decisionsFixture();
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 3', { timeout: 20_000 });

    // None open, no number.
    await showMachineViewTab(page, 'Overview');
    fixture.decisions = { ...decisionsFixture(), workspaces: decisionsFixture().workspaces.map((ws) => ({ ...ws, open: { ...ws.open!, items: [] } })) };
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention', { timeout: 10_000 });
    await expect(overviewBlock(page, 'Attention')).toHaveAccessibleName('Attention');
    await expect(overviewBlock(page, 'Attention')).toContainText('Nothing needs your attention.');
  });

  test('the decisions are read every 2 s while Overview or Attention is shown, and only every 15 s on Workspaces and Machine (R4, Spec 2294)', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
    const reads: number[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/api/machine/decisions')) reads.push(Date.now());
    });
    await openTower(page);
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 3', { timeout: 15_000 });

    const during = async (ms: number) => {
      const before = reads.length;
      await page.waitForTimeout(ms);
      return reads.length - before;
    };
    expect(await during(5_000), 'on Overview').toBeGreaterThanOrEqual(2);
    // The next read is 15 s after leaving: both tabs are looked at before it.
    for (const tab of ['Workspaces', 'Machine'] as const) {
      await showMachineViewTab(page, tab);
      // A read already under way may still land.
      await page.waitForTimeout(500);
      expect(await during(5_000), `on ${tab}`).toBe(0);
    }
    // Counted from one mark, not in windows: a read that lands between two looks is still counted.
    const mark = reads.length;
    await expect.poll(() => reads.length - mark, { message: 'on Machine, 15 s after leaving', timeout: 15_000 }).toBe(1);
    await showMachineViewTab(page, 'Attention');
    expect(await during(5_000), 'on Attention').toBeGreaterThanOrEqual(2);
  });

  test('#2250: on Workspaces and Machine, and after the phone\'s pane switch, the Attention label follows /api/machine\'s counts', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: decisionsFixture() });
    // The decisions read holds what it read on Overview (3); /api/machine, read on every tab, says what the file says now.
    let open: Record<string, number> = { codev: 2, 'shop-api': 1 };
    await page.route('**/api/machine', async (route) => {
      const response = await route.fetch();
      const machine = await response.json() as { workspaces: unknown[] };
      machine.workspaces = Object.entries(open).map(([name, openDecisions]) => ({
        path: fixturePath(name), name, running: true, agents: [], repository: null, repositoryReason: null,
        decisionsFile: true, openDecisions, decisionsReason: null,
      }));
      await route.fulfill({ response, json: machine });
    });
    // The two panes (Issue #2376): the phone's switch shows only with them.
    await openTower(page, '/?pane=both');
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 3', { timeout: 15_000 });

    await showMachineViewTab(page, 'Workspaces');
    // The decisions read, every 15 s here (Spec 2294), is on its way from now on: only /api/machine answers.
    await page.route('**/api/machine/decisions', () => new Promise<void>(() => {}));
    open = { codev: 4, 'shop-api': 1 };
    // The view's tabs share the page's 10 s read of /api/machine.
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 5', { timeout: 15_000 });
    await expect(treeRow(page, 'codev')).toContainText('4 waiting on you');

    open = { codev: 5, 'shop-api': 1 };
    await showMachineViewTab(page, 'Machine');
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 6', { timeout: 15_000 });

    // A phone: the tabs behind the pane switch while the file changes, then shown again on Workspaces.
    await showMachineViewTab(page, 'Workspaces');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#pane-switch-manager').click();
    open = { codev: 6, 'shop-api': 1 };
    await page.locator('#pane-switch-tabs').click();
    await expect(machineViewTab(page, 'Attention')).toHaveText('Attention 7', { timeout: 5_000 });
  });
});

// ---------------------------------------------------------------------------
// Under Codev Cloud's policy (the prefix stand-in)
// ---------------------------------------------------------------------------

/** Answer question `number` on item `id` of `workspace`, as its architect `main` does with `afx attention answer`. */
async function answerQuestion(page: Page, workspace: string, id: string, number: number, answer: string): Promise<void> {
  const res = await keyedJson<{ ok: boolean; message?: string }>(page, `./workspace/${b64url(workspace)}/api/decisions/answer`, { id, number, answer, from: 'main' });
  expect(res.json.ok, res.json.message).toBe(true);
}

test.describe('Spec 2209 — asking from the Tower page, on a real Tower', () => {
  for (const [where, id, viewport] of [['a phone', 'main-21', { width: 390, height: 844 }], ['a desktop', 'main-22', { width: 1440, height: 900 }]] as const) {
    test(`on ${where}: ask twice, see both answered out of order beside a half-typed ruling, and rule (S1, S3, S4)`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const file = decisionsFile([{ id, ago: HOUR, question: 'Keep the page when a session expires?' }, { id: `${id}0`, ago: 2 * HOUR, question: 'Another item?' }]);
      writeDecisions(ALPHA, file);
      writeDecisions(BETA, decisionsFile([]));
      await openTower(page);
      await showMachineViewTab(page, 'Attention');
      const ref = `view-alpha › ${id}`;
      const row = decisionRow(page, ref);
      await expect(row).toBeVisible({ timeout: 15_000 });
      await row.getByRole('button', { name: `Show ${ref}`, exact: true }).click();
      const itemCard = card(row, 'Keep the page when a session expires?');
      const draft = 'look at the drafts first.';
      // Issue #2439: the word chosen stays chosen while the one box's text goes as a question.
      await itemCard.getByRole('button', { name: /^check-first/ }).click();

      for (const question of ['Could it hide a sign-out?', 'What does it cost?']) {
        await comment(itemCard).fill(question);
        await askButton(itemCard).click();
        await expect(threadEntries(itemCard).filter({ hasText: question })).toBeVisible();
        await expect(comment(itemCard)).toHaveValue('');
      }
      await comment(itemCard).fill(draft);
      // Closed, the row says where the question stands.
      await row.getByRole('button', { name: `Hide ${ref}`, exact: true }).click();
      await expect(row).toContainText('asked, waiting for main');
      await answerQuestion(page, ALPHA, id, 2, 'Nothing.');
      await answerQuestion(page, ALPHA, id, 1, 'No: it asks **first**.');
      await expect(row.getByText('answered', { exact: true })).toBeVisible({ timeout: 10_000 });

      await row.getByRole('button', { name: `Show ${ref}`, exact: true }).click();
      await expect(threadEntries(itemCard)).toContainText(['Could it hide a sign-out?', 'No: it asks first.', 'What does it cost?', 'Nothing.']);
      expect(await panel(page, 'decisions').evaluate((el) => [document.scrollingElement!, el].some((e) => e.scrollWidth > e.clientWidth))).toBe(false);
      await expect(itemCard.getByRole('button', { name: /^check-first/ })).toHaveAttribute('aria-pressed', 'true');
      await expect(comment(itemCard)).toHaveValue(draft);
      expect(readDecisions(ALPHA)).toBe(file);
      await itemCard.getByRole('button', { name: /^Send “/ }).click();
      await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual([`view-alpha › ${id}0`]);
      expect(readDecisions(ALPHA)).toBe(withRuling(file, `### ${id} · `, `check-first\n\n${draft}\n`));
    });
  }
});

test.describe('Issue #2431 — the Machine list after a ruling, and its rows, on a real Tower', () => {
  const ITEMS = [
    { id: 'main-51', ago: 3 * HOUR, question: 'Merge the alpha retry fix?' },
    { id: 'main-52', ago: 2 * HOUR, question: 'Ship the alpha changelog?' },
  ];
  const doneLine = (page: Page) => decisionsSection(page).locator('p.codev-machine-decisions__done[role="status"]');
  const notSent = (row: Locator) => row.locator('.codev-machine-decision__unsent');

  test('from an open row, the recommended word pressed and one press send it: the row leaves, the done line says it, and the next row takes the focus', async ({ page }) => {
    const file = decisionsFile(ITEMS);
    writeDecisions(ALPHA, file);
    writeDecisions(BETA, decisionsFile([]));
    await openTower(page);
    await showMachineViewTab(page, 'Attention');
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-alpha › main-51', 'view-alpha › main-52']);
    await expect(doneLine(page)).toHaveText('');
    const row = decisionRow(page, 'view-alpha › main-51');
    await row.getByRole('button', { name: 'Show view-alpha › main-51', exact: true }).click();
    const itemCard = card(row, ITEMS[0]!.question);
    // Issue #2439: the page chooses no word; the owner presses it.
    await expect(itemCard.getByRole('button', { name: 'approve Recommended', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await itemCard.getByRole('button', { name: 'approve Recommended', exact: true }).click();
    await itemCard.getByRole('button', { name: 'Send “approve”', exact: true }).click();

    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-alpha › main-52']);
    await expect(doneLine(page)).toHaveText('Sent “approve”. 1 waits on you.');
    expect(readDecisions(ALPHA)).toBe(withRuling(file, '### main-51 · ', 'approve\n'));
    // The next row is closed, so its toggle takes the focus.
    await expect(decisionRow(page, 'view-alpha › main-52').getByRole('button', { name: 'Show view-alpha › main-52', exact: true })).toBeFocused();
  });

  test("Esc in an open row's card closes it, keeps the draft and puts the focus on its toggle; closed, it says Not sent, and an untouched card says nothing", async ({ page }) => {
    // Two items, so the rows start closed (a lone row starts open).
    const file = decisionsFile(ITEMS);
    writeDecisions(ALPHA, file);
    writeDecisions(BETA, decisionsFile([]));
    await openTower(page);
    await showMachineViewTab(page, 'Attention');
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-alpha › main-51', 'view-alpha › main-52']);
    const ref = 'view-alpha › main-52';
    const row = decisionRow(page, ref);
    const show = row.getByRole('button', { name: `Show ${ref}`, exact: true });
    const itemCard = card(row, ITEMS[1]!.question);

    // Untouched, the card holds no draft (Issue #2439: and no word chosen): the closed row says nothing.
    await show.click();
    await itemCard.getByRole('button', { name: 'approve Recommended', exact: true }).focus();
    await page.keyboard.press('Escape');
    await expect(itemCard).toHaveCount(0);
    await expect(show).toBeFocused();
    await expect(notSent(row)).toHaveCount(0);

    // A note typed: Esc closes the row and keeps it, and the closed row says it was not sent.
    await page.keyboard.press('Enter');
    const note = 'look at the changelog first.';
    await comment(itemCard).fill(note);
    await page.keyboard.press('Escape');
    await expect(itemCard).toHaveCount(0);
    await expect(show).toBeFocused();
    await expect(notSent(row)).toHaveText('Not sent');

    await show.click();
    await expect(comment(itemCard)).toHaveValue(note);
    await expect(itemCard.getByRole('button', { pressed: true })).toHaveCount(0);
    await expect(notSent(row)).toHaveCount(0);
    expect(readDecisions(ALPHA)).toBe(file);
  });
});

/**
 * Spec 2294: the stuck terminals as Tower judges them now, on the whole machine and in one workspace. This
 * suite's architects are stubs that never draw an input box, so a ruling's notice to one is held and, about
 * 15 s later, it is stuck by the rule: which of them is depends on what the tests before this one sent.
 */
async function towerStuck(page: Page): Promise<{ machine: number; in: (workspace: string) => number }> {
  const { json } = await keyedJson<MachineDecisionsReport>(page, './api/machine/decisions');
  const each = new Map(json.workspaces.map((ws) => [ws.path, ws.stuck?.length ?? 0]));
  return {
    machine: [...each.values()].reduce((sum, n) => sum + n, 0) + (json.machineManagerStuck ? 1 : 0),
    in: (workspace) => each.get(workspace) ?? 0,
  };
}

/** Until a place says what Tower's stuck terminals make of it: each try reads Tower again. */
async function agreesWithTower(page: Page, check: (stuck: Awaited<ReturnType<typeof towerStuck>>) => Promise<void>): Promise<void> {
  await expect(async () => check(await towerStuck(page))).toPass({ timeout: 30_000 });
}

const stuckAfter = (stuck: number, join: string): string => (stuck === 0 ? '' : `${join}${stuck} stuck`);

test.describe('Spec 2209 — groups and one count, on a real Tower', () => {
  /** `afx machine decisions` against this run's Tower, with the page's key: what a person at the machine reads. */
  async function afxMachineDecisions(page: Page): Promise<string> {
    const key = await page.evaluate(() => localStorage.getItem('codev-tower-key') ?? '');
    return execFileSync(process.execPath, [AFX, 'machine', 'decisions'], {
      encoding: 'utf8',
      env: { ...process.env, CODEV_TOWER_PORT: process.env.TOWER_TEST_PORT, CODEV_TOWER_KEY: key },
    });
  }

  test('every place gives the same number: both tabs, the Overview, the workspace row, the overview the Cockpit reads, and afx machine decisions (S9)', async ({ page, context }) => {
    writeDecisions(ALPHA, decisionsFile([
      { id: 'main-31', ago: 3 * HOUR, question: 'Keep the cache warm overnight?' },
      { id: 'main-32', ago: 2 * HOUR, question: 'Sign in to the forge again', kind: 'task' },
      { id: 'main-33', ago: HOUR, question: 'The load test results', kind: 'information' },
    ]));
    // Ruled, not yet closed: listed in the file, counted nowhere.
    writeDecisions(BETA, withRuling(
      decisionsFile([{ id: 'main-34', ago: HOUR, question: 'Merge the beta fix?' }]),
      '### main-34 · ',
      'approve\n',
    ));
    await openTower(page);
    // Spec 2294: each place also says what is stuck, and each says the same as Tower.
    await agreesWithTower(page, async (s) => {
      await expect(machineViewTab(page, 'Attention')).toHaveText(`Attention 3${stuckAfter(s.machine, ' ')}`, { timeout: 2_000 });
      await expect(overviewBlock(page, 'Attention')).toHaveAccessibleName(`Attention · 3 waiting${stuckAfter(s.machine, ' · ')}`, { timeout: 2_000 });
    });
    await showMachineViewTab(page, 'Attention');
    await agreesWithTower(page, async (s) => {
      await expect(decisionsSection(page).locator('.codev-machine-decisions__count')).toHaveText(`· 3 waiting${stuckAfter(s.machine, ' · ')}`, { timeout: 2_000 });
    });
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'view-alpha')).toContainText('3 waiting on you', { timeout: 15_000 });
    await expect(workspaceRow(page, 'view-beta')).not.toContainText('waiting on you');

    // The overview the Cockpit and the dashboard read.
    for (const [workspace, attention] of [[ALPHA, { hasFile: true, waiting: 3, responding: 0 }], [BETA, { hasFile: true, waiting: 0, responding: 0 }]] as const) {
      const overview = await keyedJson<{ attention?: unknown }>(page, `./workspace/${b64url(workspace)}/api/overview`);
      expect(overview.json.attention).toEqual(attention);
      await agreesWithTower(page, async (s) => {
        const read = await keyedJson<{ stuck?: number }>(page, `./workspace/${b64url(workspace)}/api/overview`);
        expect(read.json.stuck ?? 0, `the overview's stuck number for ${path.basename(workspace)}`).toBe(s.in(workspace));
      });
    }
    const dashboard = await context.newPage();
    await dashboard.goto(`/workspace/${b64url(ALPHA)}/`);
    const decisionsTab = dashboard.getByRole('tab', { name: /^Attention/ });
    await expect(decisionsTab).toContainText('Attention3', { timeout: 15_000 });
    await agreesWithTower(page, async (s) => {
      await expect(decisionsTab).toHaveAttribute('title', `Attention: 3 waiting on you${stuckAfter(s.in(ALPHA), ', ')}`, { timeout: 2_000 });
    });
    await decisionsTab.click();
    await agreesWithTower(page, async (s) => {
      await expect(dashboard.locator('.decisions-count')).toHaveText(`3 waiting${stuckAfter(s.in(ALPHA), ' · ')}`, { timeout: 2_000 });
    });
    await dashboard.close();

    const printed = await afxMachineDecisions(page);
    expect(printed).toContain(`  view-alpha: ${ALPHA} (3 waiting)`);
    expect(printed).toContain(`  view-beta: ${BETA} (nothing waiting)`);
  });

  test('a new operational item comes above older items of other kinds; the workspace menu narrows the list, and a reload clears it (S10)', async ({ page }) => {
    writeDecisions(ALPHA, decisionsFile([
      { id: 'main-41', ago: 5 * HOUR, question: 'Keep the old export format?' },
      { id: 'main-42', ago: 4 * HOUR, question: 'Approve the device code', kind: 'task' },
    ]));
    writeDecisions(BETA, decisionsFile([{ id: 'main-43', ago: 3 * HOUR, question: 'Read the weekly report', kind: 'information' }]));
    await openTower(page);
    await showMachineViewTab(page, 'Attention');
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-alpha › main-42', 'view-alpha › main-41', 'view-beta › main-43']);

    // The newest item of all, and operational: it comes first, under its own heading.
    writeDecisions(BETA, decisionsFile([
      { id: 'main-43', ago: 3 * HOUR, question: 'Read the weekly report', kind: 'information' },
      { id: 'main-44', ago: MIN, question: 'The nightly backup has failed twice', kind: 'operational' },
    ]));
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-beta › main-44', 'view-alpha › main-42', 'view-alpha › main-41', 'view-beta › main-43']);
    // Spec 2294: the stuck terminals, as Tower has them, are a group of their own above the rest.
    await agreesWithTower(page, async (s) => {
      await expect(decisionsSection(page).locator('.codev-machine-decisions__group-heading'))
        .toHaveText([...(s.machine === 0 ? [] : [`Stuck${s.machine}`]), 'Operational1', 'Tasks1', 'Decisions1', 'Information1'], { timeout: 2_000 });
    });

    const menu = decisionsSection(page).getByRole('combobox', { name: 'Workspace', exact: true });
    await agreesWithTower(page, async (s) => {
      await menu.selectOption({ label: s.in(ALPHA) === 0 ? 'view-alpha (2)' : `view-alpha (2 waiting · ${s.in(ALPHA)} stuck)` }, { timeout: 2_000 });
    });
    await expect.poll(() => decisionRefs(page)).toEqual(['view-alpha › main-42', 'view-alpha › main-41']);
    // The tab and the heading still count everything waiting, and everything stuck.
    await agreesWithTower(page, async (s) => {
      await expect(machineViewTab(page, 'Attention')).toHaveText(`Attention 4${stuckAfter(s.machine, ' ')}`, { timeout: 2_000 });
    });

    await page.reload();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('codev-tower-key') !== null)).toBe(true);
    await showMachineViewTab(page, 'Attention');
    await expect.poll(() => decisionRefs(page), { timeout: 15_000 }).toEqual(['view-beta › main-44', 'view-alpha › main-42', 'view-alpha › main-41', 'view-beta › main-43']);
    await expect(decisionsSection(page).getByRole('combobox', { name: 'Workspace', exact: true })).toHaveValue('');
  });
});

/**
 * Items of each kind, asked about, as a Tower whose architects answer gives them: a decision answered
 * and waiting, a task answered, an operational item held, and information not asked about.
 */
function askedItems(): DecisionItem[] {
  const asked = (number: number, ago: number, markdown: string, extra: Partial<Extract<DecisionQaEntry, { kind: 'asked' }>> = {}): DecisionQaEntry => (
    { kind: 'asked', number, time: stamp(ago), instant: iso(ago), markdown, to: 'web', answered: false, delivery: 'delivered', ...extra }
  );
  const answer = (number: number, ago: number, markdown: string): DecisionQaEntry => (
    { kind: 'answer', number, name: 'web', time: stamp(ago), instant: iso(ago), markdown }
  );
  const words = (...options: Array<[string, string]>) => options.map(([word, description]) => ({ word, description, recommended: false }));
  return [
    {
      ...item('web-4', 2 * HOUR, 'Keep the page when a session expires mid-edit, so nobody loses a draft?',
        '- **Impact:** a person whose session runs out keeps what they typed.\n- **Recommendation (web):** `approve`.'),
      questionTo: 'web',
      qa: [
        asked(1, 11 * MIN, 'Could retry hide a real sign-out from the user?', { answered: true }),
        answer(1, 4 * MIN, 'No. It retries once, then shows the sign-in page.'),
        asked(2, MIN, 'What happens to a draft if the second try fails?'),
      ],
    },
    {
      ...item('web-5', HOUR, 'Sign in to the staging console once, so the deploy can run', '- **Why you:** the sign-in needs your phone.'),
      kind: 'task',
      options: words(['done', 'signed in'], ['cannot', 'not today']),
      questionTo: 'web',
      qa: [asked(1, 20 * MIN, 'Which account?', { answered: true }), answer(1, 15 * MIN, 'The ops account, as last time.')],
    },
    {
      ...item('ops-2', 30 * MIN, 'The nightly backup has failed twice', '- **Impact:** last night has no backup.'),
      kind: 'operational',
      questionTo: 'ops',
      qa: [asked(1, 2 * MIN, 'Is the disk full?', { to: 'ops', delivery: 'held', deliveryReason: 'ops is not running' })],
    },
    {
      ...item('web-6', 3 * HOUR, 'The load test results', '- **What:** p95 stayed under 200 ms at twice the usual load.'),
      kind: 'information',
      options: words(['seen', 'read']),
      questionTo: 'web',
    },
  ];
}

/** Only with `CODEV_2209_SCREENSHOTS`, the folder to put them in. */
test.describe('Spec 2209 — screenshots of items asked about, from fixed reports', () => {
  const folder = process.env.CODEV_2209_SCREENSHOTS;
  const SIZES = [[390, 844], [1440, 900]] as const;
  /**
   * The page as shown, less the Tower page's Machine Manager pane beside the tabs at desktop width:
   * that pane names this machine's paths, and these screenshots show only the pages.
   */
  const shoot = async (page: Page, name: string, until?: Locator) => {
    await page.waitForTimeout(500);
    const viewport = page.viewportSize()!;
    const overview = machineViewTab(page, 'Overview');
    const tabs = await overview.count() === 0 ? 0
      : await overview.evaluate((el) => el.closest('[role="tablist"]')?.parentElement?.getBoundingClientRect().left ?? 0);
    const left = Math.max(0, Math.floor(tabs));
    // Ended below `until`, so what follows it (the Overview's harness sign-ins) stays out.
    const end = until === undefined ? viewport.height : await until.evaluate((el) => el.getBoundingClientRect().bottom);
    const height = Math.min(viewport.height, Math.ceil(end) + 8);
    await page.screenshot({ path: path.join(folder!, name), clip: { x: left, y: 0, width: viewport.width - left, height } });
  };
  test.skip(!folder, 'Set CODEV_2209_SCREENSHOTS to a folder to take them.');

  test('on the Tower page', async ({ page, context }) => {
    await serveFixture(page, context, { agents: agentsFixture(), decisions: { generatedAt: new Date().toISOString(), workspaces: [decisionsWorkspace('codev', askedItems())] } });
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await openTower(page);
      await showMachineViewTab(page, 'Overview');
      await expect(overviewBlock(page, 'Attention')).toHaveAccessibleName('Attention · 4 waiting', { timeout: 15_000 });
      // The block at the top, and the shot ending below it: the machine's own figures stay out.
      await overviewBlock(page, 'Attention').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shoot(page, `tower-page-${width}-overview.png`, overviewBlock(page, 'Attention'));
      await showMachineViewTab(page, 'Attention');
      const row = decisionRow(page, 'codev › web-4');
      await row.getByRole('button', { name: 'Show codev › web-4' }).click();
      await comment(row).fill('And on a phone?');
      await shoot(page, `tower-page-${width}-item.png`);
      await row.getByRole('list', { name: 'Questions and answers' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shoot(page, `tower-page-${width}-questions.png`);
      await row.getByRole('button', { name: 'Hide codev › web-4' }).click();
      await shoot(page, `tower-page-${width}-rows.png`);
    }
  });

  test("on a workspace's own tab", async ({ page }) => {
    // Four open items in the file itself, so the tab's count (read from the overview, not the
    // mocked read below) says what the cards show.
    writeDecisions(ALPHA, decisionsFile(askedItems().map((entry, index) => ({ id: entry.id, ago: (index + 1) * HOUR, question: entry.question, kind: entry.kind }))));
    await page.route('**/api/decisions', (route) => route.fulfill({
      json: { ok: true, document: { path: DECISIONS_FILE, version: 'v1', items: askedItems(), ruledMarkdown: '', problems: [] } },
    }));
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await page.goto(`/workspace/${b64url(ALPHA)}/?tab=decisions`);
      const task = page.getByRole('article', { name: 'Sign in to the staging console once, so the deploy can run' });
      await expect(task).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('tab', { name: /^Attention/ })).toHaveAttribute('title', 'Attention: 4 waiting on you', { timeout: 15_000 });
      await shoot(page, `workspace-tab-${width}-top.png`);
      await task.evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shoot(page, `workspace-tab-${width}-task.png`);
      await page.getByRole('article', { name: /^Keep the page when a session expires/ }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shoot(page, `workspace-tab-${width}-questions.png`);
      await page.getByRole('article', { name: 'The load test results' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await shoot(page, `workspace-tab-${width}-information.png`);
    }
  });
});

/**
 * Issue #2268: an item whose thread is long, its earlier exchanges folded and an answer given again,
 * and one whose last question waits on its architect.
 */
function foldedThreadItems(): DecisionItem[] {
  const asked = (number: number, ago: number, markdown: string, answered = true): DecisionQaEntry => (
    { kind: 'asked', number, time: stamp(ago), instant: iso(ago), markdown, to: 'web', answered, delivery: 'delivered' }
  );
  const answer = (number: number, ago: number, markdown: string, superseded = false): DecisionQaEntry => (
    { kind: 'answer', number, name: 'web', time: stamp(ago), instant: iso(ago), markdown, ...(superseded && { superseded: true as const }) }
  );
  return [
    {
      ...item('web-4', 3 * HOUR, 'Keep the page when a session expires mid-edit, so nobody loses a draft?',
        '- **Impact:** a person whose session runs out keeps what they typed.'),
      questionTo: 'web',
      qa: [
        asked(1, 50 * MIN, 'Could retry hide a real sign-out from the user?'),
        answer(1, 45 * MIN, 'No. It retries once, then shows the sign-in page.'),
        asked(2, 40 * MIN, 'What happens to a draft if the second try fails?'),
        answer(2, 35 * MIN, 'It stays in the page, and is offered back after sign-in.'),
        asked(3, 30 * MIN, 'Does that hold on a phone?'),
        answer(3, 25 * MIN, 'It does: the draft lives in the page, not the device.'),
        asked(4, 10 * MIN, 'What does it cost?'),
        answer(4, 8 * MIN, 'About a day.', true),
        answer(4, 5 * MIN, 'About two days, with the phone tests.'),
      ],
    },
    {
      ...item('web-5', 2 * HOUR, 'Move the nightly backup to 3 AM?', '- **Why:** the 1 AM run collides with the log rotation.'),
      questionTo: 'web',
      qa: [
        asked(1, 40 * MIN, 'Is anything else running at 3 AM?'),
        answer(1, 35 * MIN, 'Only the cache warm-up, which takes a minute.'),
        asked(2, 20 * MIN, 'How long does the backup take now?'),
        answer(2, 15 * MIN, 'About forty minutes.'),
        asked(3, 2 * MIN, 'Will it finish before people start work?', false),
      ],
    },
  ];
}

/** Only with `CODEV_2268_SCREENSHOTS`, the folder to put them in: phone width first, then desktop. */
test.describe('Issue #2268 — a folded thread and a pending question, from fixed reports', () => {
  const folder = process.env.CODEV_2268_SCREENSHOTS;
  const SIZES = [[390, 844], [1440, 900]] as const;
  const PENDING = /^(Consulting|Debating|Considering|Deliberating|Conferring|Pondering|Weighing)… · asked /;
  test.skip(!folder, 'Set CODEV_2268_SCREENSHOTS to a folder to take them.');

  test("on a workspace's own tab, and the Tower page's Attention list", async ({ page, context }) => {
    writeDecisions(ALPHA, decisionsFile(foldedThreadItems().map((entry, index) => ({ id: entry.id, ago: (index + 1) * HOUR, question: entry.question }))));
    await page.route('**/api/decisions', (route) => route.fulfill({
      json: { ok: true, document: { path: DECISIONS_FILE, version: 'v1', items: foldedThreadItems(), ruledMarkdown: '', problems: [] } },
    }));
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.goto(`/workspace/${b64url(ALPHA)}/?tab=decisions`);
      const long = page.getByRole('article', { name: /^Keep the page when a session expires/ });
      await expect(long).toBeVisible({ timeout: 15_000 });
      const fold = long.getByRole('button', { name: '7 earlier questions and answers' });
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      await expect(threadEntries(long)).toHaveCount(2);
      await long.screenshot({ path: path.join(folder!, `issue-2268-${width}-folded.png`) });
      await fold.click();
      await expect(threadEntries(long)).toHaveCount(9);
      await long.screenshot({ path: path.join(folder!, `issue-2268-${width}-opened.png`) });

      const waiting = page.getByRole('article', { name: 'Move the nightly backup to 3 AM?' });
      const state = waiting.locator('.decisions-thread-awaiting');
      await expect(waiting.getByRole('button', { name: '2 earlier questions and answers' })).toBeVisible();
      await expect(state.locator('[aria-hidden="true"]')).toHaveText(/^\w+…$/);
      await expect(state.locator('.decisions-visually-hidden')).toHaveText("Waiting for web's answer");
      expect(await state.locator('.decisions-pending-dots').evaluate((el) => getComputedStyle(el).animationName)).toBe('decisions-pending-dots');
      // The animation itself, held at each of its three steps: one dot, two, three.
      for (const [dots, at] of [[1, 0], [2, 400], [3, 800]] as const) {
        await state.locator('.decisions-pending-dots').evaluate((el, ms) => {
          const [animation] = el.getAnimations();
          animation.pause();
          animation.currentTime = ms;
        }, at);
        await state.screenshot({ path: path.join(folder!, `issue-2268-${width}-dots-${dots}.png`) });
      }
      // Still dots, for the picture: all three drawn, as a person who asked for reduced motion sees them.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      expect(await state.locator('.decisions-pending-dots').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
      expect(await state.evaluate((el) => {
        const copy = el.cloneNode(true) as Element;
        copy.querySelectorAll('.decisions-visually-hidden').forEach((part) => part.remove());
        return copy.textContent;
      })).toMatch(PENDING);
      await waiting.screenshot({ path: path.join(folder!, `issue-2268-${width}-pending.png`) });
    }

    // The Tower page's list, from the fixed report; after the tab, whose page the fixture stands in for.
    await serveFixture(page, context, { agents: agentsFixture(), decisions: { generatedAt: new Date().toISOString(), workspaces: [decisionsWorkspace('codev', foldedThreadItems())] } });
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openTower(page);
      await showMachineViewTab(page, 'Attention');
      const row = decisionRow(page, 'codev › web-5');
      await expect(row.locator('.decisions-pending [aria-hidden="true"]')).toHaveText(/^\w+…$/, { timeout: 15_000 });
      await expect(row.locator('.decisions-pending .decisions-visually-hidden')).toHaveText('asked, waiting for web');
      await decisionsSection(page).screenshot({ path: path.join(folder!, `issue-2268-${width}-attention-rows.png`) });
      // Opened, the row's card folds its thread as the tab does.
      const long = decisionRow(page, 'codev › web-4');
      await long.getByRole('button', { name: 'Show codev › web-4' }).click();
      await expect(long.getByRole('button', { name: '7 earlier questions and answers' })).toHaveAttribute('aria-expanded', 'false');
      await expect(threadEntries(long)).toHaveCount(2);
      await long.screenshot({ path: path.join(folder!, `issue-2268-${width}-attention-card.png`) });
    }
  });
});

test.describe("Spec 2045 — under Codev Cloud's content policy", () => {
  test('a question asked on an item goes under the prefix, and its answer shows there (Spec 2209)', async ({ page }) => {
    writeDecisions(BETA, decisionsFile([]));
    writeDecisions(ALPHA, decisionsFile([{ id: 'main-23', ago: HOUR, question: 'Ask through the cloud?' }]));
    await recordViolations(page);
    await openTower(page, STAND_IN.base);
    await showMachineViewTab(page, 'Attention');
    const itemCard = card(decisionRow(page, 'view-alpha › main-23'), 'Ask through the cloud?');
    await expect(itemCard).toBeVisible({ timeout: 15_000 });
    await comment(itemCard).fill('Does this reach you?');
    const [asked] = await Promise.all([
      page.waitForRequest((r) => r.url() === `${STAND_IN.base}workspace/${b64url(ALPHA)}/api/decisions/ask` && r.method() === 'POST'),
      askButton(itemCard).click(),
    ]);
    expect((await asked.response())!.status()).toBe(200);
    await expect(threadEntries(itemCard)).toContainText(['Does this reach you?']);
    await answerQuestion(page, ALPHA, 'main-23', 1, 'It does.');
    await expect(threadEntries(itemCard)).toContainText(['Does this reach you?', 'It does.'], { timeout: 10_000 });
    expect(STAND_IN.refused).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });

  test('Add and Stop work through the prefix: each posts under it, and the tree follows (#2061)', async ({ page }) => {
    await recordViolations(page);
    await openTower(page, STAND_IN.base);
    await showMachineViewTab(page, 'Workspaces');
    await expect(workspaceRow(page, 'view-alpha')).toBeVisible({ timeout: 15_000 });
    await addButton(page).click();
    await addField(page).fill(EPSILON);
    const [launch] = await Promise.all([
      page.waitForRequest((r) => r.url() === `${STAND_IN.base}api/launch` && r.method() === 'POST'),
      addForm(page).getByRole('button', { name: 'Add', exact: true }).click(),
    ]);
    expect((await launch.response())!.status()).toBe(200);
    const epsilon = workspaceRow(page, 'view-epsilon');
    await expect(epsilon).toBeFocused({ timeout: 30_000 });

    await epsilon.getByRole('button', { name: 'Stop view-epsilon' }).click();
    const [stop] = await Promise.all([
      page.waitForRequest((r) => r.url() === `${STAND_IN.base}api/stop` && r.method() === 'POST'),
      stopQuestion(epsilon, 'view-epsilon').getByRole('button', { name: 'Stop', exact: true }).click(),
    ]);
    expect((await stop.response())!.status()).toBe(200);
    await expect(stoppedWorkspaceRow(page, 'view-epsilon')).toBeFocused({ timeout: 30_000 });
    await expectRunning(page, EPSILON, false);
    expect(STAND_IN.refused).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });

  test("an item's content stays inert: no script, no handler, no javascript: link runs, and no CSP violation (R19a)", async ({ page }) => {
    writeDecisions(ALPHA, decisionsFile([]));
    writeDecisions(BETA, decisionsFile([{
      id: 'main-5',
      ago: HOUR,
      question: 'Is this item inert?',
      body: [
        '- **Problem:** <script>window.__machineXss = "script"</script> a script.',
        '- **Image:** <img src="" onerror="window.__machineXss = \'onerror\'"> a handler.',
        '- **Links:** [a javascript link](javascript:window.__machineXss=\'link\') and <a href="javascript:window.__machineXss=\'raw\'">a raw link</a>.',
      ].join('\n'),
    }]));
    await recordViolations(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openTower(page, STAND_IN.base);
    await showMachineViewTab(page, 'Attention');
    // One item: open at first.
    const row = decisionRow(page, 'view-beta › main-5');
    const itemCard = card(row, 'Is this item inert?');
    await expect(itemCard).toBeVisible({ timeout: 15_000 });
    await expect(itemCard).toContainText('a script.');

    const markdown = itemCard.locator('.decisions-markdown');
    expect(await markdown.locator('script').count()).toBe(0);
    expect(await markdown.locator('[onerror], [onclick], [onload]').count()).toBe(0);
    expect(await markdown.locator('a[href^="javascript:" i]').count()).toBe(0);
    for (const text of ['a javascript link', 'a raw link']) {
      const link = markdown.getByText(text, { exact: true });
      if (await link.count() > 0) await link.click();
    }
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __machineXss?: string }).__machineXss)).toBeUndefined();
    expect(page.url()).toBe(STAND_IN.base);
    expect(await violations(page)).toEqual([]);
    expect(errors).toEqual([]);
    expect(STAND_IN.refused).toEqual([]);
  });

  test("an Attention image loads under the cloud's img-src, and the item can still be ruled", async ({ page }) => {
    // The card shows a workspace image from a `blob:` URL. Codev Cloud's policy was `img-src 'self'
    // data:`, which refused it, and the card said Image not loaded; the cloud has since added `blob:`
    // to its img-src for a proxied Tower page (CLOUD_CSP), so the image loads (#2055). The card's
    // loading did not change: the fix was the cloud's, as the architect ruled.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.mkdirSync(path.join(ALPHA, 'codev/state/decision-assets'), { recursive: true });
    fs.writeFileSync(path.join(ALPHA, 'codev/state/decision-assets/site-layout.png'), png);
    writeDecisions(BETA, decisionsFile([]));
    writeDecisions(ALPHA, decisionsFile([{
      id: 'main-6',
      ago: HOUR,
      question: 'Take the stacked layout?',
      body: '- **Layout:** ![Stacked layout](decision-assets/site-layout.png)',
    }]));
    await recordViolations(page);
    await openTower(page, STAND_IN.base);
    await showMachineViewTab(page, 'Attention');
    const row = decisionRow(page, 'view-alpha › main-6');
    const itemCard = card(row, 'Take the stacked layout?');
    await expect(itemCard).toBeVisible({ timeout: 15_000 });

    const image = itemCard.locator('img[alt="Stacked layout"]');
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)), {
      message: 'the image is shown',
      timeout: 10_000,
    }).toBe(1);
    expect(await image.getAttribute('src')).toMatch(/^blob:/);
    await expect(itemCard.locator('.decisions-image-missing')).toHaveCount(0);
    expect(await violations(page)).toEqual([]);

    const before = readDecisions(ALPHA);
    await itemCard.getByRole('button', { name: /^approve/ }).click();
    await itemCard.getByRole('button', { name: /^Send “/ }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    // Spec 2294: with nothing else open, the list is empty, or holds only the stuck terminals Tower has.
    await agreesWithTower(page, async (s) => {
      if (s.machine === 0) await expect(decisionsSection(page).getByText('Nothing needs your attention.')).toBeVisible({ timeout: 2_000 });
      else await expect(decisionsSection(page).locator('.codev-machine-decisions__group-heading')).toHaveText([`Stuck${s.machine}`], { timeout: 2_000 });
    });
    expect(readDecisions(ALPHA)).toBe(withRuling(before, '### main-6 · ', 'approve\n'));
  });

  test("the pane's files at their hashed URLs answer immutable, gzipped when accepted, plain otherwise; the bare URLs answer no-cache; never 304 or 204 (R19c)", async () => {
    const page = await get(STAND_IN.base, {});
    expect(page.status).toBe(200);
    const html = page.body.toString('utf8');
    for (const file of ['machine-manager-pane.js', 'machine-manager-pane.css']) {
      const match = new RegExp(`"(pane/${file.replace('.', '\\.')}\\?v=[0-9a-f]+)"`).exec(html);
      expect(match, `the page references ${file} at a hashed URL`).not.toBeNull();
      const hashed = `${STAND_IN.base}${match![1]}`;

      const gzipped = await get(hashed, { 'accept-encoding': 'gzip, deflate, br' });
      const plain = await get(hashed, { 'accept-encoding': 'identity' });
      const none = await get(hashed, {});
      for (const answer of [gzipped, plain, none]) {
        expect(answer.status).toBe(200);
        expect(answer.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        expect(String(answer.headers.vary)).toMatch(/Accept-Encoding/i);
        expect(answer.headers.etag).toBeUndefined();
        // Through the stand-in, under the cloud's policy.
        expect(answer.headers['content-security-policy']).toContain("default-src 'self'");
      }
      expect(gzipped.headers['content-encoding']).toBe('gzip');
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(none.headers['content-encoding']).toBeUndefined();
      expect(zlib.gunzipSync(gzipped.body).equals(plain.body)).toBe(true);
      expect(gzipped.body.length).toBeLessThan(plain.body.length);
      expect(Number(plain.headers['content-length'])).toBe(plain.body.length);

      // A conditional request still gets the whole file: the cloud's proxy cannot pass a 304.
      const conditional = await get(hashed, { 'if-none-match': '*', 'if-modified-since': new Date().toUTCString() });
      expect(conditional.status).toBe(200);
      expect(conditional.body.length).toBeGreaterThan(0);

      for (const stale of [`${STAND_IN.base}pane/${file}`, `${STAND_IN.base}pane/${file}?v=0000000000000000`]) {
        for (const encoding of ['gzip', 'identity']) {
          const answer = await get(stale, { 'accept-encoding': encoding });
          expect(answer.status).toBe(200);
          expect(answer.headers['cache-control']).toBe('no-cache');
          expect(answer.headers['content-encoding']).toBe(encoding === 'gzip' ? 'gzip' : undefined);
        }
      }
    }
  });
});

interface RawAnswer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** A GET with exactly `headers`, its body as sent (never decompressed). */
function get(url: string, headers: Record<string, string>): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    request.on('error', reject);
  });
}
