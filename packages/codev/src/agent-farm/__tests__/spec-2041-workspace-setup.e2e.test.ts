/**
 * Spec 2041 (plan phase 7, test 17 on a real Tower): `afx workspace setup` from a local bare
 * repository, against an isolated test Tower. The clone is launched, and the workspace appears in
 * `/api/workspaces` (the landing page's list) and in the address book (`afx workspace list`),
 * running.
 *
 * The repository carries `codev/`, so Tower does not adopt it: adoption runs `npx codev adopt`,
 * which on a machine without Codev installed fetches from the network. That the command reports
 * an adoption is covered by the unit tests.
 *
 * The clone goes under `~/.agent-farm/test-workspaces/`, as other e2e tests' workspaces do:
 * Tower leaves a workspace under the temp directory out of `/api/workspaces`.
 *
 * On demand, after `npm run build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2041-workspace-setup.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressBookResponse } from '@cluesmith/codev-types';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { writeInertAgent } from './helpers/two-towers.js';
import { workspaceSetup } from '../commands/workspace-setup.js';

interface ListedWorkspace {
  path: string;
  name: string;
  active: boolean;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

describe.skipIf(process.platform === 'win32')('Spec 2041 — afx workspace setup on a test Tower', () => {
  let tower: TestTower;
  let fixtures: string;
  let parent: string;
  let bare: string;
  let destination: string;

  beforeAll(async () => {
    fixtures = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-setup-e2e-')));
    const inert = writeInertAgent(fixtures);
    const source = path.join(fixtures, 'source');
    fs.mkdirSync(path.join(source, 'codev'), { recursive: true });
    fs.mkdirSync(path.join(source, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(source, 'codev', 'README.md'), 'already adopted\n');
    fs.writeFileSync(
      path.join(source, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect: inert, builder: 'bash', shell: 'bash' } }),
    );
    git(source, 'init', '-q', '-b', 'main');
    git(source, 'add', 'codev/README.md', '.codev/config.json');
    git(source, 'commit', '-q', '-m', 'initial');
    bare = path.join(fixtures, 'setup-e2e.git');
    git(fixtures, 'clone', '-q', '--bare', source, bare);

    const testBase = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
    fs.mkdirSync(testBase, { recursive: true });
    parent = fs.realpathSync(fs.mkdtempSync(path.join(testBase, 'spec-2041-setup-')));
    destination = path.join(parent, 'cloned');

    tower = await TestTower.create({ CODEV_TOWER_MACHINE_MANAGER: 'off' });
    await tower.start();
  }, 60_000);

  afterAll(async () => {
    if (tower && destination) {
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(destination)}/deactivate`, { method: 'POST' }).catch(() => {});
    }
    await tower?.destroy();
    for (const dir of [parent, fixtures]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('clones, launches, and the workspace is listed running', async () => {
    const result = await workspaceSetup({ repo: bare, dir: destination, port: tower.port });
    expect(result).toEqual({ path: destination, adopted: false });
    expect(fs.existsSync(path.join(destination, 'codev', 'README.md'))).toBe(true);

    await tower.waitUntil(async () => {
      const { workspaces } = await tower.json<{ workspaces: ListedWorkspace[] }>('/api/workspaces');
      return workspaces.some((w) => w.path === destination && w.active);
    }, 20_000, 'the set-up workspace to be listed and active');

    const { workspaces } = await tower.json<{ workspaces: ListedWorkspace[] }>('/api/workspaces');
    expect(workspaces.find((w) => w.path === destination)).toMatchObject({ name: 'cloned', active: true });

    const book = await tower.json<AddressBookResponse>('/api/address-book');
    const listed = book.workspaces.find((w) => w.path === destination);
    expect(listed).toMatchObject({ running: true });
    expect(listed!.agents.map((a) => a.kind)).toContain('architect');
  }, 60_000);

  it('a second setup into the same destination is refused, and the workspace is untouched', async () => {
    await expect(workspaceSetup({ repo: bare, dir: destination, port: tower.port })).rejects.toThrow(/already exists/);
    expect(fs.existsSync(path.join(destination, 'codev', 'README.md'))).toBe(true);
  });
});
