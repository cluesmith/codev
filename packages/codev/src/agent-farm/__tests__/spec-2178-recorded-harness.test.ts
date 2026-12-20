/**
 * Spec 2178 (R5): two more readers of an agent's screen judge an architect by the harness its launch
 * record names, when the command it runs (here a wrapper script) names none:
 *
 * - whether Tower has found no input box on its screen for a while (Issue #2214);
 * - who else shows the dialog a starving builder's mail waits at (Issue #2146).
 *
 * In process: the real registry, gate and drainer over a stand-in session, as
 * `bugfix-2214-no-input-box.test.ts` has it. The workspace's config names a harness with no screen
 * Tower knows, so a reader that asks config instead of the record finds nothing. The routes' readers
 * are in `tower-routes.test.ts`, and delivery's own in `spec-2178-mail-tier.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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

vi.mock('../servers/tower-terminals.js', async (importActual) => ({
  ...(await importActual<typeof import('../servers/tower-terminals.js')>()),
  getTerminalManager: () => holder.manager,
}));

import { NO_INPUT_BOX_SCREEN } from '@cluesmith/codev-sdk/hold-verdict';
import { getMailboxDrainer, makeDeliveryPorts, noInputBoxFor, stopMailboxDrainer } from '../servers/mailbox-wiring.js';
import { LIVENESS_MIN_MS } from '../servers/mailbox-delivery.js';
import { liveArchitects } from '../servers/live-agents.js';
import { getWorkspaceTerminals } from '../servers/tower-terminals.js';
import { setArchitectByName, upsertBuilder } from '../state.js';
import * as mailbox from '../db/mailbox.js';
import { getGlobalDb } from '../db/index.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';

const COLS = 98;
const ROWS = 46;
const WRAPPER = '/opt/agents/start-agent.sh';

/** The surface of a shellper client that attaching a session touches. */
class FakeShellper extends EventEmitter {
  connected = true;
  welcomeCols = COLS;
  welcomeRows = ROWS;
  lastDataAt = 0;
  write(): boolean { return true; }
  resize(): boolean { return true; }
  disconnect(): void { this.connected = false; }
}

describe('an architect on a profile that starts through a wrapper (Spec 2178)', () => {
  let tmp: string;
  let WS: string;
  let manager: TerminalManager;

  beforeEach(() => {
    db?.close();
    db = null;
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-readers-')));
    fs.mkdirSync(path.join(tmp, 'ws', '.codev'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'ws', '.codev', 'config.json'), JSON.stringify({ shell: { architectHarness: 'opencode' } }));
    WS = normalizeWorkspacePath(path.join(tmp, 'ws'));
    manager = new TerminalManager({ workspaceRoot: tmp, diskLogEnabled: false });
    holder.manager = manager;
    getWorkspaceTerminals().set(WS, { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    stopMailboxDrainer();
    getWorkspaceTerminals().delete(WS);
    manager.shutdown();
    db?.close();
    db = null;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** A live architect run through the wrapper, showing `screen`; recorded on `harness` when given. */
  async function architect(name: string, screen: string, harness?: string): Promise<string> {
    setArchitectByName(WS, name, {
      name, cmd: 'x', startedAt: '2026-12-11T09:00:00.000Z',
      ...(harness ? { launch: { profile: 'work', command: [WRAPPER], harness } } : {}),
    });
    const info = manager.createSessionRaw({ label: name, cwd: WS, command: WRAPPER, args: [] });
    const session = manager.getSession(info.id)!;
    session.attachShellper(new FakeShellper() as unknown as IShellperClient, Buffer.from(screen), 4242);
    await session.gateScreen!.read();
    getWorkspaceTerminals().get(WS)!.architects.set(name, info.id);
    return info.id;
  }

  const served = (name: string) =>
    liveArchitects(getWorkspaceTerminals().get(WS)!, manager, WS).find((a) => a.name === name)!.agentState;

  it('is said to show no input box once its mail has been held at such a screen for a while', async () => {
    const panel = '\x1b[H\x1b[2J6 tasks\r\n\x1b[1mesc close · ↑↓ move\x1b[22m';
    await architect('review', panel, 'agy');
    await architect('unrecorded', panel);
    // Only this test's passes run: the backstop timer is made on a fake clock that never advances.
    vi.useFakeTimers({ toFake: ['setInterval'] });
    getMailboxDrainer().start(makeDeliveryPorts(() => {}), getGlobalDb());
    vi.useRealTimers();
    const held = (toAgent: string) => mailbox.enqueue(getGlobalDb(), {
      workspacePath: WS, toAgent, body: 'hello', formattedMessage: 'hello', fromAgent: 'main', fromWorkspace: WS,
    }).id;
    const ids = { review: held('review'), unrecorded: held('unrecorded') };

    // Issue #2505: "for a while" is ten passes AND `LIVENESS_MIN_MS`, so the clock moves on before each round.
    let offset = 0;
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const round = async () => {
      offset += Math.ceil(LIVENESS_MIN_MS / 9);
      for (const agent of ['review', 'unrecorded']) await getMailboxDrainer().scheduleDrain(WS, agent);
    };
    for (let i = 0; i < 9; i++) await round();
    expect(noInputBoxFor(WS, 'review')).toBe(false);
    await round();

    // Delivery reads it as the recorded harness, and so does this.
    expect(mailbox.getById(getGlobalDb(), ids.review)).toMatchObject({ status: 'held', reason: 'busy', detail: 'no-composer-marker' });
    expect(noInputBoxFor(WS, 'review')).toBe(true);
    expect(served('review')).toMatchObject({ state: 'needs-input', needsInput: { screen: NO_INPUT_BOX_SCREEN } });

    // With no record, Tower knows no screen for what config names, so it says nothing about it.
    expect(mailbox.getById(getGlobalDb(), ids.unrecorded)).toMatchObject({ status: 'held', reason: 'no-profile' });
    expect(noInputBoxFor(WS, 'unrecorded')).toBe(false);
    expect(served('unrecorded')?.needsInput).toBeUndefined();
    clock.mockRestore();
  }, 30_000);

  it("is named in a starving builder's notice as showing the same dialog", async () => {
    const dialog = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'dialogs', 'claude-account-dialog-98x46.txt'), 'utf8');
    await architect('review', dialog, 'claude');
    await architect('unrecorded', dialog);
    setArchitectByName(WS, 'main', { name: 'main', cmd: 'claude', startedAt: '2026-12-11T09:00:00.000Z' });
    upsertBuilder({
      id: 'spir-9', name: 'spir-9', status: 'implementing', phase: 'implement', worktree: path.join(WS, '.builders', 'spir-9'),
      branch: 'builder/spir-9', type: 'spec', spawnedByArchitect: 'main',
    });
    getWorkspaceTerminals().get(WS)!.architects.set('main', 'no-such-terminal');

    makeDeliveryPorts(() => {}).escalateHeldToOwner!({
      workspacePath: WS, toAgent: 'spir-9', reason: 'busy', detail: 'dialog:account', ageMs: 240_000, heldCount: 1, streak: 12,
    });

    const key = `${mailbox.NOTICE_SUPERSEDE_PREFIX}spir-9`;
    const notice = mailbox.listHeld(getGlobalDb(), WS).find((row) => row.supersede_key === key);
    expect(notice?.to_agent).toBe('main');
    expect(notice?.body).toContain("Others on this machine show it too: in this workspace, 'review':");
  });
});
