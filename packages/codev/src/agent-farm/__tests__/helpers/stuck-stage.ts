/**
 * A stage for the Stuck tests (Spec 2294): workspaces of stand-in agents, each a real Tower session
 * fed recorded screens through a fake session process, with the real registry, gate, drainer, state
 * store and message store over a scratch folder. No Tower, no agent and no process runs.
 *
 * `Date` is the test's own clock ({@link StuckStage.at}); other timers are real, except the drainer's
 * interval, which never fires: a pass runs when a test asks for one.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type { AgentLifecycleEvent, ServedAgentState, StuckTerminal } from '@cluesmith/codev-types';
import type { IShellperClient } from '../../../terminal/shellper-client.js';
import { TerminalManager } from '../../../terminal/pty-manager.js';
import type { PtySession } from '../../../terminal/pty-session.js';
import * as mailbox from '../../db/mailbox.js';
import { LIVENESS_MIN_MS } from '../../servers/mailbox-delivery.js';
import { getGlobalDb } from '../../db/index.js';
import type { MailboxGateDetail, MailboxReason } from '../../db/types.js';
import { agentStateStore } from '../../servers/agent-state/store.js';
import { machineManagerAgentState, MACHINE_SCOPE_KEY } from '../../servers/agent-state/machine-scope.js';
import { applyLiveAgentFacts, liveArchitects, liveBuilderRoleIds } from '../../servers/live-agents.js';
import { setMachineManagerPresence } from '../../servers/machine-manager-presence.js';
import { getMailboxDrainer, makeDeliveryPorts, stopMailboxDrainer } from '../../servers/mailbox-wiring.js';
import { listWorkspaceBuilders, type HeldForgeFacts } from '../../servers/overview.js';
import { stuckTerminals, type StuckSources, type StuckTerminals } from '../../servers/stuck-terminals.js';
import { getWorkspaceTerminals } from '../../servers/tower-terminals.js';
import type { WorkspaceTerminals } from '../../servers/tower-types.js';
import { setArchitectByName, upsertBuilder } from '../../state.js';
import { normalizeWorkspacePath } from '../../utils/workspace-path.js';
import { fakes } from './stuck-fakes.js';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures');

/** A recorded screen: its raw bytes and the size it was taken at. */
export interface Screen {
  raw: string;
  cols: number;
  rows: number;
}

function recorded(file: string, cols: number, rows: number): Screen {
  return { raw: fs.readFileSync(path.join(FIXTURES, file), 'utf8'), cols, rows };
}

/** The render gate's, the dialogs' and the first-run screens' own recordings. */
export const SCREENS = {
  accountDialog: recorded('dialogs/claude-account-dialog-98x46.txt', 98, 46),
  accountDialogWithTrailingLine: recorded('dialogs/claude-account-dialog-trailing-line-168x103.txt', 168, 103),
  quotedDialog: recorded('dialogs/claude-account-dialog-quoted-168x83.negative.txt', 168, 83),
  folderTrust: recorded('first-run/claude-folder-trust-80x24.txt', 80, 24),
  signIn: recorded('first-run/claude-sign-in-80x24.txt', 80, 24),
  emptyBox: recorded('gate/claude-idle.clean.txt', 110, 32),
  draft: recorded('gate/claude-draft.busy.txt', 110, 32),
  picker: recorded('gate/claude-picker.busy.txt', 110, 32),
} satisfies Record<string, Screen>;

/** Ends a frame with the cursor shown, as Claude Code ends each one. */
export const WHOLE_FRAME = '\x1b[?25h';

/** Clears the screen, then draws `screen`. */
export const redrawn = (screen: Screen): string => `\x1b[H\x1b[2J${screen.raw}`;

/** The surface of a shellper client that attaching a session, resizing and writing to it touch. */
class FakeShellper extends EventEmitter {
  connected = true;
  writes: string[] = [];

  constructor(readonly welcomeCols: number, readonly welcomeRows: number, public lastDataAt: number) {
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
}

/** A stand-in agent's terminal. */
export class StandIn {
  constructor(readonly session: PtySession, readonly terminalId: string, readonly shellper: FakeShellper) {}

  /** Output arrives and is parsed. */
  async draw(bytes: string): Promise<void> {
    this.feed(bytes);
    await this.parsed();
  }

  /** The app redraws its whole screen as `screen`, at the size it was recorded, ending as `end` says. */
  async show(screen: Screen, end = ''): Promise<void> {
    if (this.session.info.cols !== screen.cols || this.session.info.rows !== screen.rows) this.session.resize(screen.cols, screen.rows);
    await this.draw(`${redrawn(screen)}${end}`);
  }

  /** Output arrives; nothing has parsed it yet. */
  feed(bytes: string): void {
    this.shellper.emit('data', Buffer.from(bytes));
  }

  async parsed(): Promise<void> {
    await this.session.gateScreen!.read();
  }
}

export interface StandInOptions {
  screen?: Screen;
  command?: string;
  /** When its last output was; the stage's clock by default. */
  drawnAt?: number;
  /** A builder's `status.yaml` lines after its id and protocol. */
  status?: string[];
}

export interface Held {
  reason?: MailboxReason;
  detail?: MailboxGateDetail | null;
  /** Epoch ms it was sent; the stage's clock by default. */
  at?: number;
  notBefore?: number;
  from?: string;
}

export const START = Date.parse('2026-12-01T09:00:00.000Z');

/** A builder's lines for a requested, undecided plan gate. */
export const AT_GATE = [
  'phase: plan',
  'gates:',
  '  plan-approval:',
  '    status: pending',
  "    requested_at: '2026-12-01T08:00:00.000Z'",
];

export class StuckStage {
  readonly dir = normalizeWorkspacePath(fs.mkdtempSync(path.join(os.tmpdir(), 'stuck-')));
  readonly manager: TerminalManager;
  readonly logs: string[] = [];
  readonly prStates = new Map<string, HeldForgeFacts['prStates']>();

  constructor() {
    fakes.dir = this.dir;
    fakes.liveness.clear();
    fakes.prepared.length = 0;
    fakes.workspaces.length = 0;
    fakes.terminalsRead.length = 0;
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'], now: START });
    this.manager = new TerminalManager({ workspaceRoot: this.dir, diskLogEnabled: false });
    fakes.manager = this.manager;
    getMailboxDrainer().start(makeDeliveryPorts((level, message) => this.logs.push(`${level} ${message}`)), getGlobalDb());
  }

  close(): void {
    stopMailboxDrainer();
    for (const { workspacePath: root } of fakes.workspaces) {
      getWorkspaceTerminals().delete(root);
      for (const held of agentStateStore.agents()) if (held.workspacePath === root) agentStateStore.drop(root, held.agentId);
    }
    setMachineManagerPresence(null);
    machineManagerAgentState().endRun();
    this.manager.shutdown();
    vi.useRealTimers();
    fakes.db?.close();
    fakes.db = null;
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  /** Set the clock to `ms` after the start. */
  at(ms: number): void {
    vi.setSystemTime(START + ms);
  }

  workspace(name: string, running = true): string {
    const root = path.join(this.dir, name);
    fs.mkdirSync(root, { recursive: true });
    fakes.workspaces.push({ workspacePath: root, workspaceName: name, running });
    getWorkspaceTerminals().set(root, { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() });
    return root;
  }

  entry(root: string): WorkspaceTerminals {
    return getWorkspaceTerminals().get(root)!;
  }

  async architect(root: string, name: string, options: StandInOptions = {}): Promise<StandIn> {
    const standIn = await this.terminal(root, name, options);
    this.entry(root).architects.set(name, standIn.terminalId);
    setArchitectByName(root, name, { name, cmd: options.command ?? 'claude', startedAt: new Date(START).toISOString() });
    return standIn;
  }

  /** An architect Tower has a record of and no session for: somebody to send a notice to. */
  absentArchitect(root: string, name: string): void {
    this.entry(root).architects.set(name, 'no-such-terminal');
    setArchitectByName(root, name, { name, cmd: 'claude', startedAt: new Date(START).toISOString() });
  }

  /** A builder named as Tower names one: `bugfix-7` on disk, `builder-bugfix-7` everywhere else. */
  async builder(root: string, dir: string, options: StandInOptions = {}): Promise<StandIn> {
    const standIn = await this.terminal(root, `builder-${dir}`, options);
    this.entry(root).builders.set(`builder-${dir}`, standIn.terminalId);
    this.builderOnDisk(root, dir, options.status);
    return standIn;
  }

  builderOnDisk(root: string, dir: string, status: string[] = ['phase: fix']): void {
    const id = `builder-${dir}`;
    const worktree = path.join(root, '.builders', dir);
    const number = dir.replace(/^\D+/, '');
    const project = path.join(worktree, 'codev', 'projects', `bugfix-${number}-x`);
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, 'status.yaml'), [`id: bugfix-${number}`, 'title: x', 'protocol: bugfix', ...status].join('\n'));
    upsertBuilder({
      id, name: id, status: 'implementing', phase: 'fix', worktree, branch: `builder/${dir}`, type: 'bugfix', spawnedByArchitect: 'main',
    });
  }

  async shell(root: string, name: string): Promise<StandIn> {
    const standIn = await this.terminal(root, name, { command: '/bin/zsh', screen: { raw: 'user@host ws % ', cols: 80, rows: 24 } });
    this.entry(root).shells.set(name, standIn.terminalId);
    return standIn;
  }

  async machineManager(options: StandInOptions = {}): Promise<StandIn> {
    const standIn = await this.terminal(this.dir, 'manager', options);
    setMachineManagerPresence({ terminalId: () => standIn.terminalId, state: () => ({ state: 'running', reason: null }) as never });
    machineManagerAgentState().beginRun(Date.now());
    return standIn;
  }

  private async terminal(cwd: string, label: string, options: StandInOptions): Promise<StandIn> {
    const screen = options.screen ?? SCREENS.emptyBox;
    const info = this.manager.createSessionRaw({ label, cwd, command: options.command ?? 'claude', args: [] });
    const session = this.manager.getSession(info.id)!;
    const shellper = new FakeShellper(screen.cols, screen.rows, options.drawnAt ?? Date.now());
    session.attachShellper(shellper as unknown as IShellperClient, Buffer.from(screen.raw), 4242);
    const standIn = new StandIn(session, info.id, shellper);
    await standIn.parsed();
    return standIn;
  }

  /** The agent's process has exited, as Tower's liveness sweep publishes it. */
  exited(root: string, name: string, since = Date.now()): void {
    fakes.liveness.set(`${root}\0${name}`, { alive: false, since });
  }

  /** A lifecycle report for an agent, applied to the store as the route applies one; null names the Machine Manager. */
  report(root: string | null, name: string, event: Pick<AgentLifecycleEvent, 'event'> & Partial<AgentLifecycleEvent>): void {
    const full = { agent: { kind: 'architect', workspacePath: root ?? '', name }, sessionId: 's-1', at: Date.now(), ...event } as AgentLifecycleEvent;
    const outcome = root === null
      ? machineManagerAgentState().store.apply(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY, full)
      : agentStateStore.apply(root, name.toLowerCase(), full);
    if (outcome !== 'changed' && outcome !== 'unchanged') throw new Error(`the report was ${outcome}`);
  }

  /** A message held for an agent, with the verdict a pass recorded on it. */
  hold(root: string | null, name: string, held: Held = {}): string {
    const at = held.at ?? Date.now();
    const { id } = mailbox.enqueue(getGlobalDb(), {
      workspacePath: root, toAgent: name, body: 'x', formattedMessage: 'x', fromAgent: held.from ?? 'main', fromWorkspace: root,
      notBefore: held.notBefore ?? null,
    }, at);
    if (held.reason !== undefined) mailbox.setHeldVerdict(getGlobalDb(), id, held.reason, held.detail ?? null, at);
    return id;
  }

  /**
   * The drainer's whole backstop pass, `times` over: deliveries, run counts, then the owner notices.
   * Issue #2505: the liveness mark is ten passes AND `LIVENESS_MIN_MS` on the clock, so successive
   * passes are that ninth apart: ten of them span the mark exactly, as a backstop does on a held screen.
   * The clock moves only between the passes of one call: `pass()` ten times, or `pass(5)` twice, spans
   * eight ninths and never crosses the mark. Pass the whole run in one call.
   */
  async pass(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
      if (i > 0) vi.setSystemTime(Date.now() + Math.ceil(LIVENESS_MIN_MS / 9));
      await getMailboxDrainer().tick();
    }
  }

  /** Send the owner notice about an agent's held mail as its rows have it now, with no delivery pass first. */
  notify(root: string, name: string): string | null {
    const held = mailbox.findStarvingAgents(getGlobalDb(), Date.now()).find((a) => a.workspacePath === root && a.toAgent === name)!;
    makeDeliveryPorts(() => {}).escalateHeldToOwner!({
      workspacePath: root, toAgent: name, reason: held.reason, detail: held.detail, ageMs: Date.now() - held.stuckSince, heldCount: held.count, streak: 3,
    });
    return this.noticeAbout(root, name);
  }

  /** The body of the owner notice about an agent, if one was sent. */
  noticeAbout(root: string, name: string): string | null {
    const row = getGlobalDb()
      .prepare('SELECT body FROM mailbox WHERE workspace_path = ? AND supersede_key = ?')
      .get(root, `${mailbox.NOTICE_SUPERSEDE_PREFIX}${name}`) as { body: string } | undefined;
    return row?.body ?? null;
  }

  sources(): StuckSources {
    return {
      workspaces: async () => fakes.workspaces,
      terminals: async (root) => this.entry(root),
      sessions: () => this.manager,
      prStates: (root) => this.prStates.get(root) ?? new Map(),
      now: () => Date.now(),
    };
  }

  read(): Promise<StuckTerminals> {
    return stuckTerminals(this.sources());
  }

  /** The items of one workspace. */
  async items(root: string): Promise<StuckTerminal[]> {
    return (await this.read()).workspaces.find((w) => w.path === root)?.stuck ?? [];
  }

  /** The item of one agent, or undefined. */
  async item(root: string, name: string): Promise<StuckTerminal | undefined> {
    return (await this.items(root)).find((item) => item.agent === name);
  }

  /** The state word every list of agents serves for an architect or a builder. */
  served(root: string, name: string): ServedAgentState | null | undefined {
    const entry = this.entry(root);
    const architect = liveArchitects(entry, this.manager, root).find((a) => a.name === name);
    if (architect !== undefined) return architect.agentState;
    const builders = listWorkspaceBuilders(root, liveBuilderRoleIds(entry));
    applyLiveAgentFacts(builders, entry, this.manager, root);
    return builders.find((b) => b.roleId === name)?.agentState;
  }
}
