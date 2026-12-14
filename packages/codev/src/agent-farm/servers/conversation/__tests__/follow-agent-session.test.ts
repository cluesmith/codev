/**
 * Issue #2275: which session the view shows for an agent whose conversation moved to a derived record.
 * Over real records in a scratch Claude home; the chain itself is `session-lineage.test.ts`'s.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeClaudeProjectDir } from '../../../utils/claude-session-discovery.js';
import { SessionLineage } from '../../../utils/session-lineage.js';
import type { ConversationAgentInfo } from '../agents.js';
import { followAgentSession, rememberFollow } from '../session-record.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';

let root: string;
let home: string;
let cwd: string;

function agent(kind: ConversationAgentInfo['kind'], id = 'main'): ConversationAgentInfo {
  return { kind, id, terminalId: 't', stateKey: { workspacePath: cwd, agentId: id }, harness: 'claude', cwd, launchSessionId: () => null };
}

function record(sessionId: string, minute: number, from?: string): void {
  const dir = path.join(home, 'projects', encodeClaudeProjectDir(cwd));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  const lines: unknown[] = [{ type: 'mode', sessionId }];
  if (from !== undefined) lines.push({ type: 'derived-from', v: 1, sessionId, sessions: [{ type: 'claude_code_session', id: from, via: 'fork' }] });
  const at = new Date(Date.UTC(2026, 11, 13, 5, minute));
  lines.push({ type: 'user', sessionId, timestamp: at.toISOString(), message: { role: 'user', content: 'x' } });
  writeFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
  utimesSync(file, at, at);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'follow-2275-')));
  home = path.join(root, 'claude');
  cwd = path.join(root, 'ws');
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('followAgentSession', () => {
  it('follows an architect\'s and a builder\'s session to the end of its chain', () => {
    record(A, 1);
    record(B, 2, A);
    expect(followAgentSession(new SessionLineage(), home, agent('architect'), A, () => [])).toBe(B);
    expect(followAgentSession(new SessionLineage(), home, agent('builder', 'spir-9'), A, () => [])).toBe(B);
  });

  it('does not follow the Machine Manager\'s session (its own lookup decides it, #2252)', () => {
    record(A, 1);
    record(B, 2, A);
    expect(followAgentSession(new SessionLineage(), home, agent('machine-manager', 'machine-manager'), A, () => [])).toBe(A);
  });

  it('never enters a sibling\'s session, and does not count the agent\'s own as a sibling\'s', () => {
    record(A, 1);
    record(B, 2, A);
    expect(followAgentSession(new SessionLineage(), home, agent('architect'), A, () => [B])).toBe(A);
    // A sibling row that names this agent's own session (a stale row) does not stop it.
    expect(followAgentSession(new SessionLineage(), home, agent('architect'), A, () => [A])).toBe(B);
    // Builders have no siblings in their folder: never asked.
    const siblings = vi.fn(() => [B]);
    expect(followAgentSession(new SessionLineage(), home, agent('builder', 'spir-9'), A, siblings)).toBe(B);
    expect(siblings).not.toHaveBeenCalled();
  });

  it('reads no sibling rows when the conversation did not go on', () => {
    record(A, 1);
    const siblings = vi.fn(() => [B]);
    expect(followAgentSession(new SessionLineage(), home, agent('architect'), A, siblings)).toBe(A);
    expect(siblings).not.toHaveBeenCalled();
  });

  it('keeps the session when the chain cannot be read', () => {
    record(A, 1);
    record(B, 2, A);
    const lineage = new SessionLineage({ readDir: () => { throw new Error('denied'); } });
    expect(followAgentSession(lineage, home, agent('architect'), A, () => [])).toBe(A);
    const throwing = () => { throw new Error('rows unreadable'); };
    expect(followAgentSession(new SessionLineage(), home, agent('architect'), A, throwing)).toBe(A);
  });

  it('stops before a fork and says where', () => {
    record(A, 1);
    record(B, 2, A);
    record(C, 3, A);
    const onFork = vi.fn();
    expect(followAgentSession(new SessionLineage(), home, agent('architect'), A, () => [], onFork)).toBe(A);
    expect(onFork).toHaveBeenCalledWith(A, 2);
  });
});

describe('rememberFollow', () => {
  it('walks again only after the memo lapses, or for another session or agent', () => {
    let clock = 0;
    const follow = vi.fn((_agent: ConversationAgentInfo, sessionId: string) => `${sessionId}-end`);
    const remembered = rememberFollow(follow, 2_000, () => clock);
    expect(remembered(agent('architect'), A)).toBe(`${A}-end`);
    clock = 1_999;
    expect(remembered(agent('architect'), A)).toBe(`${A}-end`);
    expect(follow).toHaveBeenCalledTimes(1);
    expect(remembered(agent('architect'), B)).toBe(`${B}-end`);
    expect(remembered(agent('builder', 'spir-9'), B)).toBe(`${B}-end`);
    expect(follow).toHaveBeenCalledTimes(3);
    clock = 4_500;
    remembered(agent('architect'), B);
    expect(follow).toHaveBeenCalledTimes(4);
  });
});
