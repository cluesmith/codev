/**
 * Issue #2274: an agent's stored session follows the conversation its harness reports. Over the real
 * agent-state store and agent directory, with the architect's row and the builder's pinned file held
 * in memory: a report naming another session is written there, so after a restart (an empty store, a
 * new directory) the session the view follows is the one the agent is in.
 */

import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { AgentStateStore } from '../../agent-state/store.js';
import { ConversationAgentDirectory, type AgentDirectoryDeps } from '../agents.js';
import { currentSessionId } from '../session-record.js';
import { BUILDER_SESSION_FILE, SessionFollow, type SessionFollowDeps } from '../session-follow.js';

const WS = '/work/project';
const KEY = `${WS}/`;
const WORKTREE = `${WS}/.builders/spir-9`;
const LAUNCHED = 'aaaaaaaa-0000-0000-0000-000000000001';
const FORKED = 'bbbbbbbb-0000-0000-0000-000000000002';

interface FakeSession { cwd: string }

let rows: Map<string, string | null>;
let files: Map<string, string>;
/** Per working folder, the sessions whose record is where a resume from it looks. */
let records: Map<string, Set<string>>;
let log: ReturnType<typeof vi.fn>;
let skipResume: boolean;

function directory(): ConversationAgentDirectory<FakeSession> {
  const entry: WorkspaceTerminals = {
    architects: new Map([['main', 't-main']]),
    builders: new Map([['SPIR-9', 't-builder']]),
    shells: new Map(),
    fileTabs: new Map(),
  };
  const sessions: Record<string, FakeSession> = { 't-main': { cwd: WS }, 't-builder': { cwd: WORKTREE } };
  const deps: AgentDirectoryDeps<FakeSession> = {
    entryOf: workspacePath => (workspacePath === WS ? entry : undefined),
    workspaces: () => [WS],
    sessionOf: terminalId => sessions[terminalId],
    harnessOf: () => 'claude',
    architectSessionId: (_workspace, name) => rows.get(name) ?? null,
    readFile: readFake,
    normalizeWorkspace: path => `${path}/`,
  };
  return new ConversationAgentDirectory(deps);
}

function readFake(path: string): string {
  const held = files.get(path);
  if (held === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  return held;
}

function follower(store: AgentStateStore, agents = directory(), extra: Partial<SessionFollowDeps> = {}): SessionFollow {
  const follow = new SessionFollow({
    store,
    agents,
    architectSessionId: (workspacePath, name) => (workspacePath === KEY ? rows.get(name) ?? null : null),
    setArchitectSessionId: (workspacePath, name, sessionId) => {
      if (workspacePath !== KEY) throw new Error(`unexpected workspace ${workspacePath}`);
      rows.set(name, sessionId);
    },
    readFile: readFake,
    follows: () => true,
    resumable: (agent, sessionId) => records.get(agent.cwd)?.has(sessionId) === true,
    writeFileAtomic: (path, text) => files.set(path, text),
    skipResume: () => skipResume,
    log,
    ...extra,
  });
  follow.start();
  return follow;
}

let at = 10_000;
function report(store: AgentStateStore, agentId: string, sessionId: string, event: AgentLifecycleEvent['event'] = 'turn-started'): void {
  at += 1;
  const agent: AgentLifecycleEvent['agent'] = agentId === 'main'
    ? { kind: 'architect', workspacePath: WS, name: 'main' }
    : { kind: 'builder', worktreePath: WORKTREE };
  store.apply(KEY, agentId, { agent, sessionId, event, at });
}

beforeEach(() => {
  rows = new Map([['main', LAUNCHED]]);
  files = new Map([[join(WORKTREE, BUILDER_SESSION_FILE), `${LAUNCHED}\n`]]);
  records = new Map([[WS, new Set([LAUNCHED, FORKED])], [WORKTREE, new Set([LAUNCHED, FORKED])]]);
  log = vi.fn();
  skipResume = false;
});

describe('SessionFollow (Issue #2274)', () => {
  it('a restart after the architect moved to another session follows that session, not the launch one', () => {
    const store = new AgentStateStore(() => at);
    follower(store);
    report(store, 'main', FORKED);
    expect(rows.get('main')).toBe(FORKED);
    expect(log).toHaveBeenCalledWith('INFO', `Architect 'main' is in conversation ${FORKED.slice(0, 8)}… now; recorded`);

    // Tower restarts: reported state is memory only, so the store is empty.
    const restarted = new AgentStateStore(() => at);
    const lookup = directory().lookup(WS, 't-main');
    if (!lookup.found || lookup.agent === null) throw new Error('no architect');
    expect(currentSessionId(lookup.agent, restarted)).toBe(FORKED);
  });

  it('a builder\'s pinned file takes the session it reports, so a restart and its loop\'s resume follow it', () => {
    const store = new AgentStateStore(() => at);
    follower(store);
    report(store, 'spir-9', FORKED, 'tool-activity');
    expect(files.get(join(WORKTREE, BUILDER_SESSION_FILE))).toBe(`${FORKED}\n`);
    const lookup = directory().lookup(WS, 't-builder');
    if (!lookup.found || lookup.agent === null) throw new Error('no builder');
    expect(currentSessionId(lookup.agent, new AgentStateStore(() => at))).toBe(FORKED);
  });

  it('the session already stored is not written again, and is read once while reports repeat it', () => {
    const store = new AgentStateStore(() => at);
    const setArchitectSessionId = vi.fn();
    const architectSessionId = vi.fn(() => LAUNCHED);
    follower(store, directory(), { setArchitectSessionId, architectSessionId });
    report(store, 'main', LAUNCHED);
    report(store, 'main', LAUNCHED, 'tool-activity');
    report(store, 'main', LAUNCHED, 'turn-ended');
    expect(setArchitectSessionId).not.toHaveBeenCalled();
    expect(architectSessionId).toHaveBeenCalledTimes(1);
  });

  it('under CODEV_SKIP_RESUME the architect\'s row is left as the restart baked it; a builder still follows', () => {
    skipResume = true;
    const store = new AgentStateStore(() => at);
    follower(store);
    report(store, 'main', FORKED);
    report(store, 'spir-9', FORKED);
    expect(rows.get('main')).toBe(LAUNCHED);
    expect(files.get(join(WORKTREE, BUILDER_SESSION_FILE))).toBe(`${FORKED}\n`);
  });

  it('an id a launch would not take, an agent with no live terminal, and a stopped follower write nothing', () => {
    const store = new AgentStateStore(() => at);
    const follow = follower(store);
    report(store, 'main', 'not an id');
    report(store, 'main', '--help');
    report(store, 'spir-1', FORKED);
    expect(rows.get('main')).toBe(LAUNCHED);
    follow.stop();
    report(store, 'main', FORKED);
    expect(rows.get('main')).toBe(LAUNCHED);
  });

  it('a session whose record is not where the agent\'s resume looks is not recorded: not this agent\'s (Claude Code\'s daemon), or not written yet', () => {
    const store = new AgentStateStore(() => at);
    follower(store);
    const OTHER = 'cccccccc-0000-0000-0000-000000000003';
    report(store, 'main', OTHER);
    report(store, 'main', OTHER, 'tool-activity');
    expect(rows.get('main')).toBe(LAUNCHED);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('INFO', `Not recording conversation ${OTHER.slice(0, 8)}… for architect main: no record of it where the agent's resume looks (not written yet, or not this agent's)`);
    // Its record written now: the next report records it.
    records.get(WS)!.add(OTHER);
    report(store, 'main', OTHER, 'turn-ended');
    expect(rows.get('main')).toBe(OTHER);
  });

  it('Spec 2410, R4.7: an agent whose harness has no session follow (Codex) writes nothing and logs nothing, whatever its record', () => {
    const store = new AgentStateStore(() => at);
    const resumable = vi.fn(() => true);
    follower(store, directory(), { follows: () => false, resumable });
    report(store, 'main', FORKED);
    report(store, 'spir-9', FORKED);
    expect(rows.get('main')).toBe(LAUNCHED);
    expect(files.get(join(WORKTREE, BUILDER_SESSION_FILE))).toBe(`${LAUNCHED}\n`);
    expect(resumable).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('a write that fails is logged and tried again on the next report', () => {
    const store = new AgentStateStore(() => at);
    let fail = true;
    follower(store, directory(), {
      setArchitectSessionId: (_workspace, name, sessionId) => {
        if (fail) throw new Error('database is locked');
        rows.set(name, sessionId);
      },
    });
    report(store, 'main', FORKED);
    expect(log).toHaveBeenCalledWith('WARN', `Could not record conversation ${FORKED.slice(0, 8)}… for architect main: database is locked`);
    fail = false;
    report(store, 'main', FORKED, 'tool-activity');
    expect(rows.get('main')).toBe(FORKED);
  });
});
