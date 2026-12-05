/**
 * Spec 1448 — the Codev: Cleanup Builder command reads `afx cleanup`'s exit code: 0 removed
 * (success toast, sidebar refreshed), 1 kept by cleanup's rule (a warning naming each reason, no
 * success toast, no refresh), anything else failed (an error toast).
 *
 * `execCodevCli` is faked with the shape it rejects with (`promisify(execFile)`'s: an Error
 * carrying `code`, `stdout` and `stderr`), so no CLI runs.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: {
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showQuickPick: vi.fn(),
  },
}));

const exec = vi.fn();
vi.mock('../cli-process.js', () => ({ execCodevCli: (...args: unknown[]) => exec(...args) }));

import * as vscode from 'vscode';
import type { ConnectionManager } from '../connection-manager.js';
import type { OverviewCache } from '../views/overview-data.js';
import { cleanupBuilder, keptSummary } from '../commands/cleanup.js';

const KEPT_STDOUT = [
  '',
  'Cleaning up .builders/air-2071 (builder-air-2071)',
  '─────────────────────────────────────────────────',
  '[warn] Kept .builders/air-2071 (builder-air-2071). Nothing was changed.',
  '  - PR not merged: #2079 is OPEN',
  '  - 3 uncommitted files: src/a.ts, src/b.ts, notes.md',
  '',
].join('\n');

function connection(): ConnectionManager {
  const client = { getOverview: vi.fn(async () => ({ builders: [{ id: 'builder-air-2071', issueId: '2071', issueTitle: 'x', phase: 'review' }] })) };
  return {
    getClient: () => client,
    getWorkspacePath: () => '/ws',
    getState: () => 'connected',
  } as unknown as ConnectionManager;
}

function failure(code: number, stdout: string, stderr = ''): Error {
  return Object.assign(new Error(`Command failed: afx cleanup -p builder-air-2071\n${stderr}`), { code, stdout, stderr });
}

describe('Spec 1448 — Codev: Cleanup Builder reads afx cleanup exit codes', () => {
  let cache: { refresh: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    cache = { refresh: vi.fn() };
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue({ label: '#2071 x', id: 'builder-air-2071' } as never);
  });

  it('exit 0: success toast and the sidebar is refreshed', async () => {
    exec.mockResolvedValue({ stdout: '[ok] Removed .builders/air-2071: worktree removed', stderr: '' });
    await cleanupBuilder(connection(), cache as unknown as OverviewCache);
    expect(exec).toHaveBeenCalledWith('afx', ['cleanup', '-p', 'builder-air-2071'], { cwd: '/ws' });
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('Codev: Cleaned up builder #builder-air-2071');
    expect(cache.refresh).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('exit 1: a warning with the kept reasons; no success toast, no refresh', async () => {
    exec.mockRejectedValue(failure(1, KEPT_STDOUT));
    await cleanupBuilder(connection(), cache as unknown as OverviewCache);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Codev: afx cleanup kept builder #builder-air-2071 — PR not merged: #2079 is OPEN; 3 uncommitted files: src/a.ts, src/b.ts, notes.md',
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(cache.refresh).not.toHaveBeenCalled();
  });

  it('exit 2: an error toast; no success toast, no refresh', async () => {
    exec.mockRejectedValue(failure(2, '', '[error] Could not finish cleaning up .builders/air-2071'));
    await cleanupBuilder(connection(), cache as unknown as OverviewCache);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Codev: afx cleanup failed — Command failed'));
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(cache.refresh).not.toHaveBeenCalled();
  });

  it('a CLI that could not start (no exit code) is an error, never "kept"', async () => {
    exec.mockRejectedValue(Object.assign(new Error('spawn afx ENOENT'), { code: 'ENOENT' }));
    await cleanupBuilder(connection(), cache as unknown as OverviewCache);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('Codev: afx cleanup failed — spawn afx ENOENT');
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });
});

describe('keptSummary', () => {
  it('joins the reasons under the Kept line, colored or not', () => {
    const colored = KEPT_STDOUT.replace('[warn]', `${String.fromCharCode(27)}[33m[warn]${String.fromCharCode(27)}[39m`);
    expect(keptSummary(colored)).toBe('PR not merged: #2079 is OPEN; 3 uncommitted files: src/a.ts, src/b.ts, notes.md');
  });

  it('is empty when there is no Kept line', () => {
    expect(keptSummary('[error] something else\n  - not a reason\n')).toBe('');
  });
});
