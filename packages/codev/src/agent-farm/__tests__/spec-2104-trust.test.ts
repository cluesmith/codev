/**
 * Spec 2104 (plan phase 9, F2, owner's ruling T4): the trust offer.
 *
 * - The writer: yes sets only `hasTrustDialogAccepted`, atomically, keeping the mode and a link;
 *   a malformed file, a `projects` or an entry that is not an object, and a missing file are
 *   refused with nothing written; a file that changes under the write is not overwritten; a value
 *   that does not hold on read-back, and a read-back that fails, are reported.
 * - The listing: MCP server names from `.mcp.json`, hook events and commands from the two
 *   settings files, read at the time of asking; a file it cannot read is said so, never "none".
 * - The offer itself: off a terminal it is not asked and stays pending; on a terminal, No leaves
 *   the file byte-identical, yes writes; the answer is recorded, and a failed record is said.
 * - `afx workspace import` on a pseudo-terminal (node-pty) offers once and lists a server and a
 *   hook; off a terminal it makes no offer and `trust_answered_at` stays NULL.
 * - Deferred: `afx workspace start` off a terminal leaves it pending; on a pseudo-terminal it
 *   offers once, listing a hook added after import; a second start does not offer.
 * - Tower never makes it: no Tower module reaches the offer or the writer (Tower's activation
 *   answer, which only reports the pending offer, is covered in tower-routes.test.ts).
 *
 * Import runs only on macOS and Linux, so the command tests do not run on Windows.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { execFile } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import {
  formatTrustOffer, runTrustOffer, TRUST_QUESTION, trustOfferListing, writeTrustFlags, type TrustOfferIo,
} from '../lib/claude-trust.js';
import { loadNodePty } from '../../terminal/node-pty-loader.js';
import { craftArchive, type CraftEntry } from './helpers/workspace-archive-craft.js';

const onWindows = process.platform === 'win32';
const NOW = new Date('2026-12-08T01:15:00.000Z');

let root: string;
let home: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-trust-')));
  home = join(root, 'home');
  mkdirSync(home);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function stateFile(): string {
  return join(home, '.claude.json');
}

/** A target `.claude.json` with a canary in keys the write must not touch. */
function writeState(projects: Record<string, unknown> | undefined, mode = 0o600): Record<string, unknown> {
  const state: Record<string, unknown> = { numStartups: 7, userID: 'canary-user-id', oauthAccount: { emailAddress: 'canary@example.invalid' } };
  if (projects !== undefined) state.projects = projects;
  writeFileSync(stateFile(), `${JSON.stringify(state, null, 2)}\n`, { mode });
  chmodSync(stateFile(), mode);
  return state;
}

function readState(): Record<string, unknown> {
  return JSON.parse(readFileSync(stateFile(), 'utf8')) as Record<string, unknown>;
}

/** No temporary file of the write is left in `dir`. */
function expectNoTempFiles(dir: string): void {
  expect(readdirSync(dir).filter((name) => name.includes('codev-trust'))).toEqual([]);
}

// ============================================================================
// The writer
// ============================================================================

describe('Spec 2104 F2: writeTrustFlags', () => {
  it('sets only hasTrustDialogAccepted for the paths, where absent or false, and keeps the mode', () => {
    const before = writeState({
      '/w/false': { hasTrustDialogAccepted: false, allowedTools: ['Bash'] },
      '/w/yes': { hasTrustDialogAccepted: true },
      '/other': { hasTrustDialogAccepted: false },
    });
    const result = writeTrustFlags(home, ['/w/absent', '/w/false', '/w/yes']);
    expect(result).toEqual({ ok: true, changed: ['/w/absent', '/w/false'], alreadyTrusted: ['/w/yes'], notHeld: [], readBackFailed: null });
    expect(readState()).toEqual({
      ...before,
      projects: {
        '/w/false': { hasTrustDialogAccepted: true, allowedTools: ['Bash'] },
        '/w/yes': { hasTrustDialogAccepted: true },
        '/other': { hasTrustDialogAccepted: false },
        '/w/absent': { hasTrustDialogAccepted: true },
      },
    });
    // Windows has no POSIX modes to keep.
    if (!onWindows) expect(statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect(readFileSync(stateFile(), 'utf8')).toMatch(/^\{\n {2}"numStartups": 7,\n[\s\S]*\}\n$/);
    expectNoTempFiles(home);
  });

  it('adds projects to a file that has none yet', () => {
    const before = writeState(undefined);
    expect(writeTrustFlags(home, ['/w'])).toMatchObject({ ok: true, changed: ['/w'], notHeld: [] });
    expect(readState()).toEqual({ ...before, projects: { '/w': { hasTrustDialogAccepted: true } } });
  });

  it('writes nothing when every path is trusted already: the file stays byte-identical', () => {
    writeState({ '/w': { hasTrustDialogAccepted: true } });
    const bytes = readFileSync(stateFile());
    const mtime = statSync(stateFile()).mtimeMs;
    expect(writeTrustFlags(home, ['/w'])).toEqual({ ok: true, changed: [], alreadyTrusted: ['/w'], notHeld: [], readBackFailed: null });
    expect(readFileSync(stateFile()).equals(bytes)).toBe(true);
    expect(statSync(stateFile()).mtimeMs).toBe(mtime);
  });

  it('writes through a link to the file, and the link stays a link', () => {
    const real = join(root, 'dotfiles', 'claude.json');
    write(real, '{"projects":{}}');
    symlinkSync(real, stateFile());
    expect(writeTrustFlags(home, ['/w'])).toMatchObject({ ok: true, changed: ['/w'] });
    expect(lstatSync(stateFile()).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ projects: { '/w': { hasTrustDialogAccepted: true } } });
    expectNoTempFiles(dirname(real));
  });

  const refusals: Array<[string, string, (file: string) => string]> = [
    ['a file that is not valid JSON', '{ "projects": ', (f) => `${f} is not valid JSON`],
    ['a file that is not a JSON object', '[]', (f) => `${f} does not hold a JSON object`],
    ['a projects that is not an object', '{"projects":[]}', (f) => `${f} has a "projects" value that is not an object`],
    ['an entry for the path that is not an object', '{"projects":{"/w":"yes"}}', (f) => `${f} has an entry for /w that is not an object`],
  ];
  for (const [what, content, reason] of refusals) {
    it(`refuses ${what}, writing nothing`, () => {
      write(stateFile(), content);
      expect(writeTrustFlags(home, ['/w'])).toEqual({ ok: false, reason: reason(stateFile()) });
      expect(readFileSync(stateFile(), 'utf8')).toBe(content);
      expectNoTempFiles(home);
    });
  }

  it('refuses a missing file, creating none', () => {
    expect(writeTrustFlags(home, ['/w'])).toEqual({ ok: false, reason: `${stateFile()} does not exist (Claude Code had not run under that home)` });
    expect(existsSync(stateFile())).toBe(false);
  });

  it.skipIf(onWindows || process.getuid?.() === 0)('refuses, writing nothing, when the folder cannot be written', () => {
    writeState({});
    chmodSync(home, 0o500);
    try {
      expect(writeTrustFlags(home, ['/w'])).toEqual({ ok: false, reason: `${stateFile()} could not be written (EACCES)` });
    } finally {
      chmodSync(home, 0o700);
    }
    expect(readState().projects).toEqual({});
  });

  it('does not overwrite a file that changed after it was read: it starts over from the new content', () => {
    writeState({});
    const result = writeTrustFlags(home, ['/w'], {
      beforeReplace: (attempt) => {
        // As Claude Code might, between the read and the rename: a key the write must keep.
        if (attempt === 1) writeFileSync(stateFile(), JSON.stringify({ ...readState(), addedMeanwhile: true }, null, 2));
      },
    });
    expect(result).toMatchObject({ ok: true, changed: ['/w'], notHeld: [] });
    expect(readState()).toMatchObject({ addedMeanwhile: true, projects: { '/w': { hasTrustDialogAccepted: true } } });
    expectNoTempFiles(home);
  });

  it('gives up, writing nothing, on a file that keeps changing', () => {
    writeState({});
    let n = 0;
    const result = writeTrustFlags(home, ['/w'], {
      beforeReplace: () => writeFileSync(stateFile(), JSON.stringify({ projects: {}, rewrite: ++n })),
    });
    expect(result).toEqual({
      ok: false,
      reason: `${stateFile()} kept changing while it was being written (a running Claude Code may be rewriting it); nothing was written`,
    });
    expect(readState()).toEqual({ projects: {}, rewrite: 3 });
    expectNoTempFiles(home);
  });

  it('reports a path whose value did not hold on read-back (a concurrent rewrite)', () => {
    writeState({});
    const result = writeTrustFlags(home, ['/w', '/w/.builders/b'], {
      afterRename: () => {
        const state = readState();
        (state.projects as Record<string, unknown>)['/w'] = { hasTrustDialogAccepted: false };
        writeFileSync(stateFile(), JSON.stringify(state));
      },
    });
    expect(result).toEqual({ ok: true, changed: ['/w', '/w/.builders/b'], alreadyTrusted: [], notHeld: ['/w'], readBackFailed: null });
  });

  it('reports every path when the file cannot be read back', () => {
    writeState({});
    const result = writeTrustFlags(home, ['/w'], { afterRename: () => writeFileSync(stateFile(), 'garbage') });
    expect(result).toEqual({ ok: true, changed: ['/w'], alreadyTrusted: [], notHeld: ['/w'], readBackFailed: `${stateFile()} is not valid JSON` });
  });
});

// ============================================================================
// The listing
// ============================================================================

describe('Spec 2104 F2: what trusting a folder lets run there', () => {
  it('lists the MCP server names and each hook event with its command, from both settings files', () => {
    const ws = join(root, 'ws');
    write(join(ws, '.mcp.json'), JSON.stringify({ mcpServers: { 'repo-tools': { command: 'node' }, 'db-query': { url: 'http://x' } } }));
    write(join(ws, '.claude', 'settings.json'), JSON.stringify({
      permissions: { allow: [] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/guard.sh' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }, { type: 'prompt', prompt: 'p' }] }],
      },
    }));
    write(join(ws, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'echo hi' }] }] } }));

    expect(formatTrustOffer(trustOfferListing([ws]))).toEqual([
      "The source's Claude Code had trusted these folders. Trusting a folder lets what its own files configure run there; read from this machine now:",
      `  ${ws}`,
      '    MCP servers (.mcp.json): repo-tools, db-query',
      '    Hooks (.claude/settings.json):',
      '      PreToolUse [Bash]: ./scripts/guard.sh',
      '      Stop: say done',
      '      Stop: (a prompt hook)',
      '    Hooks (.claude/settings.local.json):',
      '      SessionStart: echo hi',
    ]);
  });

  it('says none, or no such file, and that nothing is at a missing path', () => {
    const ws = join(root, 'ws');
    write(join(ws, '.mcp.json'), '{}');
    write(join(ws, '.claude', 'settings.json'), '{"model":"x"}');
    expect(formatTrustOffer(trustOfferListing([ws, join(root, 'gone')])).slice(1)).toEqual([
      `  ${ws}`,
      '    MCP servers (.mcp.json): none',
      '    Hooks (.claude/settings.json): none',
      '    Hooks (.claude/settings.local.json): none (no such file)',
      `  ${join(root, 'gone')}`,
      '    nothing is at this path on this machine',
    ]);
  });

  it('a file it cannot read, or in a shape it does not read, is said so and never shown as none', () => {
    const ws = join(root, 'ws');
    write(join(ws, '.mcp.json'), '{ not json');
    write(join(ws, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: { hooks: [] } } }));
    write(join(ws, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command' }] }] } }));
    expect(formatTrustOffer(trustOfferListing([ws])).slice(2)).toEqual([
      '    MCP servers (.mcp.json): not read, it is not valid JSON; look at the file before you answer',
      '    Hooks (.claude/settings.json): not read, hooks.PreToolUse is not in the shape Codev reads; look at the file before you answer',
      '    Hooks (.claude/settings.local.json): not read, a hooks.Stop command hook is not in the shape Codev reads; look at the file before you answer',
    ]);
  });

  it('reads the files when asked, not before', () => {
    const ws = join(root, 'ws');
    mkdirSync(ws);
    expect(trustOfferListing([ws])[0].hooks[0].read).toEqual({ state: 'absent' });
    write(join(ws, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'late' }] }] } }));
    expect(trustOfferListing([ws])[0].hooks[0].read).toEqual({ state: 'read', items: [{ event: 'Stop', matcher: null, command: 'late' }] });
  });
});

// ============================================================================
// The offer
// ============================================================================

describe('Spec 2104 F2: runTrustOffer', () => {
  let printed: string[];
  let asked: string[];
  let recorded: string[];

  beforeEach(() => {
    printed = [];
    asked = [];
    recorded = [];
  });

  function io(answer: string | (() => string), interactive = true): TrustOfferIo {
    return {
      interactive,
      ask: async (question) => {
        asked.push(question);
        return typeof answer === 'string' ? answer : answer();
      },
      print: (line) => printed.push(line),
    };
  }

  const record = async (at: string) => {
    recorded.push(at);
  };
  const now = () => NOW;

  it('off a terminal: not asked, nothing written or recorded, and it says the offer is kept', async () => {
    writeState({});
    const bytes = readFileSync(stateFile());
    const outcome = await runTrustOffer({ home, paths: ['/w'], io: io('y', false), record, now });
    expect(outcome).toEqual({ kind: 'pending', reason: 'it is made only in your terminal, and stdin and stdout here are not both one' });
    expect(asked).toEqual([]);
    expect(recorded).toEqual([]);
    expect(readFileSync(stateFile()).equals(bytes)).toBe(true);
    expect(printed).toEqual(["Trust: the offer to re-apply the source's Claude Code trust decisions for /w is kept for the next "
      + '`afx workspace start` of this workspace, run in your terminal (it is made only in your terminal, and stdin and stdout here are not both one).']);
  });

  it('on a terminal with no .claude.json yet (Claude Code never ran here): not asked, kept, and says why', async () => {
    const outcome = await runTrustOffer({ home, paths: ['/w'], io: io('y'), record, now });
    expect(outcome).toEqual({ kind: 'pending', reason: `${stateFile()} does not exist (Claude Code had not run under that home)` });
    expect(asked).toEqual([]);
    expect(existsSync(stateFile())).toBe(false);
  });

  it('on a terminal with a malformed .claude.json: not asked, not written, kept, and says so', async () => {
    write(stateFile(), '{ broken');
    const outcome = await runTrustOffer({ home, paths: ['/w'], io: io('y'), record, now });
    expect(outcome).toEqual({ kind: 'pending', reason: `${stateFile()} is not valid JSON` });
    expect(asked).toEqual([]);
    expect(readFileSync(stateFile(), 'utf8')).toBe('{ broken');
    expect(printed[0]).toContain(`(${stateFile()} is not valid JSON)`);
  });

  it('No (the default, Enter): the file stays byte-identical, and the answer is recorded', async () => {
    writeState({ '/w': { hasTrustDialogAccepted: false } });
    const bytes = readFileSync(stateFile());
    const outcome = await runTrustOffer({ home, paths: ['/w'], io: io(''), record, now });
    expect(outcome).toEqual({ kind: 'declined', recordFailed: null });
    expect(asked).toEqual([TRUST_QUESTION]);
    expect(TRUST_QUESTION).toBe('Re-apply these Claude Code trust decisions on this machine? [y/N] ');
    expect(readFileSync(stateFile()).equals(bytes)).toBe(true);
    expect(recorded).toEqual([NOW.toISOString()]);
    expect(printed.at(-1)).toBe("Trust: not re-applied. Claude Code will ask about each folder in the agent's terminal.");
  });

  it('yes: writes, says what it wrote, and records the answer after the write', async () => {
    writeState({ '/w/b': { hasTrustDialogAccepted: true } });
    let writtenWhenRecorded: unknown;
    const outcome = await runTrustOffer({
      home, paths: ['/w', '/w/b'], io: io('Yes'), now,
      record: async (at) => {
        writtenWhenRecorded = readState().projects;
        recorded.push(at);
      },
    });
    expect(outcome).toMatchObject({ kind: 'applied', write: { changed: ['/w'], alreadyTrusted: ['/w/b'] }, recordFailed: null });
    expect(writtenWhenRecorded).toEqual({ '/w/b': { hasTrustDialogAccepted: true }, '/w': { hasTrustDialogAccepted: true } });
    expect(printed.slice(-2)).toEqual([
      `Trust: re-applied in ${stateFile()} for /w.`,
      'Trust: already trusted here, left as it was: /w/b.',
    ]);
  });

  it('yes, but the file turned malformed before the write: nothing written, said, and the answer recorded', async () => {
    writeState({});
    const outcome = await runTrustOffer({
      home, paths: ['/w'], record, now,
      io: io(() => {
        writeFileSync(stateFile(), '{ broken');
        return 'y';
      }),
    });
    expect(outcome).toEqual({ kind: 'not-written', reason: `${stateFile()} is not valid JSON`, recordFailed: null });
    expect(readFileSync(stateFile(), 'utf8')).toBe('{ broken');
    expect(printed.at(-1)).toBe(`Trust: not re-applied: ${stateFile()} is not valid JSON. Nothing was written; Claude Code will ask about each folder in the agent's terminal.`);
    expect(recorded).toHaveLength(1);
  });

  it('yes, and a value did not hold on read-back: names the path', async () => {
    writeState({});
    await runTrustOffer({
      home, paths: ['/w'], io: io('y'), record, now,
      seams: { afterRename: () => writeFileSync(stateFile(), '{"projects":{}}') },
    });
    expect(printed.at(-1)).toBe(`Trust: did not hold when ${stateFile()} was read back, so Claude Code will ask about it: /w `
      + '(a running Claude Code may have rewritten the file).');
  });

  it('an answer Tower did not record is said, with when it is offered again', async () => {
    writeState({});
    const outcome = await runTrustOffer({
      home, paths: ['/w'], io: io('n'), now,
      record: async () => {
        throw new Error('Tower did not answer (ECONNREFUSED)');
      },
    });
    expect(outcome).toEqual({ kind: 'declined', recordFailed: 'Tower did not answer (ECONNREFUSED)' });
    expect(printed.at(-1)).toBe('Trust: the answer could not be recorded (Tower did not answer (ECONNREFUSED)); '
      + 'the offer will be made again at the next `afx workspace start`.');
  });
});

// ============================================================================
// The commands, on a pseudo-terminal and off one
// ============================================================================

const DRIVER = fileURLToPath(new URL('./helpers/trust-offer-driver.ts', import.meta.url));

describe.skipIf(onWindows)('Spec 2104 F2: the offer at afx workspace import and afx workspace start', () => {
  let ws: string;
  let wt: string;
  let archive: string;
  let dbPath: string;

  beforeEach(async () => {
    ws = join(root, 'work', 'myrepo');
    wt = join(ws, '.builders', 'spir-7');
    archive = join(root, 'myrepo.codev-workspace.tar.gz');
    dbPath = join(root, 'global.db');
    const db = new Database(dbPath);
    db.exec(GLOBAL_SCHEMA);
    db.close();

    const entries: CraftEntry[] = [
      { name: 'workspace/codev/README.md', body: '# codev\n' },
      { name: 'workspace/.mcp.json', body: JSON.stringify({ mcpServers: { 'repo-tools': { command: 'node', args: ['tools.js'] } } }) },
      {
        name: 'workspace/.claude/settings.json',
        body: JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/guard.sh' }] }],
            // An escape sequence in a command is shown escaped, never sent to the terminal.
            PostToolUse: [{ hooks: [{ type: 'command', command: 'printf "\u001b[2J"' }] }],
          },
        }),
      },
      { name: 'workspace/.builders/spir-7/.git', body: 'gitdir: ../../.git/worktrees/spir-7\n' },
      { name: 'workspace/.builders/spir-7/.claude/settings.local.json', body: JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo builder-hook' }] }] } }) },
    ];
    await craftArchive(archive, entries, {
      fields: {
        codevVersion: '4.0.0-test', exportedAt: NOW.toISOString(), platform: 'linux', workspacePath: ws, workspaceName: 'myrepo',
        source: { towerId: null, towerSlug: null, hostname: 'source-host' }, harnessVersions: { claude: null }, includesEnv: false,
        trust: [{ harness: 'claude', path: ws, trusted: true }, { harness: 'claude', path: wt, trusted: true }], trustNotRead: null,
        excluded: { credentialFiles: [], envFiles: [], folders: [], special: [] }, conversations: [], agents: [],
      },
      rows: { known_workspaces: { workspace_path: ws, name: 'myrepo', address_name: null }, architect: [], builders: [], cron_tasks: [] },
    });
  });

  function config(mode: 'import' | 'start'): string {
    const file = join(root, `driver-${mode}.json`);
    writeFileSync(file, JSON.stringify({ mode, archive, workspace: ws, home, db: dbPath }));
    return file;
  }

  /** The command on a pseudo-terminal: types `typed` at each question; returns what it printed and how many questions it asked. */
  function onTerminal(mode: 'import' | 'start', typed: string): Promise<{ out: string; questions: number; exitCode: number }> {
    const pty = loadNodePty();
    const child = pty.spawn(process.execPath, ['--import', 'tsx', DRIVER, config(mode)], {
      name: 'xterm', cols: 400, rows: 50, cwd: process.cwd(), env: { ...process.env, FORCE_COLOR: '0' },
    });
    let out = '';
    let questions = 0;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`the command did not finish on the terminal; it printed: ${out}`));
      }, 45_000);
      child.onData((data) => {
        out += data;
        const seen = out.split('[y/N]').length - 1;
        while (questions < seen) {
          questions++;
          child.write(typed);
        }
      });
      child.onExit(({ exitCode }) => {
        clearTimeout(timer);
        resolve({ out, questions, exitCode });
      });
    });
  }

  /** The command off a terminal (stdin and stdout are pipes). */
  function offTerminal(mode: 'import' | 'start'): Promise<{ out: string; exitCode: number }> {
    return new Promise((resolve) => {
      execFile(process.execPath, ['--import', 'tsx', DRIVER, config(mode)], {
        cwd: process.cwd(), env: { ...process.env, FORCE_COLOR: '0' }, timeout: 45_000,
      }, (err, stdout, stderr) => {
        resolve({ out: `${stdout}${stderr}`, exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0 });
      });
    });
  }

  function trustRecord(): { trust_offer: string | null; trust_answered_at: string | null } {
    const db = new Database(dbPath, { readonly: true });
    try {
      return db.prepare('SELECT trust_offer, trust_answered_at FROM workspace_imports WHERE workspace_path = ?').get(ws) as {
        trust_offer: string | null; trust_answered_at: string | null;
      };
    } finally {
      db.close();
    }
  }

  // eslint-disable-next-line no-control-regex
  const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

  it('import on a terminal offers once, listing the server and the hooks; No leaves .claude.json byte-identical', async () => {
    writeState({ [wt]: { hasTrustDialogAccepted: false } });
    const bytes = readFileSync(stateFile());
    const { out, questions, exitCode } = await onTerminal('import', '\r');
    const text = plain(out);
    expect(exitCode).toBe(0);
    expect(questions).toBe(1);
    expect(text).toContain(`  ${ws}\n    MCP servers (.mcp.json): repo-tools\n    Hooks (.claude/settings.json):\n      PreToolUse [Bash]: ./scripts/guard.sh\n`);
    expect(text).toContain('      PostToolUse: printf "\\u001b[2J"');
    expect(out).not.toContain('\u001b[2J');
    expect(text).toContain(`  ${wt}\n    MCP servers (.mcp.json): none (no such file)\n`);
    expect(text).toContain('      SessionStart: echo builder-hook');
    expect(text).toContain('Re-apply these Claude Code trust decisions on this machine? [y/N]');
    expect(text).toContain("Trust: not re-applied. Claude Code will ask about each folder in the agent's terminal.");
    expect(readFileSync(stateFile()).equals(bytes)).toBe(true);
    expect(trustRecord()).toMatchObject({ trust_offer: JSON.stringify([ws, wt]) });
    expect(trustRecord().trust_answered_at).not.toBeNull();
  }, 60_000);

  it('import on a terminal: yes changes only those keys, keeping the mode; the first-run screens then name no folder-trust question', async () => {
    const before = writeState({ [wt]: { hasTrustDialogAccepted: false, allowedTools: ['Read'] } });
    const { out, questions, exitCode } = await onTerminal('import', 'y\r');
    const text = plain(out);
    expect(exitCode).toBe(0);
    expect(questions).toBe(1);
    expect(text).toContain(`Trust: re-applied in ${stateFile()} for ${ws}, ${wt}.`);
    expect(readState()).toEqual({
      ...before,
      projects: { [wt]: { hasTrustDialogAccepted: true, allowedTools: ['Read'] }, [ws]: { hasTrustDialogAccepted: true } },
    });
    expect(statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect(text).not.toContain('the folder-trust question for');
    expect(trustRecord().trust_answered_at).not.toBeNull();
  }, 60_000);

  it('import on a terminal with a malformed .claude.json: not asked, not written, kept, and the output says so', async () => {
    write(stateFile(), '{ broken');
    const { out, questions, exitCode } = await onTerminal('import', 'y\r');
    expect(exitCode).toBe(0);
    expect(questions).toBe(0);
    expect(plain(out)).toContain(`kept for the next \`afx workspace start\` of this workspace, run in your terminal (${stateFile()} is not valid JSON).`);
    expect(readFileSync(stateFile(), 'utf8')).toBe('{ broken');
    expect(trustRecord().trust_answered_at).toBeNull();
  }, 60_000);

  it('import off a terminal makes no offer: the offer stays pending, trust_answered_at NULL, .claude.json untouched', async () => {
    writeState({});
    const bytes = readFileSync(stateFile());
    const { out, exitCode } = await offTerminal('import');
    expect(exitCode).toBe(0);
    expect(out).not.toContain('[y/N]');
    expect(out).toContain(`Trust: the offer to re-apply the source's Claude Code trust decisions for ${ws}, ${wt} is kept for the next `
      + '`afx workspace start` of this workspace, run in your terminal (it is made only in your terminal, and stdin and stdout here are not both one).');
    expect(trustRecord()).toEqual({ trust_offer: JSON.stringify([ws, wt]), trust_answered_at: null });
    expect(readFileSync(stateFile()).equals(bytes)).toBe(true);
  }, 60_000);

  it('deferred: kept at import on a fresh machine; start off a terminal keeps it; start on a terminal offers once with a hook added after import; never again', async () => {
    // A fresh machine: Claude Code has never run, so there is no .claude.json to write.
    const imported = await onTerminal('import', 'y\r');
    expect(imported.exitCode).toBe(0);
    expect(imported.questions).toBe(0);
    expect(plain(imported.out)).toContain(`(${stateFile()} does not exist (Claude Code had not run under that home)).`);
    expect(trustRecord().trust_answered_at).toBeNull();

    const offStart = await offTerminal('start');
    expect(offStart.exitCode).toBe(0);
    expect(offStart.out).not.toContain('[y/N]');
    expect(offStart.out).toContain('is kept for the next `afx workspace start` of this workspace, run in your terminal (it is made only in your terminal');
    expect(trustRecord().trust_answered_at).toBeNull();

    // The person signs Claude Code in (it writes .claude.json), and a hook is added to the workspace.
    const before = writeState(undefined);
    write(join(ws, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: './added-after-import.sh' }] }] } }));

    const first = await onTerminal('start', 'y\r');
    const text = plain(first.out);
    expect(first.exitCode).toBe(0);
    expect(first.questions).toBe(1);
    expect(text).toContain('    Hooks (.claude/settings.local.json):\n      Stop: ./added-after-import.sh\n');
    expect(text).toContain(`Trust: re-applied in ${stateFile()} for ${ws}, ${wt}.`);
    expect(readState()).toEqual({ ...before, projects: { [ws]: { hasTrustDialogAccepted: true }, [wt]: { hasTrustDialogAccepted: true } } });
    expect(trustRecord().trust_answered_at).not.toBeNull();

    const again = await onTerminal('start', 'y\r');
    expect(again.exitCode).toBe(0);
    expect(again.questions).toBe(0);
    expect(plain(again.out)).not.toContain('Trust:');
  }, 180_000);
});

// ============================================================================
// Tower never makes the offer
// ============================================================================

describe('Spec 2104 F2: Tower never makes the offer', () => {
  it('no Tower module imports the offer, the writer or the terminal question', () => {
    const serversDir = fileURLToPath(new URL('../servers/', import.meta.url));
    const reaching: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && /from '[^']*(claude-trust|terminal-question|commands\/start)\.js'/.test(readFileSync(p, 'utf8'))) {
          reaching.push(relative(serversDir, p));
        }
      }
    };
    walk(serversDir);
    expect(reaching).toEqual([]);
  });
});
