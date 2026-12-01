import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { forceHostPlatform } from '../../../__tests__/helpers/host-platform.js';
import type { CodexSandboxProbe } from '../codex-isolation.js';

/**
 * #2037: the codex lane fails a review that could not read the workspace, instead of letting a
 * blind `VERDICT: COMMENT` pass the phase. Recorded event streams go through a mocked SDK thread;
 * the sandboxed read is injected so the zero-command case can be driven both ways.
 */

async function* mockEvents(events: unknown[]): AsyncGenerator<unknown> {
  for (const event of events) yield event;
}

let streamEvents: unknown[] = [];
let constructorArgs: { config?: Record<string, unknown> } | undefined;
let probeResult: CodexSandboxProbe = { ok: true, file: 'README.md' };
const probeCalls: unknown[][] = [];
const metricsRows: Array<{ exitCode: number; errorMessage: string | null }> = [];

vi.mock('../codex-isolation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../codex-isolation.js')>()),
  listCodexMcpServers: () => [],
  probeCodexSandboxRead: (...args: unknown[]) => {
    probeCalls.push(args);
    return probeResult;
  },
}));

vi.mock('../metrics.js', () => ({
  MetricsDB: class {
    record(row: { exitCode: number; errorMessage: string | null }) {
      metricsRows.push(row);
    }
    close() {}
  },
}));

vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    constructor(args: { config?: Record<string, unknown> }) {
      constructorArgs = args;
    }
    startThread() {
      return { runStreamed: async () => ({ events: mockEvents(streamEvents) }) };
    }
  },
}));

const { runCodexConsultation } = await import('../index.js');
const {
  tallyCodexCommand,
  emptyCommandTally,
  judgeCodexCommands,
  reviewNeedsWorkspace,
} = await import('../codex-commands.js');

const VERDICT = 'Looked at everything.\n\n---\nVERDICT: COMMENT\nSUMMARY: could not read\nCONFIDENCE: LOW\n---';
const message = (text = VERDICT) => ({ type: 'item.completed', item: { id: 'm', type: 'agent_message', text } });
const command = (status: string, exit_code?: number) => ({
  type: 'item.completed',
  item: { id: `c${Math.random()}`, type: 'command_execution', command: 'cat x', aggregated_output: '', status, exit_code },
});
const done = { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } };

const metricsCtx = (reviewType: string | null) => ({
  timestamp: new Date().toISOString(),
  model: 'codex',
  reviewType,
  subcommand: reviewType ?? 'general',
  protocol: 'pir',
  projectId: '2037',
  workspacePath: tmpdir(),
});

describe('#2037 codex blind-run rule (lane)', () => {
  let ws: string;
  let out: string;
  let stderr: string[];

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'codex-2037-'));
    writeFileSync(join(ws, 'README.md'), 'hello\n');
    out = join(ws, 'reviews', 'codex.txt');
    stderr = [];
    probeResult = { ok: true, file: 'README.md' };
    probeCalls.length = 0;
    metricsRows.length = 0;
    // Off Windows unless a test says otherwise, so the suite means the same on a Windows runner.
    forceHostPlatform('darwin');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.CODEV_CODEX_WINDOWS_SANDBOX;
    if (existsSync(ws)) rmSync(ws, { recursive: true, force: true });
  });

  const run = (reviewType: string | null) => runCodexConsultation(
    'q', 'role', ws, out, metricsCtx(reviewType), undefined, undefined,
    { needsWorkspace: reviewNeedsWorkspace(reviewType) },
  );

  it('fails an impl review with no command items when the sandboxed read fails (the Windows shape)', async () => {
    mkdirSync(join(ws, 'reviews'));
    writeFileSync(out, 'stale review from an earlier run\nVERDICT: APPROVE');
    streamEvents = [message(), done];
    probeResult = { ok: false, kind: 'denied', file: 'README.md', detail: '"rejected: blocked by policy"' };

    await expect(run('impl')).rejects.toThrow(/could not read the workspace.*\n.*Re-running this consultation will not help/);
    expect(existsSync(out)).toBe(false);
    expect(metricsRows).toHaveLength(1);
    expect(metricsRows[0].exitCode).toBe(1);
    expect(metricsRows[0].errorMessage).toMatch(/could not read the workspace/);
    expect(stderr).toContain('[CODEX] commands: 0 ran, 0 rejected');
  });

  it('keeps an impl review with no commands when the sandboxed read works, with a warning', async () => {
    streamEvents = [message(), done];
    await run('impl');
    expect(existsSync(out)).toBe(true);
    expect(probeCalls).toHaveLength(1);
    expect(stderr.some((l) => l.includes('the sandboxed read works, so the review is kept'))).toBe(true);
  });

  describe('on Windows, a code review that ran no command fails on the type rule, with no sandboxed read', () => {
    let home: string;
    beforeEach(() => {
      forceHostPlatform('win32');
      home = join(ws, 'codex-home');
      mkdirSync(home);
      process.env.CODEX_HOME = home;
      streamEvents = [message(), done];
      // Whatever the read would say, it is not asked.
      probeResult = { ok: true, file: 'README.md' };
    });
    afterEach(() => {
      delete process.env.CODEX_HOME;
    });

    it.each(['impl', 'pr', 'integration'])('%s: fails, names the default selection and the next step', async (type) => {
      await expect(run(type)).rejects.toThrow(
        /ran no commands, so this code review did not read the code[^\n]*\nThe lane passed the Windows sandbox "unelevated" \(codev default\)\.\nRe-run the consultation once\..*"elevated".*issues\/2037/,
      );
      expect(probeCalls).toHaveLength(0);
      expect(existsSync(out)).toBe(false);
    });

    it("names the user's file when the selection is theirs", async () => {
      writeFileSync(join(home, 'config.toml'), '[windows]\nsandbox = "elevated"\n');
      await expect(run('impl')).rejects.toThrow(`The Windows sandbox came from your Codex config (${join(home, 'config.toml')}).`);
      expect(probeCalls).toHaveLength(0);
    });

    it('under the test switch: says none was selected and how to restore the default', async () => {
      process.env.CODEV_CODEX_WINDOWS_SANDBOX = 'off';
      await expect(run('impl')).rejects.toThrow(/No Windows sandbox was selected \(CODEV_CODEX_WINDOWS_SANDBOX=off, test only\)\.[\s\S]*unset CODEV_CODEX_WINDOWS_SANDBOX/);
      expect(probeCalls).toHaveLength(0);
    });

    it('spec and plan reviews with no commands still pass', async () => {
      await run('spec');
      expect(existsSync(out)).toBe(true);
    });

    it('every command refused: no codex sandbox hint in the message', async () => {
      streamEvents = [command('failed'), message(), done];
      const err = await run('impl').catch((e: Error) => e);
      expect(String(err)).toContain('could not read the workspace');
      expect(String(err)).not.toContain('Check with:');
    });
  });

  it.each(['darwin', 'linux'] as const)('on %s, keeps the review with a warning when the sandboxed read cannot run', async (platform) => {
    forceHostPlatform(platform);
    streamEvents = [message(), done];
    probeResult = { ok: false, kind: 'could-not-run', file: 'README.md', detail: 'no answer within 30s' };
    await run('pr');
    expect(existsSync(out)).toBe(true);
    expect(stderr).toContain(
      '[CODEX] warning: the reviewer ran no commands and the sandboxed read that would check it did not run (no answer within 30s); the review is kept',
    );
  });

  it.each(['darwin', 'linux'] as const)('on %s, still fails when the sandboxed read runs and is refused', async (platform) => {
    forceHostPlatform(platform);
    streamEvents = [message(), done];
    probeResult = { ok: false, kind: 'denied', file: 'README.md', detail: '"Operation not permitted"' };
    await expect(run('impl')).rejects.toThrow(/could not read the workspace/);
    expect(existsSync(out)).toBe(false);
  });

  it('fails when every command was refused, without calling the probe', async () => {
    streamEvents = [command('failed'), command('declined'), message(), done];
    await expect(run('impl')).rejects.toThrow(/0 commands ran \(2 rejected\)/);
    expect(probeCalls).toHaveLength(0);
    expect(existsSync(out)).toBe(false);
  });

  it('fails a spec review too when every command was refused', async () => {
    streamEvents = [command('failed'), message(), done];
    await expect(run('spec')).rejects.toThrow(/could not read the workspace/);
  });

  it('passes a mixed run and logs the counts', async () => {
    streamEvents = [command('completed', 0), command('failed'), command('declined'), message(), done];
    await run('impl');
    expect(existsSync(out)).toBe(true);
    expect(stderr).toContain('[CODEX] commands: 1 ran, 2 rejected');
  });

  it.each(['spec', 'plan', 'phase', null])('passes a %s review that ran no commands, without the probe', async (type) => {
    streamEvents = [message(), done];
    await run(type);
    expect(existsSync(out)).toBe(true);
    expect(probeCalls).toHaveLength(0);
  });

  describe('on Windows, the remedy follows where the selection came from', () => {
    let home: string;
    beforeEach(() => {
      forceHostPlatform('win32');
      home = join(ws, 'codex-home');
      mkdirSync(home);
      process.env.CODEX_HOME = home;
      streamEvents = [command('failed'), message(), done];
    });
    afterEach(() => {
      delete process.env.CODEX_HOME;
    });

    it('default applied and still refused: says so, suggests the others, asks for a report', async () => {
      const err = await run('impl').catch((e: Error) => e);
      expect(String(err)).toContain('The lane already selected the Windows sandbox "unelevated" (codev default), and Codex still refused');
      expect(String(err)).toContain('"elevated" (needs a one-time admin setup) or "mxc"');
      expect(String(err)).toContain('issues/2037');
      expect(String(err)).not.toContain('[windows]\n  sandbox = "unelevated"');
    });

    it("the user's selection refused: names the file", async () => {
      writeFileSync(join(home, 'config.toml'), '[windows]\nsandbox = "elevated"\n');
      const err = await run('impl').catch((e: Error) => e);
      expect(String(err)).toContain(`Your Codex config (${join(home, 'config.toml')}) selects the Windows sandbox`);
    });

    it('the test switch off: tells you to select one', async () => {
      process.env.CODEV_CODEX_WINDOWS_SANDBOX = 'off';
      await expect(run('impl')).rejects.toThrow(/\[windows\]\n  sandbox = "unelevated"/);
    });
  });

  it('adds no Windows remedy off Windows', async () => {
    forceHostPlatform('darwin');
    streamEvents = [command('failed'), message(), done];
    const err = await run('impl').catch((e: Error) => e);
    // The Windows advice, not the word: a runner's own paths contain "windows".
    expect(String(err)).not.toMatch(/Windows sandbox|\[windows\]/);
  });

  it('with the test-only switch off on Windows: no sandbox override, and the blind-run rule still fails', async () => {
    forceHostPlatform('win32');
    process.env.CODEV_CODEX_WINDOWS_SANDBOX = 'off';
    process.env.CODEX_HOME = join(ws, 'codex-home');
    try {
      streamEvents = [message(), done];
      await expect(run('impl')).rejects.toThrow(/ran no commands, so this code review did not read the code/);
      expect(constructorArgs?.config?.windows).toBeUndefined();
      expect(stderr.some((l) => l.includes('CODEV_CODEX_WINDOWS_SANDBOX=off, test only'))).toBe(true);
    } finally {
      delete process.env.CODEX_HOME;
    }
  });

  it('passes the default Windows sandbox to the SDK when the user has none', async () => {
    forceHostPlatform('win32');
    process.env.CODEX_HOME = join(ws, 'codex-home');
    try {
      streamEvents = [command('completed', 0), message(), done];
      await run('impl');
      expect(constructorArgs?.config?.windows).toEqual({ sandbox: 'unelevated' });
      expect(stderr.some((l) => l.includes('windows sandbox unelevated (default)'))).toBe(true);
    } finally {
      delete process.env.CODEX_HOME;
    }
  });
});

describe('#2037 command tally and rule', () => {
  it('counts any exit code as ran, and a failed or declined command with none as rejected', () => {
    const tally = emptyCommandTally();
    tallyCodexCommand(tally, { status: 'failed', exit_code: 1 });
    tallyCodexCommand(tally, { status: 'completed', exit_code: 0 });
    tallyCodexCommand(tally, { status: 'failed' });
    tallyCodexCommand(tally, { status: 'declined' as 'failed' });
    tallyCodexCommand(tally, { status: 'in_progress' });
    expect(tally).toEqual({ ran: 2, rejected: 2 });
  });

  it('judges by the table in the plan', () => {
    expect(judgeCodexCommands({ ran: 1, rejected: 3 }, true)).toBe('pass');
    expect(judgeCodexCommands({ ran: 0, rejected: 1 }, false)).toBe('blind');
    expect(judgeCodexCommands({ ran: 0, rejected: 0 }, true)).toBe('probe');
    expect(judgeCodexCommands({ ran: 0, rejected: 0 }, false)).toBe('pass');
  });

  it('treats impl, pr and integration as code reviews, and nothing else', () => {
    expect(['impl', 'pr', 'integration'].every(reviewNeedsWorkspace)).toBe(true);
    expect(['spec', 'plan', 'phase', null, undefined].some(reviewNeedsWorkspace)).toBe(false);
  });
});
