import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configTextSelectsWindowsSandbox } from '../windows/codex-sandbox.js';
import { resolveWindowsSandboxChoice } from '../codex-isolation.js';

/**
 * #2037, Windows branch: the codex reviewer's Windows sandbox selection
 * (`consult/windows/codex-sandbox.ts`), driven through the shared entry point with the platform
 * passed in, so it runs on any host.
 */

describe('configTextSelectsWindowsSandbox', () => {
  it.each([
    ['a [windows] table with sandbox', '[windows]\nsandbox = "elevated"\n'],
    ['a dotted key at the root', 'windows.sandbox = "mxc"\n'],
    ['a quoted dotted key', '"windows".sandbox = "unelevated"\n'],
    ['the active profile\'s windows table', 'profile = "work"\n[profiles.work.windows]\nsandbox = "elevated"\n'],
    ['the active profile\'s dotted key', 'profile = \'work\' # mine\n[profiles.work]\nwindows.sandbox = "mxc"\n'],
    ['an inline windows table (unsure: counts as selected)', 'windows = { allow_mxc = true }\n'],
    ['experimental_windows_sandbox = true in [features]', '[features]\nexperimental_windows_sandbox = true\n'],
    ['elevated_windows_sandbox = true, dotted', 'features.elevated_windows_sandbox = true\n'],
    ['the enable_experimental_windows_sandbox alias = true', '[features]\nenable_experimental_windows_sandbox = true # old\n'],
    ['a legacy key in the active profile\'s features', 'profile = "w"\n[profiles.w.features]\nelevated_windows_sandbox = true\n'],
  ])('sees %s', (_name, text) => {
    expect(configTextSelectsWindowsSandbox(text)).toBe(true);
  });

  it.each([
    ['an empty file', ''],
    ['other settings', 'model = "gpt-5.6-sol"\n[features]\napps = false\n'],
    ['a [windows] table without sandbox', '[windows]\nallow_mxc = true\n'],
    ['a commented-out selection', '[windows]\n# sandbox = "elevated"\n'],
    ['sandbox under another table', '[tools]\nsandbox = "x"\nsandbox_mode = "read-only"\n'],
    ['experimental_windows_sandbox = false', '[features]\nexperimental_windows_sandbox = false\n'],
    ['elevated_windows_sandbox = false, dotted', 'features.elevated_windows_sandbox = false\n'],
    ['enable_experimental_windows_sandbox = false', '[features]\nenable_experimental_windows_sandbox = false\n'],
    ['a legacy-named key outside [features]', '[tools]\nexperimental_windows_sandbox = true\n'],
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

