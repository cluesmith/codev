import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildCodexReviewConfig,
  codexConfigArgs,
  codexSandboxReadArgs,
  describeCodexIsolation,
  isUsageError,
  pickProbeFile,
  PROBE_FILE_MAX_BYTES,
  probeCodexSandboxRead,
  type CodexLaunch,
} from '../codex-isolation.js';

/**
 * #2037, shared across platforms: the review's config and isolation line, and the sandboxed read
 * that checks a code review which ran no command. The Windows sandbox selection itself is pinned
 * in windows-codex-sandbox.test.ts.
 */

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
  const config = buildCodexReviewConfig(join(tmpdir(), 'role.md'), ['docs'], { kind: 'default', mode: 'unelevated' });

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

    it('never picks a name cmd.exe could parse as another command, an option-like name, or a file over 1 MB', () => {
      writeFileSync(join(ws, 'a&calc.exe'), 'x');
      writeFileSync(join(ws, 'b c.txt'), 'x');
      writeFileSync(join(ws, 'c%PATH%.txt'), 'x');
      writeFileSync(join(ws, 'd^e.txt'), 'x');
      writeFileSync(join(ws, '--help'), 'x');
      writeFileSync(join(ws, '-n'), 'x');
      writeFileSync(join(ws, 'e-big.bin'), Buffer.alloc(PROBE_FILE_MAX_BYTES + 1));
      expect(pickProbeFile(ws)).toBeNull();
      writeFileSync(join(ws, 'z_safe-1.txt'), 'x');
      expect(pickProbeFile(ws)).toBe('z_safe-1.txt');
    });

    it('reports could-not-run when the binary rejects the command line (an old codex without sandbox or -P)', () => {
      const script = join(ws, 'old-codex.cjs');
      writeFileSync(script, "process.stderr.write(\"error: unexpected argument '-P' found\\n\\nUsage: codex sandbox [OPTIONS]\\n\"); process.exit(2);");
      const result = probeCodexSandboxRead({ command: process.execPath, args: [script] }, ws, config, 'darwin');
      expect(result).toMatchObject({ ok: false, kind: 'could-not-run', detail: '"error: unexpected argument \'-P\' found"' });
      expect(isUsageError('rejected: blocked by policy')).toBe(false);
      expect(isUsageError('cat: x: Operation not permitted')).toBe(false);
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
