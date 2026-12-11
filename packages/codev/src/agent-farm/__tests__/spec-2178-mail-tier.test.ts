/**
 * Spec 2178 (R5): the mailbox's screen profile reads an agent's recorded harness first, after its
 * running command.
 *
 * - A wrapper command with a recorded harness `agy` gets agy's screen profile.
 * - A running command that names a harness still wins over the record (PIR #1475): `codex` running
 *   with `claude` recorded is codex; `opencode` running with `claude` recorded has no screen profile
 *   (held), never Claude's.
 * - A record comes before the workspace's configured harness, which no longer says what a recorded
 *   agent runs; an agent with no record (or a default naming no harness) still reads config.
 * - For a live architect session, the record is read from its row by its name.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database }));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

const { resolveAgentProfile, heldMailNotice, AGY_PROFILE, CLAUDE_PROFILE, CODEX_PROFILE } = await import('../servers/gate-profiles.js');
const { sessionProfileSources } = await import('../servers/agent-profile.js');
const { setArchitectByName } = await import('../state.js');
const { workspaceKey } = await import('../utils/workspace-path.js');

function sources(command: string, recorded: string | null, configured: string | null = null) {
  return { command, recordedHarness: () => recorded, scriptHarness: () => null, configuredHarness: () => configured };
}

describe('Spec 2178 R5 — the recorded harness tier', () => {
  it('a wrapper command with a recorded agy harness gets agy\'s screen profile', () => {
    expect(resolveAgentProfile(sources('/home/me/bin/start-agent.sh', 'agy'))).toBe(AGY_PROFILE);
  });

  it('a running codex command wins over a recorded claude', () => {
    expect(resolveAgentProfile(sources('codex', 'claude'))).toBe(CODEX_PROFILE);
  });

  it('a running opencode command with a recorded claude is held (null), never Claude\'s profile', () => {
    expect(resolveAgentProfile(sources('opencode', 'claude'))).toBeNull();
  });

  it('the record comes before config; with no record, config applies as before', () => {
    expect(resolveAgentProfile(sources('./wrapper.sh', 'agy', 'claude'))).toBe(AGY_PROFILE);
    expect(resolveAgentProfile(sources('./wrapper.sh', null, 'claude'))).toBe(CLAUDE_PROFILE);
    expect(resolveAgentProfile({ command: './wrapper.sh', scriptHarness: () => null, configuredHarness: () => 'codex' })).toBe(CODEX_PROFILE);
  });

  it('a recorded harness with no screen profile is named in the held notice, not the config setting', () => {
    const notice = heldMailNotice('architect', "architect 'design'", sources('./wrapper.sh', 'my-harness', 'claude'));
    expect(notice).toMatch(/no screen profile for my-harness/);
  });
});

describe('Spec 2178 R5 — a live architect session reads its row\'s record', () => {
  let root: string;
  let workspace: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-mail-'));
    const dir = path.join(root, 'ws');
    fs.mkdirSync(path.join(dir, '.codev'), { recursive: true });
    workspace = workspaceKey(fs.realpathSync(dir));
    fs.writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({ shell: { architectHarness: 'claude' } }));
    holder.db = new Database(path.join(root, 'global.db'));
    holder.db.exec(GLOBAL_SCHEMA);
  });

  afterEach(() => {
    holder.db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const session = { command: '/home/me/bin/start-agent.sh', launchArgs: [], cwd: os.tmpdir() };

  it('an architect recorded on agy, run through a wrapper, gets agy\'s profile though config names claude', () => {
    setArchitectByName(workspace, 'design', {
      name: 'design', cmd: 'x', startedAt: new Date().toISOString(),
      launch: { profile: 'agy', command: ['/home/me/bin/start-agent.sh'], harness: 'agy' },
    });
    const profile = resolveAgentProfile(sessionProfileSources(session, { kind: 'architect', scope: workspace, name: 'design' }));
    expect(profile).toBe(AGY_PROFILE);
  });

  it('an older agy architect (no record, nothing in config) still gets agy\'s profile from what it runs', () => {
    setArchitectByName(workspace, 'older', { name: 'older', cmd: 'agy --model m1 --dangerously-skip-permissions', startedAt: new Date().toISOString() });
    const running = { command: 'agy', launchArgs: ['--model', 'm1', '--dangerously-skip-permissions'], cwd: os.tmpdir() };
    expect(resolveAgentProfile(sessionProfileSources(running, { kind: 'architect', scope: workspace, name: 'older' }))).toBe(AGY_PROFILE);
  });

  it('an unrecorded architect, an unnamed one and one with no row read config as before', () => {
    setArchitectByName(workspace, 'old', { name: 'old', cmd: 'x', startedAt: new Date().toISOString() });
    for (const agent of [
      { kind: 'architect' as const, scope: workspace, name: 'old' },
      { kind: 'architect' as const, scope: workspace },
      { kind: 'architect' as const, scope: workspace, name: 'no-such-architect' },
    ]) {
      expect(resolveAgentProfile(sessionProfileSources(session, agent))).toBe(CLAUDE_PROFILE);
    }
  });
});
