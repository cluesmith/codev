/**
 * Issue #2036: `resolveWorkspaceIdentity`, the client's workspace identity for SSE scoping.
 * Parity with Tower's rule is pinned in `@cluesmith/codev`
 * (`bugfix-2036-workspace-identity-parity.test.ts`).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveWorkspaceIdentity } from '../node/workspace-path.js';

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'sdk-ws-identity-'));
  mkdirSync(join(root, 'repo'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('resolveWorkspaceIdentity', () => {
  it('is the OS-native real path of an existing directory (8.3 names expanded, on-disk case)', () => {
    expect(resolveWorkspaceIdentity(join(root, 'repo'), 'darwin')).toBe(realpathSync.native(join(root, 'repo')));
  });

  it('dereferences a symlink to its target', () => {
    const link = join(root, 'link');
    symlinkSync(join(root, 'repo'), link, 'junction');
    expect(resolveWorkspaceIdentity(link)).toBe(resolveWorkspaceIdentity(join(root, 'repo')));
  });

  it('is null for a path that does not exist', () => {
    expect(resolveWorkspaceIdentity(join(root, 'missing'))).toBeNull();
    expect(resolveWorkspaceIdentity(join(root, 'missing'), 'win32')).toBeNull();
  });
});
