import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildCodexReviewConfig,
  codexConfigArgs,
  codexSandboxReadArgs,
  configTextSelectsWindowsSandbox,
  describeCodexIsolation,
  pickProbeFile,
  probeCodexSandboxRead,
  resolveWindowsSandboxChoice,
  type CodexLaunch,
} from '../codex-isolation.js';

/** #2037: the reviewer's Windows sandbox selection, and the sandboxed read that checks it. */

describe('configTextSelectsWindowsSandbox', () => {
  it.each([
    ['a [windows] table with sandbox', '[windows]\nsandbox = "elevated"\n'],
    ['a dotted key at the root', 'windows.sandbox = "mxc"\n'],
    ['a quoted dotted key', '"windows".sandbox = "unelevated"\n'],
    ['the active profile\'s windows table', 'profile = "work"\n[profiles.work.windows]\nsandbox = "elevated"\n'],
    ['the active profile\'s dotted key', 'profile = \'work\' # mine\n[profiles.work]\nwindows.sandbox = "mxc"\n'],
    ['an inline windows table (unsure: counts as selected)', 'windows = { allow_mxc = true }\n'],
    ['a legacy feature key in [features]', '[features]\nexperimental_windows_sandbox = true\n'],
    ['a legacy feature key, dotted', 'features.elevated_windows_sandbox = true\n'],
  ])('sees %s', (_name, text) => {
    expect(configTextSelectsWindowsSandbox(text)).toBe(true);
  });

  it.each([
    ['an empty file', ''],
    ['other settings', 'model = "gpt-5.6-sol"\n[features]\napps = false\n'],
    ['a [windows] table without sandbox', '[windows]\nallow_mxc = true\n'],
    ['a commented-out selection', '[windows]\n# sandbox = "elevated"\n'],
    ['sandbox under another table', '[tools]\nsandbox = "x"\nsandbox_mode = "read-only"\n'],
    ['an inactive profile\'s selection', '[profiles.work.windows]\nsandbox = "elevated"\n'],
    ['a profile other than the active one', 'profile = "home"\n[profiles.work.windows]\nsandbox = "elevated"\n'],
  ])('sees no selection in %s', (_name, text) => {
    expect(configTextSelectsWindowsSandbox(text)).toBe(false);
  });
});

describe('resolveWindowsSandboxChoice', () => {
  let ws: string;
  let home: string;
  const env = () => ({ CODEX_HOME: home }) as NodeJS.ProcessEnv;

  beforeEach(() => {
    ws = mkdtempSync(join(tmpdir(), 'codex-2037-ws-'));
    home = join(ws, 'codex-home');
    mkdirSync(home);
  });
  afterEach(() => rmSync(ws, { recursive: true, force: true }));

  it('does nothing off Windows', () => {
    expect(resolveWindowsSandboxChoice(ws, env(), 'darwin')).toEqual({ kind: 'not-windows' });
    expect(resolveWindowsSandboxChoice(ws, env(), 'linux')).toEqual({ kind: 'not-windows' });
  });

  it('selects unelevated on Windows when no config file selects one', () => {
    writeFileSync(join(home, 'config.toml'), 'model = "x"\n');
    expect(resolveWindowsSandboxChoice(ws, env(), 'win32')).toEqual({ kind: 'default', mode: 'unelevated' });
  });

  it("leaves the user's own selection alone, from the user or the project layer", () => {
    writeFileSync(join(home, 'config.toml'), '[windows]\nsandbox = "elevated"\n');
    expect(resolveWindowsSandboxChoice(ws, env(), 'win32')).toEqual({ kind: 'user', source: join(home, 'config.toml') });

    rmSync(join(home, 'config.toml'));
    mkdirSync(join(ws, '.codex'));
    writeFileSync(join(ws, '.codex', 'config.toml'), 'windows.sandbox = "mxc"\n');
    expect(resolveWindowsSandboxChoice(ws, env(), 'win32')).toEqual({ kind: 'user', source: join(ws, '.codex', 'config.toml') });
  });

  it('counts a config file it cannot read as a selection', () => {
    mkdirSync(join(home, 'config.toml'));
    expect(resolveWindowsSandboxChoice(ws, env(), 'win32').kind).toBe('user');
  });

  it('honours the test-only switch', () => {
    expect(resolveWindowsSandboxChoice(ws, { ...env(), CODEV_CODEX_WINDOWS_SANDBOX: 'off' }, 'win32'))
      .toEqual({ kind: 'test-switch-off' });
  });
});

describe('buildCodexReviewConfig and the isolation line', () => {
  it('adds windows.sandbox only for the default choice', () => {
    expect(buildCodexReviewConfig('/r.md', [], { kind: 'default', mode: 'unelevated' }).windows)
      .toEqual({ sandbox: 'unelevated' });
    for (const choice of [
      { kind: 'not-windows' as const },
      { kind: 'user' as const, source: 'c' },
      { kind: 'test-switch-off' as const },
    ]) {
      expect(buildCodexReviewConfig('/r.md', [], choice)).not.toHaveProperty('windows');
    }
  });

  it('says where the Windows selection came from', () => {
    expect(describeCodexIsolation(0)).toBe('[CODEX] isolation: apps off, plugins off, 0 user MCP servers disabled');
    expect(describeCodexIsolation(1, { kind: 'default', mode: 'unelevated' }))
      .toBe('[CODEX] isolation: apps off, plugins off, 1 user MCP server disabled, windows sandbox unelevated (default)');
    expect(describeCodexIsolation(0, { kind: 'user', source: 'C:\\u\\.codex\\config.toml' }))
      .toContain('windows sandbox from your config (C:\\u\\.codex\\config.toml)');
  });
});

describe('the sandboxed read', () => {
  const launch: CodexLaunch = { command: '/bin/codex', args: ['/pkg/codex.js'] };
  const config = buildCodexReviewConfig('/tmp/role.md', ['docs'], { kind: 'default', mode: 'unelevated' });

  it("carries the review's overrides, minus the role file, and the platform's read command", () => {
    expect(codexSandboxReadArgs(launch, '/ws', config, 'README.md', 'win32')).toEqual([
      '/pkg/codex.js', 'sandbox', '-P', ':read-only',
      '-c', 'features.apps=false', '-c', 'features.plugins=false',
      '-c', 'mcp_servers.docs.enabled=false',
      '-c', 'windows.sandbox="unelevated"',
      '-C', '/ws', '--', 'cmd', '/c', 'type', 'README.md',
    ]);
    expect(codexSandboxReadArgs(launch, '/ws', config, 'README.md', 'darwin').slice(-3)).toEqual(['--', 'cat', 'README.md']);
  });

  it('flattens config the way the SDK does', () => {
    expect(codexConfigArgs({ a: { b: true, c: 'x' } })).toEqual(['-c', 'a.b=true', '-c', 'a.c="x"']);
  });

  describe('running it', () => {
    let ws: string;
    beforeEach(() => {
      ws = mkdtempSync(join(tmpdir(), 'codex-2037-probe-'));
    });
    afterEach(() => rmSync(ws, { recursive: true, force: true }));

    // A stand-in for `codex`: exits with the code in FAKE_EXIT, writing a refusal to stderr.
    const fake = (exitCode: number): CodexLaunch => {
      const script = join(ws, 'fake-codex.cjs');
      writeFileSync(script, `process.stderr.write('\\nrejected: blocked by policy\\n'); process.exit(${exitCode});`);
      return { command: process.execPath, args: [script] };
    };

    it('picks the first regular file at the workspace root, ordinary names before dotfiles', () => {
      writeFileSync(join(ws, '.env'), 'SECRET=1');
      mkdirSync(join(ws, 'a-dir'));
      writeFileSync(join(ws, 'b.txt'), 'x');
      writeFileSync(join(ws, 'c.txt'), 'x');
      expect(pickProbeFile(ws)).toBe('b.txt');
    });

    it('reports ok when the read exits 0', () => {
      const launchOk = fake(0);
      expect(probeCodexSandboxRead(launchOk, ws, config, 'darwin')).toEqual({ ok: true, file: 'fake-codex.cjs' });
    });

    it("reports denied with the refusal's first line when the read fails", () => {
      const result = probeCodexSandboxRead(fake(1), ws, config, 'darwin');
      expect(result).toEqual({ ok: false, kind: 'denied', file: 'fake-codex.cjs', detail: '"rejected: blocked by policy"' });
    });

    it('reports could-not-run when the binary does not exist', () => {
      writeFileSync(join(ws, 'README.md'), 'x');
      const result = probeCodexSandboxRead({ command: join(ws, 'no-such-codex'), args: [] }, ws, config, 'darwin');
      expect(result).toMatchObject({ ok: false, kind: 'could-not-run', detail: 'ENOENT' });
    });

    it('reports could-not-run when there is no file to read', () => {
      const result = probeCodexSandboxRead(launch, ws, config, 'darwin');
      expect(result).toMatchObject({ ok: false, kind: 'could-not-run', file: null });
    });
  });
});
