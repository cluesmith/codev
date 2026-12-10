/**
 * Spec 2104 (C6, owner's ruling L1): `afx workspace cutover` and Tower's cutover route.
 *
 * - The route, on a scratch global.db: each refusal changes nothing; a cutover sets
 *   `cutover_at` and queues one local message per architect of the workspace in one
 *   transaction; the copy label clears and the next matching tick runs the workspace's task.
 * - The command: each refusal; the question on a real pseudo-terminal (`node-pty`), defaulting
 *   to No; `--yes`; no `--yes` off a terminal refuses; the printed command for the original.
 * - Codev never touches the original: the peer sender and `fetch` are stubbed, and asserted
 *   never called by the route or the command.
 *
 * Cutover runs only on macOS and Linux (E2): on Windows, where no copy can exist, these suites
 * are skipped; the Windows refusals are tested here with the platform forced.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { AddressBookWorkspace, CutoverRequest, CutoverResponse, HeldStart, WorkspaceCopyOf } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { loadNodePty } from '../../terminal/node-pty-loader.js';

let dir: string;
let testDb: Database.Database | null = null;

vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!testDb) {
      testDb = new Database(join(dir, 'global.db'));
      testDb.exec(GLOBAL_SCHEMA);
    }
    return testDb;
  };
  const close = () => {
    testDb?.close();
    testDb = null;
  };
  return { getDb: ensure, getGlobalDb: ensure, getGlobalDbPath: () => join(dir, 'global.db'), closeDb: close, closeGlobalDb: close };
});

// The only way Codev reaches another Tower. Cutover must never touch it.
const peer = vi.hoisted(() => ({
  peerSender: vi.fn(),
  peerCloud: vi.fn(),
  wakePeerOutbox: vi.fn(),
  startPeerOutbox: vi.fn(),
}));
vi.mock('../peer/cloud-wiring.js', async (importOriginal) => ({ ...(await importOriginal<object>()), ...peer }));

const mockExec = vi.fn();
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  exec: (...args: unknown[]) => mockExec(...args),
}));

const { insertWorkspaceImport, workspaceCopyOf, getWorkspaceImport } = await import('../state.js');
const { getDb } = await import('../db/index.js');
const { answerCutover, handleCutover } = await import('../servers/workspace-import.js');
const { TUNNEL_PROXY_HEADER } = await import('../lib/tunnel-client.js');
const { cutoverMessageText, CUTOVER_SENDER } = await import('../lib/workspace-import/first-message.js');
const { initCron, shutdownCron, tick, runStartupTasksAtCutover } = await import('../servers/tower-cron.js');
const { workspaceCutover, cutoverQuestion, startupLine, architectMessagesLine, liveArchitectsLines, SCHEDULE_TIMING_LINE } = await import('../commands/workspace-cutover.js');

const SOURCE = { towerId: 'tower-0001', towerSlug: 'studio-mac', hostname: 'studio.example.invalid' };
const COPY_OF: WorkspaceCopyOf = { ...SOURCE, exportedAt: '2026-12-01T10:00:00.000Z' };
const NOW = Date.parse('2026-12-08T09:30:00.000Z');
const onWindows = process.platform === 'win32';

let ws: string;
let fetchSpy: ReturnType<typeof vi.fn>;

function db(): Database.Database {
  return getDb() as Database.Database;
}

function importRecord(path: string, cutoverAt: string | null = null): void {
  insertWorkspaceImport(db(), {
    workspacePath: path,
    source: SOURCE,
    exportedAt: COPY_OF.exportedAt,
    importedAt: '2026-12-02T09:00:00.000Z',
    archiveSha256: 'f'.repeat(64),
    conversationFolders: [],
    trustOffer: null,
    trustAnsweredAt: null,
    cutoverAt,
  });
}

function architect(path: string, id: string): void {
  db().prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at) VALUES (?, ?, 0, 0, 'claude', '2026-12-02T09:00:00.000Z')").run(path, id);
}

function routeDeps(onImported = vi.fn()) {
  return {
    db: db,
    homeDir: () => join(dir, 'home'),
    stateDir: () => dir,
    activeWorkspaces: async () => [],
    now: () => NOW,
    onImported,
    startStartupTasks: runStartupTasksAtCutover,
  };
}

function mailbox(): Array<{ workspace_path: string; to_agent: string; from_agent: string; body: string; status: string; remote_tower_id: string | null }> {
  return db().prepare('SELECT workspace_path, to_agent, from_agent, body, status, remote_tower_id FROM mailbox ORDER BY to_agent').all() as never;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2104-cutover-'));  // tmp-residue: removed in afterEach
  ws = join(dir, 'copied');
  mkdirSync(ws);
  fetchSpy = vi.fn(() => { throw new Error('cutover must not make a network request'); });
  vi.stubGlobal('fetch', fetchSpy);
  for (const fn of Object.values(peer)) fn.mockReset();
  mockExec.mockReset();
});

afterEach(() => {
  shutdownCron();
  vi.unstubAllGlobals();
  db().close();
  testDb = null;
  rmSync(dir, { recursive: true, force: true });
});

function neverTouchedAnotherTower(): void {
  for (const fn of Object.values(peer)) expect(fn).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
}

// ============================================================================
// The route
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 C6: the cutover route', () => {
  it('cuts over: sets cutover_at and queues one local message for each architect, in one answer', () => {
    importRecord(ws);
    architect(ws, 'main');
    architect(ws, 'reviewer');
    architect(join(dir, 'elsewhere'), 'main');
    const onImported = vi.fn();

    const answer = answerCutover({ workspacePath: ws }, routeDeps(onImported));
    const cutoverAt = new Date(NOW).toISOString();
    // No scheduler runs in this test, so the answer says why no @startup task was started.
    expect(answer).toEqual({
      status: 200,
      body: { ok: true, workspacePath: ws, cutoverAt, source: SOURCE, messagesQueued: 2, startup: { notStarted: 'the cron scheduler is not running' } },
    });
    expect(getWorkspaceImport(ws, db())?.cutoverAt).toBe(cutoverAt);
    expect(workspaceCopyOf(ws, db())).toBeNull();

    const body = cutoverMessageText({ source: SOURCE, cutoverAt });
    expect(body).toContain(`cut over at ${cutoverAt}`);
    expect(body).toContain('Codev does not stop the original on studio-mac');
    expect(mailbox()).toEqual([
      { workspace_path: ws, to_agent: 'main', from_agent: CUTOVER_SENDER, body, status: 'held', remote_tower_id: null },
      { workspace_path: ws, to_agent: 'reviewer', from_agent: CUTOVER_SENDER, body, status: 'held', remote_tower_id: null },
    ]);
    expect(onImported).toHaveBeenCalledTimes(1);
    neverTouchedAnotherTower();
  });

  it('refuses a workspace that did not come by import, changing nothing', () => {
    architect(ws, 'main');
    const answer = answerCutover({ workspacePath: ws }, routeDeps());
    expect(answer.status).toBe(404);
    expect(answer.body).toEqual({ ok: false, code: 'NOT_A_COPY', message: `${ws} is not a copy on this Tower: it did not come by afx workspace import, so there is nothing to cut over` });
    expect(mailbox()).toEqual([]);
  });

  it('refuses a workspace already cut over, keeping its time and queueing nothing', () => {
    importRecord(ws, '2026-12-05T08:00:00.000Z');
    architect(ws, 'main');
    const answer = answerCutover({ workspacePath: ws }, routeDeps());
    expect(answer.status).toBe(409);
    expect(answer.body).toEqual({ ok: false, code: 'ALREADY_CUT_OVER', message: `${ws} was already cut over at 2026-12-05T08:00:00.000Z: it is the live one here, not a copy` });
    expect(getWorkspaceImport(ws, db())?.cutoverAt).toBe('2026-12-05T08:00:00.000Z');
    expect(mailbox()).toEqual([]);
  });

  it('refuses a request that is not {workspacePath} with an absolute path', () => {
    importRecord(ws);
    for (const body of [[ws], 'x', null, { workspacePath: ws, extra: 1 }, { workspacePath: 'relative/path' }, {}]) {
      const answer = answerCutover(body, routeDeps());
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    }
    expect(getWorkspaceImport(ws, db())?.cutoverAt).toBeNull();
  });

  it('refuses on Windows, changing nothing (E2)', () => {
    importRecord(ws);
    architect(ws, 'main');
    forceHostPlatform('win32');
    expect(answerCutover({ workspacePath: ws }, routeDeps())).toEqual({
      status: 400,
      body: {
        ok: false,
        code: 'BAD_REQUEST',
        message: 'Cutover is not supported on Windows: a workspace moves by absolute path, and Windows paths, links and conversation folders are not handled yet.',
      },
    });
    expect(getWorkspaceImport(ws, db())?.cutoverAt).toBeNull();
    expect(mailbox()).toEqual([]);
  });

  it('a second cutover is refused, and queues nothing more', () => {
    importRecord(ws);
    architect(ws, 'main');
    expect(answerCutover({ workspacePath: ws }, routeDeps()).status).toBe(200);
    expect(answerCutover({ workspacePath: ws }, routeDeps()).body).toMatchObject({ ok: false, code: 'ALREADY_CUT_OVER' });
    expect(mailbox()).toHaveLength(1);
  });

  it("refuses a request that came through Codev Cloud's tunnel, changing nothing; the same request locally cuts over", async () => {
    importRecord(ws);
    architect(ws, 'main');
    /** One POST of `{workspacePath}` to the handler, with these headers. */
    const post = async (headers: http.IncomingHttpHeaders): Promise<{ status: number; body: CutoverResponse }> => {
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ workspacePath: ws }))]), { headers }) as unknown as http.IncomingMessage;
      let status = 0;
      let text = '';
      const res = { writeHead(code: number) { status = code; return this; }, end(body: string) { text = body; } } as unknown as http.ServerResponse;
      await handleCutover(req, res, routeDeps());
      return { status, body: JSON.parse(text) as CutoverResponse };
    };

    expect(await post({ [TUNNEL_PROXY_HEADER]: '1' })).toEqual({
      status: 403,
      body: { ok: false, code: 'NOT_OVER_TUNNEL', message: "Cutting over a copy is done on this Tower's own machine, not through Codev Cloud." },
    });
    expect(getWorkspaceImport(ws, db())?.cutoverAt).toBeNull();
    expect(mailbox()).toEqual([]);
    expect((await post({})).body).toMatchObject({ ok: true, messagesQueued: 1 });
  });

  describe("@startup tasks run once at cutover (architect's ruling, 2026-12-08)", () => {
    /** The workspace's tasks: two @startup ones, a disabled one, and one every minute. */
    function cronFiles(): void {
      mkdirSync(join(ws, '.af-cron'));
      writeFileSync(join(ws, '.af-cron', 'boot.yaml'), 'name: boot\nschedule: "@startup"\ncommand: echo boot\nmessage: "booted"\n');
      writeFileSync(join(ws, '.af-cron', 'warm.yaml'), 'name: warm\nschedule: "@startup"\ncommand: echo warm\nmessage: "warmed"\n');
      writeFileSync(join(ws, '.af-cron', 'off.yaml'), 'name: off\nschedule: "@startup"\ncommand: echo off\nmessage: "off"\nenabled: false\n');
      writeFileSync(join(ws, '.af-cron', 'minute.yaml'), 'name: minute\nschedule: "* * * * *"\ncommand: echo minute\nmessage: "ran"\n');
      mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: (err: null, out: string, errOut: string) => void) => cb(null, 'ok', ''));
    }

    function startCron(known: string[]): void {
      initCron({
        log: vi.fn(),
        getKnownWorkspacePaths: () => known,
        deliver: vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'mbx-test' }),
        isCopy: (path) => workspaceCopyOf(path) !== null,
      });
    }

    const runs = (command: string) => mockExec.mock.calls.filter((call) => call[0] === command).length;

    async function cutOverAndSettle() {
      const answer = answerCutover({ workspacePath: ws }, routeDeps());
      await vi.waitFor(() => expect(runs('echo warm')).toBe(1));
      // A tick after cutover runs the minute task and never a @startup one again.
      await tick();
      await vi.waitFor(() => expect(runs('echo minute')).toBe(1));
      return answer;
    }

    it('with no Tower restart while held: each enabled @startup task runs once, and the answer names them', async () => {
      importRecord(ws);
      cronFiles();
      const known: string[] = [];
      startCron(known); // Tower was running before the import.
      known.push(ws);
      await tick();
      expect(mockExec).not.toHaveBeenCalled();

      const answer = await cutOverAndSettle();
      expect(answer.body).toMatchObject({ ok: true, startup: { started: ['boot', 'warm'] } });
      expect([runs('echo boot'), runs('echo warm'), runs('echo off')]).toEqual([1, 1, 0]);
    });

    it('with Tower restarted twice while held: still once each', async () => {
      importRecord(ws);
      cronFiles();
      startCron([ws]);
      shutdownCron();
      startCron([ws]);
      await tick();
      expect(mockExec).not.toHaveBeenCalled();

      const answer = await cutOverAndSettle();
      expect(answer.body).toMatchObject({ ok: true, startup: { started: ['boot', 'warm'] } });
      expect([runs('echo boot'), runs('echo warm'), runs('echo off')]).toEqual([1, 1, 0]);
    });
  });

  it("releases the cron hold: the next matching tick runs the workspace's task", async () => {
    importRecord(ws);
    mkdirSync(join(ws, '.af-cron'));
    writeFileSync(join(ws, '.af-cron', 'nightly.yaml'), 'name: nightly\nschedule: "* * * * *"\ncommand: echo nightly\nmessage: "ran"\n');
    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: (err: null, out: string, errOut: string) => void) => cb(null, 'ok', ''));
    initCron({
      log: vi.fn(),
      getKnownWorkspacePaths: () => [ws],
      deliver: vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'mbx-test' }),
      isCopy: (path) => workspaceCopyOf(path) !== null,
    });
    await tick();
    expect(mockExec).not.toHaveBeenCalled();

    expect(answerCutover({ workspacePath: ws }, routeDeps()).status).toBe(200);
    await tick();
    await vi.waitFor(() => expect(mockExec).toHaveBeenCalledWith('echo nightly', expect.any(Object), expect.any(Function)));
  });
});

// ============================================================================
// The command
// ============================================================================

function listed(path: string, copyOf: WorkspaceCopyOf | null | undefined, addressName = 'copied'): AddressBookWorkspace {
  const w: AddressBookWorkspace = { path, running: true, addressName, agents: [] };
  if (copyOf !== undefined) w.copyOf = copyOf;
  return w;
}

interface Run {
  lines: string[];
  calls: CutoverRequest[];
  questions: string[];
}

function commandDeps(workspaces: AddressBookWorkspace[], opts: { interactive?: boolean; answer?: string; reply?: CutoverResponse; cwd?: string; held?: HeldStart[] | null } = {}) {
  const run: Run = { lines: [], calls: [], questions: [] };
  const deps = {
    cwd: opts.cwd ?? ws,
    homeDir: join(dir, 'home'),
    interactive: opts.interactive ?? false,
    ask: async (q: string) => {
      run.questions.push(q);
      return opts.answer ?? '';
    },
    addressBook: async () => ({ workspaces }),
    cutover: async (request: CutoverRequest): Promise<CutoverResponse> => {
      run.calls.push(request);
      return opts.reply ?? {
        ok: true, workspacePath: request.workspacePath, cutoverAt: '2026-12-08T09:30:00.000Z', source: SOURCE, messagesQueued: 2,
        startup: { started: ['boot', 'warm'] },
      };
    },
    heldForSignIn: async () => (opts.held === undefined ? [] : opts.held),
    print: (line: string) => run.lines.push(line),
  };
  return { deps, run };
}

describe.skipIf(onWindows)('Spec 2104 C6: afx workspace cutover', () => {
  it('with --yes, cuts over the workspace holding the working directory and prints what to run on the original', async () => {
    const { deps, run } = commandDeps([listed(ws, COPY_OF)], { cwd: join(ws) });
    const result = await workspaceCutover({ yes: true }, deps);
    expect(result).toEqual({
      outcome: 'cut-over', workspacePath: ws, cutoverAt: '2026-12-08T09:30:00.000Z', messagesQueued: 2, startup: { started: ['boot', 'warm'] },
    });
    expect(run.calls).toEqual([{ workspacePath: ws }]);
    expect(run.questions).toEqual([]);
    expect(run.lines).toEqual([
      `${ws} is now the live workspace on this Tower (cut over at 2026-12-08T09:30:00.000Z). It is no longer labelled a copy.`,
      '@startup cron tasks started at cutover, once each, as at a Tower start: 2 (boot, warm).',
      'Its scheduled cron tasks first run at their next matching minute: Tower checks once a minute, on a cycle counted from when Tower started, so the first check comes within a minute.',
      'Each of its 2 architects has a message saying so, delivered at its next clear prompt.',
      `Codev did not stop the original on studio-mac. On that machine, stop it: run \`afx workspace stop\` from ${ws}.`,
      "Until then, both sides' architects are live.",
    ]);
    neverTouchedAnotherTower();
  });

  it('says how many @startup tasks started: none, or why none could be, or that an older Tower did not say', () => {
    expect(startupLine({ started: [] })).toBe('@startup cron tasks started at cutover: 0 (it has none).');
    expect(startupLine({ notStarted: 'the cron scheduler is not running' })).toBe(
      'Its @startup cron tasks were not started at cutover (the cron scheduler is not running); they run when Tower next starts.',
    );
    expect(startupLine(undefined)).toBe(
      'Tower did not say whether it started the @startup cron tasks (it is older than this command); they run when Tower next starts.',
    );
    expect(SCHEDULE_TIMING_LINE).toContain('within a minute');
  });

  // Issue #2147: an architect Tower holds at the sign-in gate is not live.
  it("says this side's architects held at the sign-in gate are not live", async () => {
    const held: HeldStart[] = [{ agent: 'main', harness: 'claude', signInCommand: 'claude auth login', words: 'not signed in: run `claude auth login` on this machine' }];
    const { deps, run } = commandDeps([listed(ws, COPY_OF)], { cwd: join(ws), held });
    await workspaceCutover({ yes: true }, deps);
    expect(run.lines.slice(-2)).toEqual([
      "Until then, the original's architects are live. Here, Tower holds these until their harness is signed in:",
      "  Architect 'main': not signed in: run `claude auth login` on this machine.",
    ]);
    expect(liveArchitectsLines(null)).toEqual(["Until then, both sides' architects are live."]);
    expect(liveArchitectsLines([])).toEqual(["Until then, both sides' architects are live."]);
  });

  it('says which architects were told: none, its one architect, or each of several', () => {
    expect(architectMessagesLine(0)).toBe('It has no architects to tell.');
    expect(architectMessagesLine(1)).toBe('Its architect has a message saying so, delivered at its next clear prompt.');
    expect(architectMessagesLine(3)).toBe('Each of its 3 architects has a message saying so, delivered at its next clear prompt.');
  });

  it('on a terminal asks once, and cuts over only on yes', async () => {
    for (const answer of ['', 'n', 'no', 'maybe']) {
      const { deps, run } = commandDeps([listed(ws, COPY_OF)], { interactive: true, answer });
      expect(await workspaceCutover({}, deps)).toEqual({ outcome: 'declined', workspacePath: ws });
      expect(run.calls).toEqual([]);
      expect(run.lines).toEqual(['Not cut over: nothing changed. It stays a copy, and its cron tasks stay held.']);
    }
    for (const answer of ['y', 'Y', 'yes', ' YES ']) {
      const { deps, run } = commandDeps([listed(ws, COPY_OF)], { interactive: true, answer });
      expect((await workspaceCutover({}, deps)).outcome).toBe('cut-over');
      expect(run.questions).toEqual([
        `This makes ${ws} on this Tower the live one. Codev does not stop the original on studio-mac; stop it there yourself. Continue? [y/N] `,
      ]);
      expect(run.calls).toEqual([{ workspacePath: ws }]);
    }
  });

  it('off a terminal, without --yes, refuses and changes nothing', async () => {
    const { deps, run } = commandDeps([listed(ws, COPY_OF)], { interactive: false });
    await expect(workspaceCutover({}, deps)).rejects.toThrow(
      `Cutover makes ${ws} the live workspace, and Codev does not stop the original on studio-mac. Off a terminal it needs --yes: afx workspace cutover --yes. Nothing changed.`,
    );
    expect(run.calls).toEqual([]);
  });

  it('refuses a workspace that is not a copy, including one already cut over', async () => {
    const { deps, run } = commandDeps([listed(ws, null)]);
    await expect(workspaceCutover({ yes: true }, deps)).rejects.toThrow(
      `${ws} is not a copy on this Tower: it did not come by afx workspace import, or it was already cut over. There is nothing to cut over.`,
    );
    expect(run.calls).toEqual([]);
  });

  it('refuses when Tower does not say whether the workspace is a copy (an older Tower)', async () => {
    const { deps, run } = commandDeps([listed(ws, undefined)]);
    await expect(workspaceCutover({ yes: true }, deps)).rejects.toThrow(/Tower did not say whether .* is a copy: it runs an older Codev/);
    expect(run.calls).toEqual([]);
  });

  it("passes on Tower's refusal when the workspace was cut over meanwhile", async () => {
    const { deps } = commandDeps([listed(ws, COPY_OF)], {
      reply: { ok: false, code: 'ALREADY_CUT_OVER', message: `${ws} was already cut over at 2026-12-08T09:29:00.000Z: it is the live one here, not a copy` },
    });
    await expect(workspaceCutover({ yes: true }, deps)).rejects.toThrow(`Tower refused the cutover: ${ws} was already cut over at 2026-12-08T09:29:00.000Z`);
  });

  it('refuses on Windows before asking Tower anything', async () => {
    forceHostPlatform('win32');
    const addressBook = vi.fn();
    await expect(workspaceCutover({ yes: true }, { addressBook })).rejects.toThrow('afx workspace cutover is not supported on Windows: a workspace moves by absolute path');
    expect(addressBook).not.toHaveBeenCalled();
  });

  it('names the workspace by path or by name as `afx workspace list` prints it, and refuses one Tower does not know', async () => {
    const other = join(dir, 'other');
    mkdirSync(other);
    const book = [listed(ws, COPY_OF, 'copied'), listed(other, null, 'other')];
    const elsewhere = join(dir, 'nowhere');
    mkdirSync(elsewhere);

    const byName = commandDeps(book, { cwd: elsewhere });
    await workspaceCutover({ workspace: 'copied', yes: true }, byName.deps);
    expect(byName.run.calls).toEqual([{ workspacePath: ws }]);

    const byPath = commandDeps(book, { cwd: elsewhere });
    await workspaceCutover({ workspace: ws, yes: true }, byPath.deps);
    expect(byPath.run.calls).toEqual([{ workspacePath: ws }]);

    await expect(workspaceCutover({ yes: true }, commandDeps(book, { cwd: elsewhere }).deps))
      .rejects.toThrow(`${elsewhere} is not inside a workspace this Tower knows. Name one: afx workspace cutover <workspace>.`);
    await expect(workspaceCutover({ workspace: 'unknown-name', yes: true }, commandDeps(book, { cwd: elsewhere }).deps))
      .rejects.toThrow('unknown-name is not a workspace this Tower knows.');
  });

  it('the question names the workspace and the original', () => {
    expect(cutoverQuestion('/w', SOURCE)).toBe('This makes /w on this Tower the live one. Codev does not stop the original on studio-mac; stop it there yourself. Continue? [y/N] ');
    expect(cutoverQuestion('/w', { ...SOURCE, towerSlug: null }))
      .toContain('the original on studio.example.invalid (not connected to Codev Cloud)');
  });
});

// ============================================================================
// The question on a real terminal
// ============================================================================

const DRIVER = fileURLToPath(new URL('./helpers/cutover-pty-driver.ts', import.meta.url));

/** Runs the command on a pseudo-terminal, typing `typed` once the question shows; returns what it printed. */
async function onTerminal(typed: string, marker: string): Promise<string> {
  const pty = loadNodePty();
  const child = pty.spawn(process.execPath, ['--import', 'tsx', DRIVER, ws, marker], {
    name: 'xterm',
    cols: 200,
    rows: 30,
    cwd: process.cwd(),
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  let out = '';
  let asked = false;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the command did not finish on the terminal; it printed: ${out}`));
    }, 30_000);
    child.onData((data) => {
      out += data;
      if (!asked && out.includes('[y/N]')) {
        asked = true;
        child.write(typed);
      }
    });
    child.onExit(() => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

describe.skipIf(onWindows)('Spec 2104 C6: the question on a pseudo-terminal', () => {
  it('Enter keeps the default, No; y cuts over', async () => {
    const declined = join(dir, 'declined.json');
    const out = await onTerminal('\r', declined);
    expect(out).toContain(`This makes ${ws} on this Tower the live one. Codev does not stop the original on studio-mac; stop it there yourself. Continue? [y/N]`);
    expect(out).toContain('Not cut over: nothing changed.');
    expect(existsSync(declined)).toBe(false);

    const accepted = join(dir, 'accepted.json');
    const yes = await onTerminal('y\r', accepted);
    expect(yes).toContain('is now the live workspace on this Tower');
    expect(JSON.parse(readFileSync(accepted, 'utf8'))).toEqual({ workspacePath: ws });
  }, 60_000);
});
