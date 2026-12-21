/**
 * Issue #1897, the surfaces around the re-read (see `bugfix-1897-reread-old-shellper.test.ts`):
 *
 *   (a) an architect's mail held on a screen Tower cannot verify was never noticed: the owner
 *       notice skipped every architect. It now goes to the workspace's front door, once per
 *       episode, through the gate, saying what a person can do; never for a person typing, never
 *       to the stuck architect itself;
 *   (b) a hold that lasts on a session process older than Issue #2234's fix is worded as that:
 *       Tower rebuilds its copy from the process's replay, and a new session process is the
 *       remedy only when that copy too shows no input box;
 *   (i) `afx machine` names the agents still on such a process, so a person can plan their restarts.
 *
 * In process: the real registry, mailbox and binding against an in-memory global.db, stand-in
 * sessions in a test-owned terminal manager, and synthetic screens.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { TerminalManager } from '../../terminal/pty-manager.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';

const holder = vi.hoisted(() => ({ manager: null as unknown }));
let db: Database.Database | null = null;

vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!db) {
      db = new Database(':memory:');
      db.exec(GLOBAL_SCHEMA);
    }
    return db;
  };
  return { getDb: ensure, getGlobalDb: ensure, closeDb: () => {}, closeGlobalDb: () => {} };
});

// The test's own terminal manager, so nothing reaches a real Tower's files.
vi.mock('../servers/tower-terminals.js', async (importActual) => ({
  ...(await importActual<typeof import('../servers/tower-terminals.js')>()),
  getTerminalManager: () => holder.manager,
}));

import {
  NEW_SESSION_PROCESS_REMEDY,
  NO_INPUT_BOX_WORDS,
  OLD_SESSION_PROCESS_WORDS,
  OPEN_PANEL_REMEDY,
  REDRAW_REMEDY,
} from '@cluesmith/codev-sdk/hold-verdict';
import {
  formatLivenessWarning,
  formatOwnerNoticeBody,
  makeDeliveryPorts,
  predatesOutputFixFor,
  stopMailboxDrainer,
} from '../servers/mailbox-wiring.js';
import { readMachineStatus, towerMachineStatusSources, type MachineStatusSources } from '../servers/machine-status.js';
import { renderMachineStatus } from '../commands/machine-render.js';
import { getWorkspaceTerminals } from '../servers/tower-terminals.js';
import { setArchitectByName } from '../state.js';
import * as mailbox from '../db/mailbox.js';
import { getGlobalDb } from '../db/index.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import type { TerminalEntry } from '../servers/tower-types.js';

describe('the words', () => {
  it('say what Tower does for an old session process, and give a new one as the remedy only for a normal input box', () => {
    expect(OLD_SESSION_PROCESS_WORDS).toMatch(/^Tower has found no input box in its terminal for a while\. /);
    expect(OLD_SESSION_PROCESS_WORDS).toContain("Its session process started before Tower's fix for lost output (Issue #2234)");
    expect(OLD_SESSION_PROCESS_WORDS).toContain("Tower rebuilds its copy of the screen from that process's own record of the output whenever the app has drawn, instead of asking for a redraw");
    expect(OLD_SESSION_PROCESS_WORDS).toContain(`Look at that terminal before pressing any key there: ${OPEN_PANEL_REMEDY}`);
    expect(OLD_SESSION_PROCESS_WORDS.endsWith(`if the app shows its normal input box, ${NEW_SESSION_PROCESS_REMEDY}`)).toBe(true);
    expect(NEW_SESSION_PROCESS_REMEDY).toContain('relaunching the app inside the same terminal keeps the old process');
    // Asking for a redraw is what cuts it again; and nothing that ends a turn.
    expect(OLD_SESSION_PROCESS_WORDS).not.toContain(REDRAW_REMEDY);
    expect(OLD_SESSION_PROCESS_WORDS).not.toMatch(/interrupt/);
  });

  const base = { workspacePath: '/ws/heron', reason: 'busy' as const, detail: 'no-composer-marker', ageMs: 240_000, heldCount: 2, streak: 40 };

  it('the owner notice: an old session process gets those words in place of the no-input-box ones', () => {
    const body = formatOwnerNoticeBody({ ...base, toAgent: 'bugfix-7', noInputBox: true, predatesOutputFix: true });
    expect(body).toContain(OLD_SESSION_PROCESS_WORDS);
    expect(body).not.toContain(NO_INPUT_BOX_WORDS);
    expect(body).not.toContain('afx interrupt');
    expect(formatOwnerNoticeBody({ ...base, toAgent: 'bugfix-7', noInputBox: true })).toContain(NO_INPUT_BOX_WORDS);
  });

  it('the owner notice about an architect names it as one, and never an interrupt', () => {
    const lasting = formatOwnerNoticeBody({ ...base, toAgent: 'scout', recipientKind: 'architect', noInputBox: true, predatesOutputFix: true });
    expect(lasting).toMatch(/^Message delivery is STUCK for architect 'scout' @ heron\. /);
    expect(lasting).toContain(OLD_SESSION_PROCESS_WORDS);

    const early = formatOwnerNoticeBody({ ...base, toAgent: 'scout', recipientKind: 'architect' });
    expect(early).toMatch(/^Message delivery is STUCK for architect 'scout' @ heron\. /);
    expect(early).toContain(`Tower finds no input box on its copy of that architect's screen, so the held messages do not deliver on their own. Remedy: ${REDRAW_REMEDY}.`);
    expect(early).not.toContain('afx interrupt');
    expect(formatOwnerNoticeBody({ ...base, toAgent: 'scout', recipientKind: 'architect', predatesOutputFix: true })).toContain(OLD_SESSION_PROCESS_WORDS);
  });

  it('the LIVENESS line: those words once no input box has been found for a while, and not before', () => {
    const info = { workspacePath: '/ws/heron', toAgent: 'scout', streak: 10, reason: 'busy' as const, detail: 'no-composer-marker' };
    const lasting = formatLivenessWarning({ ...info, noInputBox: true }, 0, true);
    expect(lasting.log).toBe(`[inbox] LIVENESS: scout @ heron held busy:no-composer-marker for 10 consecutive checks: ${OLD_SESSION_PROCESS_WORDS}`);
    expect(lasting.body).toContain(OLD_SESSION_PROCESS_WORDS);
    const early = formatLivenessWarning(info, 0, true);
    expect(early.log).not.toContain(OLD_SESSION_PROCESS_WORDS);
    expect(early.log).toContain('Tower could not verify its screen on 10 consecutive checks');
  });
});

/** The surface of a session process that attaching a session touches; `reportsGaps` false is one older than #2234. */
class StandInShellper extends EventEmitter {
  connected = true;
  welcomeCols = 80;
  welcomeRows = 24;
  lastDataAt = 0;
  writes: string[] = [];
  constructor(readonly reportsGaps: boolean) {
    super();
  }
  write(data: string | Buffer): boolean {
    this.writes.push(typeof data === 'string' ? data : data.toString('utf-8'));
    return true;
  }
  resize(): boolean {
    return true;
  }
  disconnect(): void {
    this.connected = false;
  }
  readReplay(): Promise<{ replay: Buffer; bytesAfter: number }> {
    return Promise.resolve({ replay: Buffer.alloc(0), bytesAfter: 0 });
  }
}

describe('Tower, with stand-in sessions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-1897-'));
  fs.mkdirSync(path.join(tmp, 'ws'));
  const WS = normalizeWorkspacePath(path.join(tmp, 'ws'));
  let manager: TerminalManager;
  const shellpers: StandInShellper[] = [];

  /** A live session for `agent` (an architect unless `builder`) on a session process of the given age. */
  function standIn(agent: string, old: boolean, kind: 'architect' | 'builder' = 'architect', command = 'agy', screen = 'transcript\r\n'): string {
    const info = manager.createSessionRaw({ label: agent, cwd: WS, command, args: [] });
    const shellper = new StandInShellper(!old);
    shellpers.push(shellper);
    manager.getSession(info.id)!.attachShellper(shellper as unknown as IShellperClient, Buffer.from(screen), 4242);
    const entry = getWorkspaceTerminals().get(WS) ?? { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() };
    (kind === 'architect' ? entry.architects : entry.builders).set(agent, info.id);
    getWorkspaceTerminals().set(WS, entry);
    return info.id;
  }

  /** The notice about `toAgent`'s held mail, as the real binding makes it; null when it made none. */
  function notice(toAgent: string, detail: string | null): { answered: boolean; rows: Array<{ to_agent: string; body: string }> } {
    const answered = makeDeliveryPorts(() => {}).escalateHeldToOwner!({
      workspacePath: WS, toAgent, reason: 'busy', detail, ageMs: 240_000, heldCount: 1, streak: 40,
    });
    const rows = getGlobalDb()
      .prepare('SELECT to_agent, body FROM mailbox WHERE supersede_key = ?')
      .all(`${mailbox.NOTICE_SUPERSEDE_PREFIX}${toAgent}`) as Array<{ to_agent: string; body: string }>;
    return { answered, rows };
  }

  beforeEach(() => {
    db?.close();
    db = null;
    manager = new TerminalManager({ workspaceRoot: tmp, diskLogEnabled: false });
    holder.manager = manager;
    setArchitectByName(WS, 'main', { name: 'main', cmd: 'claude', startedAt: '2026-01-01T00:00:00.000Z' });
    setArchitectByName(WS, 'scout', { name: 'scout', cmd: 'agy', startedAt: '2026-01-01T00:00:00.000Z' });
  });

  afterEach(() => {
    stopMailboxDrainer();
    getWorkspaceTerminals().delete(WS);
    manager.shutdown();
    shellpers.length = 0;
  });

  afterAll(() => {
    db?.close();
    db = null;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("(a) an architect's mail held on a screen Tower cannot verify is noticed to the front door, worded for an architect", () => {
    standIn('scout', false);
    // The held message the episode is about, held these four minutes.
    mailbox.enqueue(getGlobalDb(), { workspacePath: WS, toAgent: 'scout', body: 'status?', formattedMessage: 'status?' }, Date.now() - 240_000);
    const { answered, rows } = notice('scout', 'no-composer-marker');
    expect(answered).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0].to_agent).toBe('main');
    expect(rows[0].body).toMatch(/^Message delivery is STUCK for architect 'scout' @ ws\. /);
    expect(rows[0].body).toContain(REDRAW_REMEDY);
    expect(rows[0].body).not.toContain('afx interrupt');
    // Once per episode: asked again, it says the episode has its notice and adds none.
    expect(notice('scout', 'no-composer-marker')).toMatchObject({ answered: true, rows: [{ to_agent: 'main' }] });
  });

  it.each(['user-text', 'composer-redraw', null])('(a) nothing for an architect held %s: a person typing, or a hold that clears by itself', (detail) => {
    standIn('scout', false);
    expect(notice('scout', detail)).toEqual({ answered: false, rows: [] });
  });

  it("an architect at Claude Code's account dialog is noticed too: only a person clears it (Issue #2286)", async () => {
    const dialog = [
      '─'.repeat(60),
      '  This session belongs to another account',
      '  Started as    dana@example.org',
      '  Logged in as  robin@example.com',
      '  ❯ Exit Claude Code',
      '    Change login',
      '  enter to confirm · esc to exit',
      '',
      '  Background update waiting while this panel is open',
    ].join('\r\n');
    setArchitectByName(WS, 'scout', { name: 'scout', cmd: 'claude', startedAt: '2026-01-01T00:00:00.000Z' });
    const ids = [standIn('scout', false, 'architect', 'claude', dialog), standIn('bugfix-9', false, 'builder', 'claude', dialog)];
    for (const id of ids) await manager.getSession(id)!.gateScreen!.read();

    const { answered, rows } = notice('scout', 'dialog:account');
    expect(answered).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0].to_agent).toBe('main');
    expect(rows[0].body).toMatch(/^Message delivery is STUCK for architect 'scout' @ ws\. /);
    expect(rows[0].body).toContain('Esc ends the session, so no key may be sent to it');
    // The others at it: the builder, never the architect the notice is about.
    expect(rows[0].body).toContain("Others on this machine show it too: in this workspace, 'bugfix-9': the cause is machine-wide");
  });

  it('(a) nothing when the stuck architect is the front door itself: there is no one else to tell', () => {
    standIn('main', false);
    expect(notice('main', 'no-composer-marker')).toEqual({ answered: false, rows: [] });
  });

  it('(b) an agent on an old session process: the notice says so, and the flag is only for a screen Tower cannot verify', () => {
    standIn('scout', true);
    expect(predatesOutputFixFor(WS, 'scout', 'no-composer-marker')).toBe(true);
    expect(predatesOutputFixFor(WS, 'scout', 'user-text')).toBe(false);
    const { rows } = notice('scout', 'no-composer-marker');
    expect(rows[0].body).toContain(OLD_SESSION_PROCESS_WORDS);
    expect(shellpers[0].writes).toEqual([]); // no key to the app

    standIn('bugfix-9', false, 'builder');
    expect(predatesOutputFixFor(WS, 'bugfix-9', 'no-composer-marker')).toBe(false);
    expect(predatesOutputFixFor(WS, 'nobody', 'no-composer-marker')).toBe(false);
  });

  it('(i) afx machine names the agents still on an old session process, under their workspace', async () => {
    standIn('scout', true);
    standIn('main', false);
    standIn('bugfix-9', true, 'builder');
    const terminals: TerminalEntry[] = [
      { type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' },
      { type: 'architect', id: 'architect:scout', label: 'scout', url: '', active: true, architectName: 'scout' },
      { type: 'builder', id: 'bugfix-9', label: 'bugfix-9', url: '', active: true },
    ];
    const live = towerMachineStatusSources(() => null);
    const sources: MachineStatusSources = {
      ...live,
      loadavg: () => [1, 1, 1],
      availableMemory: async () => ({ bytes: 1024, basis: 'test' }),
      fleet: async () => ({ shellperPids: new Set(), fleetRssKb: 0, byWorkspaceKb: new Map() }),
      workspaces: async () => [{ workspacePath: WS, workspaceName: 'ws', running: true, terminals }],
      device: async () => 'dev',
      statfs: async () => ({ free: 1, total: 2 }),
      origin: async () => ({ url: null, reason: 'test' }) as never,
      decisions: async (paths) => paths.map(() => ({ hasFile: false, filePath: 'x', open: null, reason: null })),
      requestCounts: () => ({ waiting: 0, responding: 0 }),
      onIce: () => new Set(),
      builderOwners: () => new Map(),
      harnesses: () => [],
      machineManager: () => ({ state: 'stopped', harness: null, reason: null, readinessKnown: true, address: 'manager', since: null, terminalId: null }) as never,
    };
    const status = await readMachineStatus(sources);
    expect(status.workspaces[0].agents.map((a) => [a.name, a.predatesOutputFix])).toEqual([
      ['main', false], ['scout', true], ['bugfix-9', true],
    ]);
    const lines = renderMachineStatus(status);
    expect(lines).toContain(
      "    on a session process older than Tower's fix for lost output (Issue #2234): architect scout, builder bugfix-9 " +
        '(stop its terminal and start the agent again to move it to a new one)',
    );
  });
});
