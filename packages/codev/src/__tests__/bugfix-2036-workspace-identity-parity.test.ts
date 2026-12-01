/**
 * Issue #2036: the extension skips an SSE event that names another workspace, using the sdk's
 * client copy of Tower's workspace identity (`resolveWorkspaceIdentity`). These tests pin that
 * copy to Tower's canonical rule (`normalizeWorkspacePath` / `workspaceKey`), and pin the two
 * spellings Tower itself emits for one workspace (the agent-state broadcast's `workspace` and
 * the `/api/workspaces` `path`) to each other, so a spelling drift cannot silently send every
 * window down the full-fan-out fallback.
 *
 * Runs on the host's real filesystem. The Windows-only cases (drive-letter and component case)
 * run for real on the on-demand Windows workflow.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveWorkspaceIdentity } from '@cluesmith/codev-sdk/node/workspace-path';
import { normalizeWorkspacePath, workspaceKey } from '../agent-farm/utils/workspace-path.js';

const isWindows = process.platform === 'win32';

/** Tower's identity of a workspace path: the key both the store and the workspace list use. */
function towerIdentity(p: string): string {
  return workspaceKey(normalizeWorkspacePath(p));
}

let root: string;
let workspace: string;
let link: string | null;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bugfix-2036-'));
  workspace = join(root, 'Repo');
  mkdirSync(join(workspace, 'sub'), { recursive: true });
  link = join(root, 'repo-link');
  try {
    symlinkSync(workspace, link, 'junction');
  } catch {
    // Symlink creation can be refused (Windows without developer mode); skip that pair.
    link = null;
  }
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function spellings(): Array<[string, string, string]> {
  const pairs: Array<[string, string, string]> = [
    ['identical', workspace, workspace],
    ['trailing separator', workspace, `${workspace}${isWindows ? '\\' : '/'}`],
    ['. and .. segments', workspace, join(workspace, 'sub', '..', '.')],
    ['different workspaces', workspace, join(workspace, 'sub')],
  ];
  if (link !== null) pairs.push(['symlink and its target', workspace, link]);
  if (isWindows) {
    const lowerDrive = workspace.replace(/^[A-Z]:/, d => d.toLowerCase());
    pairs.push(['drive-letter case', workspace, lowerDrive]);
    pairs.push(['component case', workspace, workspace.toUpperCase()]);
  }
  return pairs;
}

describe('resolveWorkspaceIdentity matches Tower for existing paths', () => {
  it('gives the same same-or-different answer as normalizeWorkspacePath / workspaceKey', () => {
    for (const [label, a, b] of spellings()) {
      const client = resolveWorkspaceIdentity(a) === resolveWorkspaceIdentity(b);
      const tower = towerIdentity(a) === towerIdentity(b);
      expect(client, label).toBe(tower);
    }
  });

  it('returns null for a path that does not exist, where Tower falls back to path.resolve (intentional)', () => {
    const missing = join(root, 'missing');
    expect(resolveWorkspaceIdentity(missing)).toBeNull();
    expect(normalizeWorkspacePath(missing)).toBeTruthy();
  });
});

describe('Tower spells one workspace the same way on both paths the fleet cache matches', () => {
  // `/api/workspaces` lists a workspace by the key activation registers,
  // `workspaceKey(realpathSync(path))` (tower-instances.ts); the agent-state broadcast names it
  // by `normalizeWorkspacePath` (agent-state/identity.ts). The extension's targeted fleet refetch
  // matches the two by exact string.
  it('the activation key equals the agent-state key for every spelling of the workspace', () => {
    for (const [label, a, b] of spellings()) {
      if (label === 'different workspaces') continue;
      const listed = workspaceKey(realpathSync(a));
      expect(normalizeWorkspacePath(b), label).toBe(listed);
    }
  });
});
