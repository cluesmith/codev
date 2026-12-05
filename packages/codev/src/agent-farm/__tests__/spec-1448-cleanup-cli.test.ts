/**
 * Spec 1448 — `afx cleanup`'s exit codes at the CLI: 0 done, 1 kept by cleanup's rule, 2 the
 * command failed. Set on `process.exitCode`, never `process.exit()`, so buffered output (the
 * reasons a worktree was kept) is flushed first.
 *
 * `cleanup()` itself is faked: this pins the wiring between the flags, the function's result and
 * the exit code. The behaviour behind each code is in spec-1448-cleanup.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cleanupMock = vi.fn();
vi.mock('../commands/cleanup.js', () => ({ cleanup: (...args: unknown[]) => cleanupMock(...args) }));

const errors: string[] = [];
vi.mock('../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger.js')>();
  const silent = Object.fromEntries(Object.keys(actual.logger).map((k) => [k, vi.fn()]));
  return { ...actual, logger: { ...silent, error: (msg: unknown) => errors.push(String(msg)) } };
});

const { runAgentFarm } = await import('../cli.js');

describe('Spec 1448 — afx cleanup exit codes', () => {
  beforeEach(() => {
    cleanupMock.mockReset();
    errors.length = 0;
    process.exitCode = undefined;
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  it.each([0, 1, 2])('the code cleanup() returns (%i) is the exit code', async (code) => {
    cleanupMock.mockResolvedValue(code);
    await runAgentFarm(['cleanup', '-p', 'air-2071']);
    expect(process.exitCode).toBe(code);
  });

  it('passes every flag through, --keep-worktree included', async () => {
    cleanupMock.mockResolvedValue(0);
    await runAgentFarm(['cleanup', '-i', '42', '--force', '--keep-worktree', '--keep-ignored']);
    expect(cleanupMock).toHaveBeenCalledWith({ project: undefined, issue: 42, task: undefined, force: true, keepIgnored: true, keepWorktree: true });
  });

  it('flags left off are false', async () => {
    cleanupMock.mockResolvedValue(0);
    await runAgentFarm(['cleanup', '-t', 'task-bEPd']);
    expect(cleanupMock).toHaveBeenCalledWith({ project: undefined, issue: undefined, task: 'task-bEPd', force: false, keepIgnored: false, keepWorktree: false });
  });

  it.each([
    ['an invalid issue', ['cleanup', '-i', 'not an issue'], 'Invalid issue identifier: not an issue'],
    ['no selector', ['cleanup'], 'Must specify one of --project (-p), --issue (-i), or --task (-t)'],
    ['two selectors', ['cleanup', '-p', 'air-1', '-t', 'task-x'], '--project, --issue, and --task are mutually exclusive'],
  ])('%s: exit 2, cleanup never runs', async (_name, args, message) => {
    await runAgentFarm(args);
    expect(process.exitCode).toBe(2);
    expect(errors).toEqual([message]);
    expect(cleanupMock).not.toHaveBeenCalled();
  });

  it('an error cleanup() throws is exit 2, its message printed', async () => {
    cleanupMock.mockRejectedValue(new Error('global.db is locked'));
    await runAgentFarm(['cleanup', '-p', 'air-2071']);
    expect(process.exitCode).toBe(2);
    expect(errors).toEqual(['global.db is locked']);
  });
});
