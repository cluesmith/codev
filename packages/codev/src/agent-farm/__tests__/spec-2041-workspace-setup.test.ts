/**
 * Spec 2041 (plan phase 7, test 17): `afx workspace setup <repo> [<dir>]`.
 *
 * - The source allowlist: https://, ssh://, the scp form and an absolute local path are accepted.
 *   A remote-helper form (`ext::sh -c …` and any other `<transport>::`), an unlisted scheme and a
 *   source starting with `-` are refused before git runs, which a spy on `spawn` proves.
 * - The destination: `<dir>`, else `machineManager.workspacesDir/<name>`. Refused: no `<dir>` and no
 *   `workspacesDir`, an existing destination (empty or not), a derived name that is not a single
 *   safe component, a missing parent.
 * - The clone, from a local bare repository: argument form, `--` before the source, git's
 *   protocols restricted, no shell. A failing clone leaves no directory and launches nothing. A
 *   clone whose launch fails stays, and the command exits non-zero naming the path and the error.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

vi.mock('../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger.js')>();
  const silent = Object.fromEntries(Object.keys(actual.logger).map((k) => [k, vi.fn()]));
  return { ...actual, logger: silent };
});

const {
  checkSource,
  gitCloneArgs,
  isSafeComponent,
  repositoryName,
  workspaceSetup,
  GIT_ALLOWED_PROTOCOLS,
} = await import('../commands/workspace-setup.js');
const { runAgentFarm } = await import('../cli.js');
const { logger } = await import('../utils/logger.js');

const spawnSpy = vi.mocked(spawn);

/**
 * An empty global git config for the fixtures, so the machine's own (signing, hooks) never
 * applies. A file, not `os.devNull`: that is `\\.\nul` on Windows, which git cannot read.
 */
const EMPTY_GIT_CONFIG = (() => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-gitconfig-')), 'gitconfig');
  fs.writeFileSync(file, '');
  return file;
})();
afterAll(() => fs.rmSync(path.dirname(EMPTY_GIT_CONFIG), { recursive: true, force: true }));
/** git for building fixtures, untouched by the machine's own git config (signing, hooks). */
function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

/** Every source that must never reach git, with what its refusal says. */
const REFUSED: Array<[string, RegExp]> = [
  ['ext::sh -c touch% pwned', /"ext::" is a remote-helper form/],
  ['fd::17', /"fd::" is a remote-helper form/],
  ['https::example.com/example/repo', /"https::" is a remote-helper form/],
  ['::sh', /"::" is a remote-helper form/],
  ['-uploadpack=touch', /starts with "-"/],
  ['--upload-pack=touch pwned', /starts with "-"/],
  ['git://example.com/example/repo.git', /the scheme "git:\/\/" is not allowed/],
  ['file:///srv/git/repo.git', /the scheme "file:\/\/" is not allowed/],
  ['http://example.com/example/repo.git', /the scheme "http:\/\/" is not allowed/],
  ['HTTPS://example.com/example/repo.git', /the scheme "HTTPS:\/\/" is not allowed/],
  ['ssh://-oProxyCommand=touch%20x/repo', /user or host starts with "-"/],
  ['ssh://%2DoProxyCommand=touch/repo', /user or host starts with "-"/],
  ['ssh://-user@example.com/repo', /user or host starts with "-"/],
  ['user@-oProxyCommand=touch:repo', /not one of the allowed forms/],
  ['repo', /not one of the allowed forms/],
  ['./repo', /not one of the allowed forms/],
  ['../repo', /not one of the allowed forms/],
  ['', /is empty/],
  ['https://example.com/repo\n', /control character/],
];

describe('Spec 2041 — the source allowlist', () => {
  it.each([
    ['https://example.com/example/repo.git', 'https', '/example/repo.git'],
    ['ssh://git@example.com/example/repo.git', 'ssh', '/example/repo.git'],
    ['ssh://example.com:2222/repo', 'ssh', '/repo'],
    ['git@example.com:example/repo.git', 'scp', 'example/repo.git'],
    ['example.com:repo', 'scp', 'repo'],
    ['/srv/git/repo.git', 'local', '/srv/git/repo.git'],
  ])('accepts %s as %s', (source, kind, repoPath) => {
    expect(checkSource(source, 'linux')).toEqual({ ok: true, kind, repoPath });
  });

  it('accepts a Windows absolute path, and refuses a drive-relative one', () => {
    expect(checkSource('C:\\git\\repo.git', 'win32')).toMatchObject({ ok: true, kind: 'local' });
    expect(checkSource('\\\\server\\share\\repo', 'win32')).toMatchObject({ ok: true, kind: 'local' });
    expect(checkSource('C:repo', 'win32')).toMatchObject({ ok: false, reason: expect.stringMatching(/must be an absolute path/) });
  });

  it.each(REFUSED)('refuses %j', (source, reason) => {
    const check = checkSource(source, 'linux');
    expect(check.ok).toBe(false);
    expect(check.ok ? '' : check.reason).toMatch(reason);
  });

  it('never repeats the source, which can carry a credential', () => {
    const check = checkSource('git://user:placeholder-token-not-a-credential@example.com/repo.git', 'linux');
    expect(check.ok).toBe(false);
    expect(JSON.stringify(check)).not.toContain('placeholder-token-not-a-credential');
  });
});

describe('Spec 2041 — the repository name', () => {
  it.each([
    ['/example/repo.git', 'repo'],
    ['example/repo', 'repo'],
    ['/srv/git/repo.git/', 'repo'],
    ['C:\\git\\repo.git', 'repo'],
    ['/srv/git/.git', ''],
    ['/', ''],
  ])('%s is named %j', (repoPath, name) => {
    expect(repositoryName(repoPath)).toBe(name);
  });

  it('is a single safe component, or refused', () => {
    expect(isSafeComponent('repo')).toBe(true);
    expect(isSafeComponent('..repo')).toBe(true);
    for (const unsafe of ['', '.', '..', 'a/b', 'a\\b', 'b:c', 'a\nb']) expect(isSafeComponent(unsafe)).toBe(false);
  });
});

describe('Spec 2041 — afx workspace setup', () => {
  let root: string;
  let bare: string;
  let home: string;
  let savedEnv: Record<string, string | undefined>;
  const launches: string[] = [];
  const launched = async (workspacePath: string) => {
    launches.push(workspacePath);
    return { ok: true, adopted: true };
  };

  beforeAll(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-setup-')));
    const source = path.join(root, 'source');
    fs.mkdirSync(source);
    git(source, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(source, 'README.md'), 'a repository with no codev/\n');
    git(source, 'add', 'README.md');
    git(source, 'commit', '-q', '-m', 'initial');
    bare = path.join(root, 'repo.git');
    git(root, 'clone', '-q', '--bare', source, bare);
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    spawnSpy.mockClear();
    vi.mocked(logger.error).mockClear();
    launches.length = 0;
    home = fs.mkdtempSync(path.join(root, 'home-'));
    savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const gitCalls = () => spawnSpy.mock.calls.filter(([command]) => command === 'git');

  it('refuses every unsafe source before git runs', async () => {
    const dir = path.join(root, 'never');
    for (const [source, reason] of REFUSED) {
      await expect(workspaceSetup({ repo: source, dir }, { launch: launched })).rejects.toThrow(reason);
    }
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(launches).toEqual([]);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('through the CLI, `ext::sh -c …` exits non-zero and never reaches git', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    try {
      await expect(runAgentFarm(['workspace', 'setup', 'ext::sh -c touch% pwned', path.join(root, 'never')])).rejects.toThrow('exit 1');
    } finally {
      exit.mockRestore();
    }
    expect(vi.mocked(logger.error).mock.calls[0][0]).toMatch(/"ext::" is a remote-helper form/);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('clones a local bare repository into <dir> and launches it', async () => {
    const dir = path.join(root, 'into-dir');
    const result = await workspaceSetup({ repo: bare, dir }, { launch: launched });

    expect(result).toEqual({ path: dir, adopted: true });
    // The clone runs on the machine's own git config, which on Windows checks text out with CRLF.
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toBe('a repository with no codev/\n');
    expect(launches).toEqual([dir]);

    expect(gitCalls()).toHaveLength(1);
    const [command, args, options] = gitCalls()[0] as unknown as [string, string[], { shell?: boolean; env: NodeJS.ProcessEnv }];
    expect(command).toBe('git');
    expect(args).toEqual(gitCloneArgs(bare, dir));
    expect(args).toEqual(['-c', 'protocol.ext.allow=never', 'clone', '--', bare, dir]);
    expect(options.shell).toBe(false);
    expect(options.env.GIT_ALLOW_PROTOCOL).toBe(GIT_ALLOWED_PROTOCOLS);
    expect(GIT_ALLOWED_PROTOCOLS).toBe('https:ssh:file');
    // git's own prompt is off: in an agent's terminal it would wait forever.
    expect(options.env.GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('resolves a relative <dir> against the working directory', async () => {
    const result = await workspaceSetup({ repo: bare, dir: 'relative-dir' }, { launch: launched, cwd: root });
    expect(result.path).toBe(path.join(root, 'relative-dir'));
    expect(fs.existsSync(path.join(root, 'relative-dir', '.git'))).toBe(true);
  });

  it('with no <dir>, clones into machineManager.workspacesDir from the machine config', async () => {
    const workspaces = path.join(root, 'workspaces-from-config');
    fs.mkdirSync(workspaces);
    fs.mkdirSync(path.join(home, '.codev'));
    fs.writeFileSync(path.join(home, '.codev', 'config.json'), JSON.stringify({ machineManager: { workspacesDir: workspaces } }));

    const result = await workspaceSetup({ repo: bare }, { launch: launched });

    expect(result.path).toBe(path.join(workspaces, 'repo'));
    expect(fs.existsSync(path.join(workspaces, 'repo', 'README.md'))).toBe(true);
    expect(launches).toEqual([path.join(workspaces, 'repo')]);
  });

  it('refuses with no <dir> and no machineManager.workspacesDir', async () => {
    await expect(workspaceSetup({ repo: bare }, { launch: launched }))
      .rejects.toThrow(/no <dir> was given and machineManager\.workspacesDir is not set/);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('refuses a workspacesDir that is not absolute', async () => {
    await expect(workspaceSetup({ repo: bare }, { launch: launched, workspacesDir: () => 'relative/workspaces' }))
      .rejects.toThrow(/must be an absolute path/);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('refuses an existing destination, empty or not, and leaves it as it was', async () => {
    const empty = path.join(root, 'existing-empty');
    fs.mkdirSync(empty);
    await expect(workspaceSetup({ repo: bare, dir: empty }, { launch: launched })).rejects.toThrow(/already exists/);
    expect(fs.readdirSync(empty)).toEqual([]);

    const full = path.join(root, 'existing-full');
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, 'keep.txt'), 'kept');
    await expect(workspaceSetup({ repo: bare, dir: full }, { launch: launched })).rejects.toThrow(/already exists/);
    expect(fs.readFileSync(path.join(full, 'keep.txt'), 'utf8')).toBe('kept');

    expect(spawnSpy).not.toHaveBeenCalled();
    expect(launches).toEqual([]);
  });

  it('refuses a derived name that is not a single safe component inside workspacesDir', async () => {
    const workspaces = path.join(root, 'workspaces-unsafe');
    fs.mkdirSync(workspaces);
    const deps = { launch: launched, workspacesDir: () => workspaces };
    for (const repo of [`${root}/..`, `${root}/.git`, 'https://example.com/', 'example.com:a/b:c']) {
      await expect(workspaceSetup({ repo }, deps)).rejects.toThrow(/is not a single safe directory name: pass <dir>/);
    }
    expect(spawnSpy).not.toHaveBeenCalled();
    expect(fs.readdirSync(workspaces)).toEqual([]);
  });

  it('refuses a destination whose parent does not exist', async () => {
    await expect(workspaceSetup({ repo: bare, dir: path.join(root, 'no-such-parent', 'clone') }, { launch: launched }))
      .rejects.toThrow(/does not exist or is not a directory; create it first/);
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it('a failing clone leaves no directory and launches nothing', async () => {
    const dir = path.join(root, 'failed-clone');
    await expect(workspaceSetup({ repo: path.join(root, 'missing.git'), dir }, { launch: launched }))
      .rejects.toThrow(/git clone exited with code \d+\. .*failed-clone was removed and nothing was registered with Tower/);
    expect(gitCalls()).toHaveLength(1);
    expect(fs.existsSync(dir)).toBe(false);
    expect(launches).toEqual([]);
  });

  it('a clone whose launch fails stays, and the error names the path and the launch error', async () => {
    const dir = path.join(root, 'launch-fails');
    const failing = async () => ({ ok: false, error: 'Tower is still starting up. Try again shortly.' });
    const attempt = workspaceSetup({ repo: bare, dir }, { launch: failing });

    await expect(attempt).rejects.toThrow(`Cloned into ${dir}, but launching it failed: Tower is still starting up. Try again shortly.`);
    await expect(attempt).rejects.toThrow(`retry with \`cd ${dir} && afx workspace start\``);
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
  });

  it('through the CLI, a launch with no Tower to answer exits non-zero and keeps the clone', async () => {
    const port = await closedPort();
    const dir = path.join(root, 'cli-no-tower');
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    try {
      await expect(runAgentFarm(['workspace', 'setup', bare, dir, '--port', String(port)])).rejects.toThrow('exit 1');
    } finally {
      exit.mockRestore();
    }
    expect(vi.mocked(logger.error).mock.calls[0][0]).toContain(`Cloned into ${dir}, but launching it failed:`);
    expect(fs.existsSync(path.join(dir, 'README.md'))).toBe(true);
  });
});

/** A loopback port nothing listens on: one the OS just gave out and took back. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
