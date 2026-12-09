// Tests for tower-cron.ts (Spec 399 Phase 2)
// Core scheduler: YAML loading, task execution, condition evaluation, message delivery

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// ============================================================================
// Mocks
// ============================================================================

const mockExec = vi.fn();
vi.mock('node:child_process', () => ({
  exec: (...args: unknown[]) => mockExec(...args),
}));

const { mockGetGlobalDb, mockDb } = vi.hoisted(() => {
  const mockDb = {
    prepare: vi.fn().mockReturnValue({
      get: vi.fn().mockReturnValue(undefined),
      run: vi.fn(),
    }),
  };
  return {
    mockGetGlobalDb: vi.fn(() => mockDb),
    mockDb,
  };
});

vi.mock('../db/index.js', () => ({
  getGlobalDb: mockGetGlobalDb,
}));

// Spec 1313 Phase 6: cron delivery goes through the injected `deliver` port (the real
// impl is `deliverCronMessage`, covered in cron-delivery.test.ts). The scheduler no
// longer imports tower-messages / message-format / message-write, so nothing here
// mocks them — the tests assert the port is called and the run outcome is logged.

import {
  loadWorkspaceTasks,
  getTaskId,
  evaluateCondition,
  executeTask,
  initCron,
  shutdownCron,
  getAllTasks,
  tick,
} from '../servers/tower-cron.js';
import type { CronTask, CronDeps } from '../servers/tower-cron.js';

// ============================================================================
// Helpers
// ============================================================================

let testDir: string;

function createTestWorkspace(): string {
  const ws = join(testDir, 'test-workspace');
  mkdirSync(join(ws, '.af-cron'), { recursive: true });
  return ws;
}

function writeTaskFile(ws: string, filename: string, content: string): void {
  writeFileSync(join(ws, '.af-cron', filename), content, 'utf-8');
}

function makeMockDeps(overrides?: Partial<CronDeps>): CronDeps {
  return {
    log: vi.fn(),
    getKnownWorkspacePaths: () => [],
    // Default: the mailbox+gate delivered the message immediately.
    deliver: vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'mbx-test' }),
    isCopy: () => false,
    ...overrides,
  };
}

// ============================================================================
// Tests
// ============================================================================

beforeEach(() => {
  testDir = join(tmpdir(), `cron-test-${Date.now()}`);
  mkdirSync(testDir, { recursive: true });
  vi.clearAllMocks();
  // Reset mockDb.prepare to default
  mockDb.prepare.mockReturnValue({
    get: vi.fn().mockReturnValue(undefined),
    run: vi.fn(),
  });
});

afterEach(() => {
  shutdownCron();
  if (existsSync(testDir)) {
    rmSync(testDir, { recursive: true });
  }
});

describe('loadWorkspaceTasks', () => {
  it('loads a valid YAML task file', () => {
    const ws = createTestWorkspace();
    writeTaskFile(ws, 'ci-health.yaml', `
name: CI Health Check
schedule: "*/30 * * * *"
command: echo test
message: "CI has issues"
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].name).toBe('CI Health Check');
    expect(tasks[0].schedule).toBe('*/30 * * * *');
    expect(tasks[0].command).toBe('echo test');
    expect(tasks[0].message).toBe('CI has issues');
    expect(tasks[0].enabled).toBe(true);
    expect(tasks[0].target).toBe('architect');
    expect(tasks[0].timeout).toBe(30);
    expect(tasks[0].workspacePath).toBe(ws);
  });

  it('sets default values for optional fields', () => {
    const ws = createTestWorkspace();
    writeTaskFile(ws, 'task.yaml', `
name: Test Task
schedule: "@hourly"
command: echo hi
message: "Hello"
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks[0].target).toBe('architect');
    expect(tasks[0].timeout).toBe(30);
    expect(tasks[0].enabled).toBe(true);
    expect(tasks[0].condition).toBeUndefined();
    expect(tasks[0].cwd).toBeUndefined();
  });

  // Spec 1940: cron is unattended and is no agent a peer could have granted. A task aimed
  // at another Tower is refused when its file is loaded, with the task named.
  describe('a target that is an afx:// address', () => {
    const TASK = (target: string) => `
name: Nightly Report
schedule: "@daily"
command: echo hi
message: "Report"
target: "${target}"
`;

    it('is refused when the task file is loaded, naming the task', () => {
      const ws = createTestWorkspace();
      const log = vi.fn();
      initCron(makeMockDeps({ log }));
      writeTaskFile(ws, 'report.yaml', TASK('afx://devvm/codev:architect'));
      writeTaskFile(ws, 'local.yaml', TASK('codev-cloud:architect:tunnel').replace('Nightly Report', 'Local Report'));

      const tasks = loadWorkspaceTasks(ws);

      expect(tasks.map((t) => t.name)).toEqual(['Local Report']);
      expect(tasks[0].target).toBe('codev-cloud:architect:tunnel');
      const warnings = log.mock.calls.filter(([level]) => level === 'WARN').map(([, msg]) => msg as string);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("Skipping task 'Nightly Report' (report.yaml)");
      expect(warnings[0]).toContain("A cron task's target takes a local address");
    });

    it('is refused with an owner in it and in any letter case', () => {
      const ws = createTestWorkspace();
      writeTaskFile(ws, 'a.yaml', TASK('afx://sam@studio/codev:architect:data'));
      writeTaskFile(ws, 'b.yaml', TASK('AFX://DevVM/codev:builder-spir-1940').replace('Nightly Report', 'Other'));
      expect(loadWorkspaceTasks(ws)).toEqual([]);
    });

    it('keeps every local form, the new named-architect form included', () => {
      const ws = createTestWorkspace();
      const targets = ['architect', 'architect:review', 'codev-cloud:architect', 'codev-cloud:architect:tunnel', 'builder-42', 'codev:42'];
      targets.forEach((target, i) => writeTaskFile(ws, `t${i}.yaml`, TASK(target).replace('Nightly Report', `Task ${i}`)));
      expect(loadWorkspaceTasks(ws).map((t) => t.target).sort()).toEqual([...targets].sort());
    });
  });

  it('respects explicit field values', () => {
    const ws = createTestWorkspace();
    writeTaskFile(ws, 'task.yaml', `
name: Custom
schedule: "@daily"
command: ls
message: "Done"
target: builder-42
timeout: 60
enabled: false
condition: "output !== '0'"
cwd: /tmp
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks[0].target).toBe('builder-42');
    expect(tasks[0].timeout).toBe(60);
    expect(tasks[0].enabled).toBe(false);
    expect(tasks[0].condition).toBe("output !== '0'");
    expect(tasks[0].cwd).toBe('/tmp');
  });

  it('skips files missing required fields', () => {
    const ws = createTestWorkspace();
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    writeTaskFile(ws, 'bad.yaml', `
name: Missing command
schedule: "@hourly"
message: "No command"
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks).toHaveLength(0);
    shutdownCron();
  });

  it('skips files with invalid cron schedule', () => {
    const ws = createTestWorkspace();
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    writeTaskFile(ws, 'bad-schedule.yaml', `
name: Bad Schedule
schedule: "not a cron"
command: echo test
message: "Hello"
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks).toHaveLength(0);
    shutdownCron();
  });

  it('returns empty for workspace without .af-cron directory', () => {
    const ws = join(testDir, 'no-cron');
    mkdirSync(ws, { recursive: true });
    const tasks = loadWorkspaceTasks(ws);
    expect(tasks).toHaveLength(0);
  });

  it('skips non-yaml files', () => {
    const ws = createTestWorkspace();
    writeFileSync(join(ws, '.af-cron', 'README.md'), '# README', 'utf-8');
    writeTaskFile(ws, 'task.yaml', `
name: Valid Task
schedule: "@hourly"
command: echo ok
message: "OK"
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks).toHaveLength(1);
  });

  it('loads multiple task files', () => {
    const ws = createTestWorkspace();
    writeTaskFile(ws, 'a.yaml', `
name: Task A
schedule: "@hourly"
command: echo a
message: "A"
`);
    writeTaskFile(ws, 'b.yml', `
name: Task B
schedule: "@daily"
command: echo b
message: "B"
`);

    const tasks = loadWorkspaceTasks(ws);
    expect(tasks).toHaveLength(2);
  });
});

describe('getTaskId', () => {
  it('generates deterministic IDs', () => {
    const id1 = getTaskId('/ws', 'task');
    const id2 = getTaskId('/ws', 'task');
    expect(id1).toBe(id2);
  });

  it('generates different IDs for different tasks', () => {
    const id1 = getTaskId('/ws', 'task-a');
    const id2 = getTaskId('/ws', 'task-b');
    expect(id1).not.toBe(id2);
  });

  it('generates different IDs for different workspaces', () => {
    const id1 = getTaskId('/ws-1', 'task');
    const id2 = getTaskId('/ws-2', 'task');
    expect(id1).not.toBe(id2);
  });
});

describe('evaluateCondition', () => {
  it('evaluates simple comparison', () => {
    expect(evaluateCondition("output !== '0'", '3')).toBe(true);
    expect(evaluateCondition("output !== '0'", '0')).toBe(false);
  });

  it('evaluates numeric comparison', () => {
    expect(evaluateCondition("parseInt(output) > 0", '5')).toBe(true);
    expect(evaluateCondition("parseInt(output) > 0", '0')).toBe(false);
  });

  it('returns falsy for empty output when condition checks for content', () => {
    expect(evaluateCondition("output.length > 0", '')).toBe(false);
  });

  it('throws on invalid condition', () => {
    expect(() => evaluateCondition("this is not valid js }{", 'test')).toThrow();
  });

  // Regression: #1142 — conditions referencing exitCode threw ReferenceError
  it('exposes exitCode to conditions', () => {
    expect(evaluateCondition('exitCode != 0', '', 1)).toBe(true);
    expect(evaluateCondition('exitCode != 0', '', 0)).toBe(false);
    expect(evaluateCondition('exitCode === 124', '', 124)).toBe(true);
  });

  it('defaults exitCode to 0 when omitted', () => {
    expect(evaluateCondition('exitCode === 0', 'anything')).toBe(true);
  });

  it('output-only conditions work unchanged alongside exitCode', () => {
    expect(evaluateCondition("output.includes('FAIL')", 'all FAIL', 0)).toBe(true);
    expect(evaluateCondition("output.includes('FAIL')", 'all pass', 1)).toBe(false);
  });
});

describe('executeTask', () => {
  it("runs the command with this Tower's port as CODEV_TOWER_PORT, whatever Tower inherited (Spec 2041)", async () => {
    const ws = createTestWorkspace();
    initCron(makeMockDeps({ getKnownWorkspacePaths: () => [ws], port: 4321 }));
    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => cb(null, '', ''));
    const saved = process.env.CODEV_TOWER_PORT;
    process.env.CODEV_TOWER_PORT = '4100';
    try {
      await executeTask({
        name: 'Port Task', schedule: '*/30 * * * *', enabled: true, command: 'afx inbox',
        message: '', target: 'architect', timeout: 30, workspacePath: ws,
      });
    } finally {
      if (saved === undefined) delete process.env.CODEV_TOWER_PORT;
      else process.env.CODEV_TOWER_PORT = saved;
    }
    const [, options] = mockExec.mock.calls.at(-1) as [string, { env: Record<string, string> }];
    expect(options.env.CODEV_TOWER_PORT).toBe('4321');
  });

  it('executes command and updates state on success', async () => {
    const ws = createTestWorkspace();
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    // Mock exec to succeed
    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, 'output-text', '');
    });

    const task: CronTask = {
      name: 'Test Task',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'echo test',
      message: 'Result: ${output}',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    const { result, output } = await executeTask(task);
    expect(result).toBe('success');
    expect(output).toBe('output-text');

    // Should have called exec, hidden (Issue #1919: Tower may have no console,
    // so an unhidden cmd.exe opens a visible window for the whole run)
    expect(mockExec).toHaveBeenCalledWith(
      'echo test',
      expect.objectContaining({
        cwd: ws,
        timeout: 30000,
        windowsHide: true,
      }),
      expect.any(Function),
    );

    // Should update DB
    expect(mockDb.prepare).toHaveBeenCalled();
  });

  it('handles command failure', async () => {
    const ws = createTestWorkspace();
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      const err = new Error('command failed') as Error & { stdout: string; stderr: string };
      err.stdout = 'partial output';
      err.stderr = 'error output';
      cb(err, 'partial output', 'error output');
    });

    const task: CronTask = {
      name: 'Failing Task',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'false',
      message: 'Task failed',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    const { result, output } = await executeTask(task);
    expect(result).toBe('failure');
    expect(output).toBe('partial output');
  });

  it('skips notification when condition is falsy', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws], deliver });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, '0', '');
    });

    const task: CronTask = {
      name: 'Conditional',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'echo 0',
      condition: "output !== '0'",
      message: 'Should not be sent',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    await executeTask(task);
    // Delivery should NOT be attempted (condition is false).
    expect(deliver).not.toHaveBeenCalled();
  });

  it('routes the rendered message through the mailbox+gate when the condition is truthy', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws], deliver });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, '3', '');
    });

    const task: CronTask = {
      name: 'Notify',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'echo 3',
      condition: "output !== '0'",
      message: 'Found ${output} issues',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    await executeTask(task);
    // The scheduler hands the task + rendered message to the single gated path;
    // it no longer writes to a PTY or broadcasts itself (that happens inside deliver).
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Notify', target: 'architect' }),
      'Found 3 issues',
    );
  });

  it('replaces ${output} in the delivered message template', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws], deliver });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, '42', '');
    });

    const task: CronTask = {
      name: 'Template',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'echo 42',
      message: 'Count is ${output} items',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    await executeTask(task);
    expect(deliver).toHaveBeenCalledWith(expect.anything(), 'Count is 42 items');
  });

  it('logs the real outcome — held (busy), not an unconditional "delivered"', async () => {
    const ws = createTestWorkspace();
    const log = vi.fn();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'held', reason: 'busy', mailboxId: 'm' });
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws], deliver, log });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, 'ok', '');
    });

    const task: CronTask = {
      name: 'Busy',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'echo ok',
      message: 'ping',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    await executeTask(task);
    expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('held (busy)'));
    expect(log).not.toHaveBeenCalledWith('INFO', expect.stringContaining('delivered'));
  });

  it('logs a superseded outcome when a newer run replaces a held one', async () => {
    const ws = createTestWorkspace();
    const log = vi.fn();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'superseded', reason: 'busy', mailboxId: 'm' });
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws], deliver, log });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, 'ok', '');
    });

    const task: CronTask = {
      name: 'Nightly',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'echo ok',
      message: 'ping',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    await executeTask(task);
    expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('superseding the prior held run'));
  });

  // Regression: #1142 — "alert me when this command fails" was inexpressible:
  // exitCode conditions threw ReferenceError and failure runs never delivered.
  it('delivers when an exitCode condition is true on non-zero exit', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({
      getKnownWorkspacePaths: () => [ws],
      deliver,
    });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      const err = new Error('Command failed') as Error & { code: number; killed: boolean };
      err.code = 2;
      err.killed = false;
      cb(err, 'service down', '');
    });

    const task: CronTask = {
      name: 'Health Check',
      schedule: '*/15 * * * *',
      enabled: true,
      command: './health-check.sh',
      condition: 'exitCode != 0',
      message: 'Service Health Alert: ${output}',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    const { result } = await executeTask(task);
    expect(result).toBe('failure'); // last_result still tracks exit code
    // No ReferenceError WARN from condition evaluation
    expect(mockDeps.log).not.toHaveBeenCalledWith(
      'WARN',
      expect.stringContaining('Condition evaluation failed'),
    );
    // Phase 6 delivery model: the message goes through the mailbox+gate `deliver` port
    // (which broadcasts internally), not a direct PTY write. #1142's point still stands:
    // a condition-true failure run delivers — and to the RIGHT target (CMAP round 1 — Claude:
    // `expect.anything()` for the task arg would let a wrong-target routing regression pass).
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'architect' }),
      'Service Health Alert: service down',
    );
  });

  it('does not deliver when an exitCode condition is false on clean exit', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({
      getKnownWorkspacePaths: () => [ws],
      deliver,
    });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, 'all healthy', '');
    });

    const task: CronTask = {
      name: 'Health Check',
      schedule: '*/15 * * * *',
      enabled: true,
      command: './health-check.sh',
      condition: 'exitCode != 0',
      message: 'Service Health Alert: ${output}',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    const { result } = await executeTask(task);
    expect(result).toBe('success');
    expect(deliver).not.toHaveBeenCalled();
  });

  it('does not deliver on non-zero exit when no condition is set', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({
      getKnownWorkspacePaths: () => [ws],
      deliver,
    });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      const err = new Error('Command failed') as Error & { code: number; killed: boolean };
      err.code = 1;
      err.killed = false;
      cb(err, '', 'flaky failure');
    });

    const task: CronTask = {
      name: 'No Condition',
      schedule: '*/15 * * * *',
      enabled: true,
      command: 'flaky-command',
      message: 'Done: ${output}',
      target: 'architect',
      timeout: 30,
      workspacePath: ws,
    };

    const { result, output } = await executeTask(task);
    expect(result).toBe('failure');
    expect(output).toBe('flaky failure'); // stderr captured when stdout empty
    expect(deliver).not.toHaveBeenCalled();
  });

  it('reports timeout as exitCode 124 so exitCode conditions still fire', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({
      getKnownWorkspacePaths: () => [ws],
      deliver,
    });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      const err = new Error('Command timed out') as Error & { killed: boolean; signal: string };
      err.killed = true;
      err.signal = 'SIGTERM';
      cb(err, 'partial', '');
    });

    const task: CronTask = {
      name: 'Timeout Task',
      schedule: '*/15 * * * *',
      enabled: true,
      command: 'sleep 999',
      condition: 'exitCode != 0',
      message: 'Timed out: ${output}',
      target: 'architect',
      timeout: 1,
      workspacePath: ws,
    };

    const { result } = await executeTask(task);
    expect(result).toBe('failure');
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'architect' }),
      'Timed out: partial',
    );
  });

  it('does not deliver a timeout when no condition is set (WARN-only path)', async () => {
    const ws = createTestWorkspace();
    const deliver = vi.fn().mockResolvedValue({ outcome: 'delivered', reason: null, mailboxId: 'm' });
    const mockDeps = makeMockDeps({
      getKnownWorkspacePaths: () => [ws],
      deliver,
    });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      const err = new Error('Command timed out') as Error & { killed: boolean; signal: string };
      err.killed = true;
      err.signal = 'SIGTERM';
      cb(err, '', '');
    });

    const task: CronTask = {
      name: 'Timeout No Condition',
      schedule: '*/15 * * * *',
      enabled: true,
      command: 'sleep 999',
      message: 'Done',
      target: 'architect',
      timeout: 1,
      workspacePath: ws,
    };

    const { result } = await executeTask(task);
    expect(result).toBe('failure');
    expect(deliver).not.toHaveBeenCalled();
    expect(mockDeps.log).toHaveBeenCalledWith(
      'WARN',
      expect.stringContaining("Cron command failed for 'Timeout No Condition'"),
    );
  });

  it('uses custom cwd when specified', async () => {
    const ws = createTestWorkspace();
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, '', '');
    });

    const task: CronTask = {
      name: 'Custom CWD',
      schedule: '*/30 * * * *',
      enabled: true,
      command: 'ls',
      message: 'Done',
      target: 'architect',
      timeout: 30,
      cwd: '/custom/path',
      workspacePath: ws,
    };

    await executeTask(task);
    expect(mockExec).toHaveBeenCalledWith(
      'ls',
      expect.objectContaining({ cwd: '/custom/path' }),
      expect.any(Function),
    );
  });
});

describe('tick', () => {
  it('executes due tasks and skips non-due tasks', async () => {
    const ws = createTestWorkspace();

    // Create a task with "@startup" which tick should skip
    writeTaskFile(ws, 'startup.yaml', `
name: Startup Only
schedule: "@startup"
command: echo startup
message: "Started"
`);

    // Create a task with "* * * * *" which is always due
    writeTaskFile(ws, 'always.yaml', `
name: Always Run
schedule: "* * * * *"
command: echo always
message: "Always"
`);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, 'ok', '');
    });

    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    // Wait for startup tasks to finish, then clear call count
    await new Promise(resolve => setTimeout(resolve, 50));
    mockExec.mockClear();

    await tick();

    // Only the "Always Run" task should have been executed by tick (not startup)
    expect(mockExec).toHaveBeenCalledTimes(1);
    expect(mockExec).toHaveBeenCalledWith(
      'echo always',
      expect.any(Object),
      expect.any(Function),
    );
  });
});

describe('initCron / shutdownCron', () => {
  it('starts and stops the scheduler', () => {
    vi.useFakeTimers();
    const ws = createTestWorkspace();
    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });

    initCron(mockDeps);
    expect(mockDeps.log).toHaveBeenCalledWith('INFO', 'Cron scheduler initialized');

    shutdownCron();
    expect(mockDeps.log).toHaveBeenCalledWith('INFO', 'Cron scheduler stopped');
    vi.useRealTimers();
  });

  it('runs startup tasks on init', async () => {
    const ws = createTestWorkspace();
    writeTaskFile(ws, 'startup.yaml', `
name: Boot Task
schedule: "@startup"
command: echo booted
message: "Booted up"
`);

    mockExec.mockImplementation((_cmd: string, _opts: unknown, cb: Function) => {
      cb(null, 'booted', '');
    });

    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws] });
    initCron(mockDeps);

    // Give the async startup a moment to run
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(mockExec).toHaveBeenCalledWith(
      'echo booted',
      expect.any(Object),
      expect.any(Function),
    );
  });
});

describe('getAllTasks', () => {
  it('returns tasks across all workspaces', () => {
    const ws1 = join(testDir, 'ws1');
    const ws2 = join(testDir, 'ws2');
    mkdirSync(join(ws1, '.af-cron'), { recursive: true });
    mkdirSync(join(ws2, '.af-cron'), { recursive: true });
    writeFileSync(join(ws1, '.af-cron', 'a.yaml'), `
name: Task A
schedule: "@hourly"
command: echo a
message: "A"
`, 'utf-8');
    writeFileSync(join(ws2, '.af-cron', 'b.yaml'), `
name: Task B
schedule: "@daily"
command: echo b
message: "B"
`, 'utf-8');

    const mockDeps = makeMockDeps({ getKnownWorkspacePaths: () => [ws1, ws2] });
    initCron(mockDeps);

    const tasks = getAllTasks();
    expect(tasks).toHaveLength(2);
    expect(tasks.map(t => t.name).sort()).toEqual(['Task A', 'Task B']);
  });

  it('returns empty when cron not initialized', () => {
    shutdownCron(); // Ensure not initialized
    expect(getAllTasks()).toEqual([]);
  });
});
