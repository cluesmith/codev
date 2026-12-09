/**
 * Issue #2083 — an agent started through a wrapper script had all its mail held.
 *
 * `.codev/config.json` set `shell.architect` to `./start-agent.sh claude` and named the harness
 * beside it (`shell.architectHarness: "claude"`). Tower launched command `./start-agent.sh`, so
 * the mailbox, which read the harness from the running command (then a builder's launch script)
 * and never from config, resolved no screen profile and held every message `no-profile`. The
 * launch side already trusted the configured harness; the mailbox ignored it.
 *
 * These tests drive the REAL resolution seam (`resolveProfileForSession`, the delivery port
 * `makeDeliveryPorts` builds) against real `createSessionRaw` sessions and real config files.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { deliverAgentMail, type DeliveryPorts, type DeliverySession } from '../servers/mailbox-delivery.js';
import {
  classifyAgentScreen,
  composerFingerprintForSession,
  formatLivenessWarning,
  formatOwnerNoticeBody,
  formatMachineManagerNoticeBody,
  makeDeliveryPorts,
  resolveProfileForSession,
} from '../servers/mailbox-wiring.js';
import { configuredMailNotices, warnIfMailWillBeHeld } from '../servers/agent-profile.js';
import {
  configuredHarnessIn,
  heldMailNotice,
  resolveAgentProfile,
  type AgentProfileSources,
} from '../servers/gate-profiles.js';
import { getWorkspaceTerminals } from '../servers/tower-terminals.js';
import { TerminalManager } from '../../terminal/pty-manager.js';
import type { IShellperClient } from '../../terminal/shellper-client.js';

const DIM = '\x1b[2m';
const RESET = '\x1b[0m';
/** A clean claude composer: marker + dim placeholder, closed by its rule line → gate: clean. */
const CLEAN_SCREEN = `❯ ${DIM}Try "fix the flaky test"${RESET}\r\n${'─'.repeat(22)}\r\n`;

function sources(over: Partial<AgentProfileSources> = {}): AgentProfileSources {
  return { command: './start-agent.sh', scriptHarness: () => null, configuredHarness: () => null, ...over };
}

describe('resolveAgentProfile: the configured harness is the last tier (#2083)', () => {
  it('a wrapper command resolves the harness config names', () => {
    expect(resolveAgentProfile(sources({ configuredHarness: () => 'claude' }))?.app).toBe('claude');
    expect(resolveAgentProfile(sources({ configuredHarness: () => 'codex' }))?.app).toBe('codex');
  });

  it('a wrapper command with no harness configured still resolves nothing', () => {
    expect(resolveAgentProfile(sources())).toBeNull();
  });

  it('an identified command wins over config, and config is not even read', () => {
    const configured = vi.fn(() => 'claude');
    expect(resolveAgentProfile(sources({ command: 'codex', configuredHarness: configured }))?.app).toBe('codex');
    expect(configured).not.toHaveBeenCalled();
  });

  it('a command naming a harness with no profile is not overridden by config', () => {
    expect(resolveAgentProfile(sources({ command: 'opencode', configuredHarness: () => 'claude' }))).toBeNull();
  });

  it('nor by a launch script naming another harness: the running command is authoritative (PIR #1475)', () => {
    const scriptHarness = vi.fn(() => 'claude');
    expect(resolveAgentProfile(sources({ command: 'opencode', scriptHarness }))).toBeNull();
    expect(scriptHarness).not.toHaveBeenCalled();
  });

  it("a builder's launch script wins over config", () => {
    const resolved = resolveAgentProfile(sources({
      command: '/bin/bash',
      scriptHarness: () => 'codex',
      configuredHarness: () => 'claude',
    }));
    expect(resolved?.app).toBe('codex');
  });
});

describe('configuredHarnessIn', () => {
  it('reads each kind from its own setting', () => {
    const config = { shell: { architectHarness: 'claude', builderHarness: 'codex' } };
    expect(configuredHarnessIn(config, 'architect')).toBe('claude');
    expect(configuredHarnessIn(config, 'builder')).toBe('codex');
    expect(configuredHarnessIn({}, 'builder')).toBeNull();
  });

  it("the Machine Manager's falls back to the architect's, as its launch does", () => {
    expect(configuredHarnessIn({ shell: { architectHarness: 'codex' } }, 'machine-manager')).toBe('codex');
    expect(configuredHarnessIn({ shell: { architectHarness: 'codex', machineManagerHarness: 'claude' } }, 'machine-manager')).toBe('claude');
  });
});

describe('heldMailNotice: the one line at start', () => {
  it('names what could not be identified, that mail will be held, and the setting that fixes it', () => {
    const notice = heldMailNotice('architect', "architect 'main'", sources());
    expect(notice).toBe(
      "Messages to architect 'main' will be held (no-profile): Tower cannot identify the agent that " +
      '"./start-agent.sh" starts. Set shell.architectHarness in .codev/config.json to the harness it starts (claude or codex).',
    );
  });

  it('is null once the setting names a harness with a profile', () => {
    expect(heldMailNotice('architect', 'the architect', sources({ configuredHarness: () => 'claude' }))).toBeNull();
  });

  it('names a configured harness the mailbox has no profile for', () => {
    expect(heldMailNotice('builder', 'builder x', sources({ configuredHarness: () => 'mystery' })))
      .toContain('shell.builderHarness names "mystery", which Tower has no screen profile for');
  });

  it('names a harness its command identifies but the mailbox has no profile for, and offers no setting', () => {
    // The identified command wins over config (PIR #1475), so naming a harness in config cannot
    // help here; the notice must not promise that it does.
    const notice = heldMailNotice('builder', 'builder x', sources({ command: 'opencode', configuredHarness: () => 'claude' }));
    expect(notice).toBe(
      'Messages to builder x will be held (no-profile): Tower has no screen profile for opencode ' +
      "(only claude, codex and agy), so it cannot tell when its prompt is ready. No setting changes that; 'afx inbox' lists the held messages.",
    );
  });

  it('says the same when the launch script identifies the profile-less harness', () => {
    const notice = heldMailNotice('builder', 'builder x', sources({ command: '/bin/bash', scriptHarness: () => 'opencode' }));
    expect(notice).toContain('Tower has no screen profile for opencode');
    expect(notice).not.toContain('shell.builderHarness');
  });

  it('reads the launch script once, though both resolution and the notice ask it', () => {
    const scriptHarness = vi.fn(() => null);
    expect(heldMailNotice('builder', 'builder x', sources({ command: '/bin/bash', scriptHarness }))).not.toBeNull();
    expect(scriptHarness).toHaveBeenCalledTimes(1);
  });

  it("points the Machine Manager at the machine config", () => {
    expect(heldMailNotice('machine-manager', 'the Machine Manager', sources()))
      .toContain('Set shell.machineManagerHarness in ~/.codev/config.json');
  });
});

/** The IShellperClient surface `attachShellper` and the delivery write path touch. */
class FakeShellper extends EventEmitter {
  connected = true;
  lastDataAt = 0;
  writeData: string[] = [];
  write(data: string | Buffer): boolean {
    this.writeData.push(typeof data === 'string' ? data : data.toString('utf-8'));
    return true;
  }
  disconnect(): void { this.connected = false; }
}

describe('the live seam: sessions, config files, delivery (#2083)', () => {
  let tmp: string;
  let workspace: string;
  let manager: TerminalManager;
  let db: Database.Database;
  const registered: string[] = [];

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2083-'));
    // The machine layer of every config is ~/.codev/config.json: isolate it, so neither the
    // developer's own config nor these tests' leak into each other.
    const home = path.join(tmp, 'home');
    fs.mkdirSync(path.join(home, '.codev'), { recursive: true });
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    workspace = path.join(tmp, 'ws');
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    manager = new TerminalManager({ workspaceRoot: tmp });
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
  });

  afterEach(() => {
    for (const ws of registered.splice(0)) getWorkspaceTerminals().delete(ws);
    manager.shutdown();
    db.close();
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function writeWorkspaceConfig(shell: Record<string, string>): void {
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell }));
  }

  function writeMachineConfig(shell: Record<string, string>): void {
    fs.writeFileSync(path.join(tmp, 'home', '.codev', 'config.json'), JSON.stringify({ shell }));
  }

  /** A real shellper-backed session, as Tower's launch creates it, showing `screen`. */
  function session(command: string, args: string[], cwd: string, screen = CLEAN_SCREEN): { s: DeliverySession; shellper: FakeShellper } {
    const info = manager.createSessionRaw({ label: 'agent', cwd, command, args });
    const pty = manager.getSession(info.id)!;
    const shellper = new FakeShellper();
    pty.attachShellper(shellper as unknown as IShellperClient, Buffer.from(screen), 4242);
    return { s: pty as unknown as DeliverySession, shellper };
  }

  /** Register an agent in Tower's routing registry, as a launch does. */
  function register(kind: 'architects' | 'builders', name: string, terminalId: string): void {
    getWorkspaceTerminals().set(workspace, {
      architects: new Map(kind === 'architects' ? [[name, terminalId]] : []),
      builders: new Map(kind === 'builders' ? [[name, terminalId]] : []),
      shells: new Map(),
      fileTabs: new Map(),
    });
    registered.push(workspace);
  }

  describe('architect started as `./start-agent.sh claude`', () => {
    it('resolves the Claude profile from shell.architectHarness', () => {
      writeWorkspaceConfig({ architect: './start-agent.sh claude', architectHarness: 'claude' });
      const { s } = session('./start-agent.sh', ['claude'], workspace);
      expect(s.command).toBe('./start-agent.sh');
      expect(resolveProfileForSession(s, { kind: 'architect', scope: workspace })?.app).toBe('claude');
    });

    it('resolves nothing without the setting (the reported bug)', () => {
      writeWorkspaceConfig({ architect: './start-agent.sh claude' });
      const { s } = session('./start-agent.sh', ['claude'], workspace);
      expect(resolveProfileForSession(s, { kind: 'architect', scope: workspace })).toBeNull();
    });

    it('a known command wins over a config naming another harness', () => {
      writeWorkspaceConfig({ architect: 'codex', architectHarness: 'claude' });
      const { s } = session('codex', [], workspace);
      expect(resolveProfileForSession(s, { kind: 'architect', scope: workspace })?.app).toBe('codex');
    });

    it('a plain shell is not an agent kind: config is not consulted', () => {
      writeWorkspaceConfig({ architectHarness: 'claude', builderHarness: 'claude' });
      const { s } = session('./start-agent.sh', [], workspace);
      expect(resolveProfileForSession(s, { kind: null, scope: workspace })).toBeNull();
    });
  });

  describe('builder whose launch script runs a wrapper', () => {
    function builderWorktree(): string {
      const worktree = path.join(tmp, 'builder');
      fs.mkdirSync(worktree);
      fs.writeFileSync(
        path.join(worktree, '.builder-start.sh'),
        `#!/bin/bash\ncd '${worktree}'\nwhile true; do\n  ./start-agent.sh claude --session-id "$SID" "$(cat .builder-prompt.txt)"\n  sleep 2\ndone\n`,
      );
      return worktree;
    }

    it('resolves the profile from shell.builderHarness', () => {
      writeWorkspaceConfig({ builder: './start-agent.sh claude', builderHarness: 'codex' });
      const { s } = session('/bin/bash', ['.builder-start.sh'], builderWorktree());
      expect(resolveProfileForSession(s, { kind: 'builder', scope: workspace })?.app).toBe('codex');
    });

    it('resolves nothing without the setting', () => {
      writeWorkspaceConfig({ builder: './start-agent.sh claude' });
      const { s } = session('/bin/bash', ['.builder-start.sh'], builderWorktree());
      expect(resolveProfileForSession(s, { kind: 'builder', scope: workspace })).toBeNull();
    });

    it('a launch script that runs a known harness wins over the config', () => {
      writeWorkspaceConfig({ builderHarness: 'codex' });
      const worktree = path.join(tmp, 'plain-builder');
      fs.mkdirSync(worktree);
      fs.writeFileSync(path.join(worktree, '.builder-start.sh'), '#!/bin/bash\nclaude --session-id x\n');
      const { s } = session('/bin/bash', ['.builder-start.sh'], worktree);
      expect(resolveProfileForSession(s, { kind: 'builder', scope: workspace })?.app).toBe('claude');
    });
  });

  describe('Machine Manager started through a wrapper', () => {
    it('resolves the profile from shell.machineManagerHarness in the machine config', () => {
      writeMachineConfig({ machineManager: './start-agent.sh claude', machineManagerHarness: 'codex' });
      const { s } = session('./start-agent.sh', ['claude'], tmp);
      expect(resolveProfileForSession(s, { kind: 'machine-manager', scope: null })?.app).toBe('codex');
    });

    it("falls back to shell.architectHarness, as the Machine Manager's launch does", () => {
      writeMachineConfig({ architect: './start-agent.sh claude', architectHarness: 'claude' });
      const { s } = session('./start-agent.sh', ['claude'], tmp);
      expect(resolveProfileForSession(s, { kind: 'machine-manager', scope: null })?.app).toBe('claude');
    });

    it('resolves nothing without either setting', () => {
      writeMachineConfig({ architect: './start-agent.sh claude' });
      const { s } = session('./start-agent.sh', ['claude'], tmp);
      expect(resolveProfileForSession(s, { kind: 'machine-manager', scope: null })).toBeNull();
    });

    it('a known command wins over the machine config', () => {
      writeMachineConfig({ machineManagerHarness: 'claude' });
      const { s } = session('codex', [], tmp);
      expect(resolveProfileForSession(s, { kind: 'machine-manager', scope: null })?.app).toBe('codex');
    });
  });

  describe('delivery through the production port', () => {
    /** Delivery ports whose `resolveProfile` is the one Tower builds; the rest are test edges. */
    function ports(s: DeliverySession, writes: string[]): DeliveryPorts {
      return {
        getSessionForAgent: () => s,
        resolveProfile: makeDeliveryPorts(() => {}).resolveProfile,
        classify: (sess, prof) => classifyAgentScreen(sess, prof),
        composerFingerprint: (sess, prof) => composerFingerprintForSession(sess, prof),
        writeMessage: (sess, msg, _noEnter, precheck) => {
          const abort = precheck();
          if (abort) return { status: 'aborted' as const, abort };
          writes.push(msg);
          sess.write(msg);
          return { status: 'written' as const };
        },
        broadcast: () => {},
        onHeldStateChange: () => {},
        onEscalation: () => {},
        onLiveness: () => {},
        watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
        log: () => {},
        now: () => 1000,
      };
    }

    it('mail to a wrapped architect delivers when the harness is configured', async () => {
      writeWorkspaceConfig({ architect: './start-agent.sh claude', architectHarness: 'claude' });
      const { s, shellper } = session('./start-agent.sh', ['claude'], workspace);
      register('architects', 'main', s.id);
      const writes: string[] = [];
      const row = mailbox.enqueue(db, { workspacePath: workspace, toAgent: 'main', body: 'ship it', formattedMessage: '[builder] ship it' }, 1000);

      const result = await deliverAgentMail(ports(s, writes), db, workspace, 'main');

      expect(result.delivered).toEqual([row.id]);
      expect(writes).toEqual(['[builder] ship it']);
      expect(shellper.writeData.join('')).toContain('[builder] ship it');
    });

    it('mail already held no-profile delivers on the next pass once the setting is added, with no restart', async () => {
      writeWorkspaceConfig({ architect: './start-agent.sh claude' });
      const { s } = session('./start-agent.sh', ['claude'], workspace);
      register('architects', 'main', s.id);
      const writes: string[] = [];
      const row = mailbox.enqueue(db, { workspacePath: workspace, toAgent: 'main', body: 'ship it', formattedMessage: '[builder] ship it' }, 1000);

      const held = await deliverAgentMail(ports(s, writes), db, workspace, 'main');
      expect(held.reason).toBe('no-profile');
      expect(mailbox.getById(db, row.id)?.status).toBe('held');

      writeWorkspaceConfig({ architect: './start-agent.sh claude', architectHarness: 'claude' });
      const next = await deliverAgentMail(ports(s, writes), db, workspace, 'main');

      expect(next.delivered).toEqual([row.id]);
      expect(mailbox.getById(db, row.id)?.status).toBe('delivered');
    });

    it("the agent's kind decides the setting: a builder ignores shell.architectHarness", async () => {
      writeWorkspaceConfig({ architectHarness: 'claude' });
      const { s } = session('./start-agent.sh', ['claude'], workspace);
      register('builders', 'bugfix-1', s.id);
      mailbox.enqueue(db, { workspacePath: workspace, toAgent: 'bugfix-1', body: 'hi', formattedMessage: '[a] hi' }, 1000);

      const result = await deliverAgentMail(ports(s, []), db, workspace, 'bugfix-1');
      expect(result.reason).toBe('no-profile');
    });
  });

  describe('warnIfMailWillBeHeld: said once, at start', () => {
    it('logs one warning and returns the line for whoever started the agent', () => {
      writeWorkspaceConfig({ architect: './start-agent.sh claude' });
      const { s } = session('./start-agent.sh', ['claude'], workspace);
      const log = vi.fn();
      const line = warnIfMailWillBeHeld(log, s, { kind: 'architect', scope: workspace }, "architect 'main'");
      expect(line).toContain("Messages to architect 'main' will be held (no-profile)");
      expect(line).toContain('Set shell.architectHarness in .codev/config.json');
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith('WARN', `[inbox] ${line}`);
    });

    it('is silent when the configured harness lets the mail through', () => {
      writeWorkspaceConfig({ architect: './start-agent.sh claude', architectHarness: 'claude' });
      const { s } = session('./start-agent.sh', ['claude'], workspace);
      const log = vi.fn();
      expect(warnIfMailWillBeHeld(log, s, { kind: 'architect', scope: workspace }, 'the architect')).toBeNull();
      expect(log).not.toHaveBeenCalled();
    });

    it("names a builder's launch script, never the shell that runs it", () => {
      writeWorkspaceConfig({ builder: './start-agent.sh claude' });
      const worktree = path.join(tmp, 'b');
      fs.mkdirSync(worktree);
      fs.writeFileSync(path.join(worktree, '.builder-start.sh'), '#!/bin/bash\n./start-agent.sh claude\n');
      const { s } = session('/bin/bash', ['.builder-start.sh'], worktree);
      const line = warnIfMailWillBeHeld(vi.fn(), s, { kind: 'builder', scope: workspace }, 'builder bugfix-1');
      expect(line).toContain('Tower cannot identify the agent that its launch script (.builder-start.sh) starts');
      expect(line).not.toContain('/bin/bash');
      expect(line).toContain('shell.builderHarness');
    });

    it('warns at start for a builder whose launch script runs a harness with no profile', () => {
      const worktree = path.join(tmp, 'oc');
      fs.mkdirSync(worktree);
      fs.writeFileSync(path.join(worktree, '.builder-start.sh'), '#!/bin/bash\nopencode\n');
      const { s } = session('/bin/bash', ['.builder-start.sh'], worktree);
      const log = vi.fn();
      const line = warnIfMailWillBeHeld(log, s, { kind: 'builder', scope: workspace }, 'builder oc-1');
      expect(line).toContain('Messages to builder oc-1 will be held (no-profile): Tower has no screen profile for opencode');
      expect(log).toHaveBeenCalledWith('WARN', `[inbox] ${line}`);
    });
  });
});

describe('configuredMailNotices: what codev doctor reports (#2083)', () => {
  it('reports an architect behind a wrapper with no harness named', () => {
    const notices = configuredMailNotices({ shell: { architect: './start-agent.sh claude' } }, {});
    expect(notices).toEqual([
      'Messages to the architect will be held (no-profile): Tower cannot identify the agent that "./start-agent.sh" starts. ' +
      'Set shell.architectHarness in .codev/config.json to the harness it starts (claude or codex).',
    ]);
  });

  it('reports nothing once the harness is named, or for the defaults', () => {
    expect(configuredMailNotices({ shell: { architect: './start-agent.sh claude', architectHarness: 'claude' } }, {})).toEqual([]);
    expect(configuredMailNotices({}, {})).toEqual([]);
    expect(configuredMailNotices({ shell: { architect: 'claude --dangerously-skip-permissions', builder: ['codex', '--yolo'] } }, {})).toEqual([]);
  });

  it("reads a builder command as its launch script will: only an exact harness name identifies it", () => {
    const [notice] = configuredMailNotices({ shell: { builder: 'claude-wrapper.sh --fast' } }, {});
    expect(notice).toContain('Messages to builders will be held (no-profile)');
    expect(notice).toContain('"claude-wrapper.sh"');
    expect(notice).toContain('shell.builderHarness');
    expect(configuredMailNotices({ shell: { builder: 'claude-wrapper.sh', builderHarness: 'claude' } }, {})).toEqual([]);
  });

  it('reads a command as the launch side runs it, with environment variables expanded', () => {
    vi.stubEnv('BUGFIX_2083_AGENT', 'claude');
    vi.stubEnv('BUGFIX_2083_WRAPPER', './start-agent.sh');
    try {
      expect(configuredMailNotices({ shell: { architect: '$BUGFIX_2083_AGENT', builder: '${BUGFIX_2083_AGENT} --fast' } }, {})).toEqual([]);
      const [notice] = configuredMailNotices({ shell: { architect: '$BUGFIX_2083_WRAPPER claude' } }, {});
      expect(notice).toContain('"./start-agent.sh"');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports a configured harness the mailbox has no profile for', () => {
    expect(configuredMailNotices({ shell: { builder: 'opencode' } }, {})).toEqual([
      'Messages to builders will be held (no-profile): Tower has no screen profile for opencode ' +
      "(only claude, codex and agy), so it cannot tell when its prompt is ready. No setting changes that; 'afx inbox' lists the held messages.",
    ]);
  });

  it('reports the Machine Manager from the machine config, unless it is off', () => {
    const machine = { shell: { architect: '~/bin/agent.sh' } };
    expect(configuredMailNotices({}, machine)).toEqual([
      'Messages to the Machine Manager will be held (no-profile): Tower cannot identify the agent that "~/bin/agent.sh" starts. ' +
      'Set shell.machineManagerHarness in ~/.codev/config.json to the harness it starts (claude or codex).',
    ]);
    expect(configuredMailNotices({}, { ...machine, machineManager: { enabled: false } })).toEqual([]);
  });
});

describe('no-profile notices name the setting (#2083)', () => {
  it("the owner's starvation notice names shell.builderHarness and no terminal command", () => {
    const body = formatOwnerNoticeBody({
      workspacePath: '/ws/codev',
      toAgent: 'bugfix-7',
      reason: 'no-profile',
      detail: null,
      ageMs: 3 * 60_000,
      heldCount: 2,
      streak: 120,
    });
    expect(body).toContain("Message delivery is STUCK for builder 'bugfix-7' @ codev. 2 messages held ~3m (no-profile");
    // Both causes: the notice cannot tell a wrapper from a harness without a profile, and only
    // the first is fixed by the setting.
    expect(body).toContain('either it is started through a wrapper script, and naming the harness it starts in shell.builderHarness (.codev/config.json) delivers the held messages');
    expect(body).toContain('or it runs a harness Tower has no screen profile for (only claude, codex and agy), which no setting changes');
    expect(body).not.toContain('afx interrupt');
  });

  it("the Machine Manager's sender notice names its setting, not `afx manager attach`", () => {
    const body = formatMachineManagerNoticeBody({ reason: 'no-profile', detail: null, streak: 4, heldCount: 1, ageMs: 240_000 }, null);
    expect(body).toContain('naming the harness it starts in shell.machineManagerHarness (~/.codev/config.json)');
    expect(body).toContain('which no setting changes');
    expect(body).not.toContain('afx manager attach');
  });

  it("the liveness warning names the agent's own setting", () => {
    getWorkspaceTerminals().set('/ws/2083', { architects: new Map([['main', 't1']]), builders: new Map(), shells: new Map(), fileTabs: new Map() });
    try {
      const w = formatLivenessWarning({ workspacePath: '/ws/2083', toAgent: 'main', streak: 10, reason: 'no-profile' });
      expect(w.log).toContain('naming the harness it starts in shell.architectHarness (.codev/config.json)');
      expect(w.log).toContain('which no setting changes');
      expect(w.body).toContain('Either it is started through a wrapper script');
    } finally {
      getWorkspaceTerminals().delete('/ws/2083');
    }
  });
});
