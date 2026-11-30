/**
 * The live check for #2021 on the codex lane: a project-layer MCP server is not started by a review.
 *
 * The fixture is a git repo whose `.codex/config.toml` defines a stdio server that writes a marker
 * file when it is started. Codex reads a project's config only when the project is trusted, so a
 * wrapper around the bundled CLI (`consult.codexPath`) trusts the fixture with a `--config`
 * override, for these runs only. Nothing in the developer's Codex home changes.
 *
 * OPT-IN ONLY: it runs the real bundled Codex CLI on the developer's login, one short turn.
 *
 *   CODEV_ALLOW_REAL_CODEX=1 pnpm --filter @cluesmith/codev test:e2e:cli
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { realCodexOptIn } from '../../lib/test-env.js';
import { resolveCodexBinary, runCodexConsultation } from '../../commands/consult/index.js';
import { describeCodexIsolation, listCodexMcpServers } from '../../commands/consult/codex-isolation.js';

const SERVER = 'review_marker';

// The wrapper is a #!/bin/sh script, and the trust override needs a path with no `.` in it.
describe.skipIf(!realCodexOptIn() || process.platform === 'win32')('codex review lane: a project-layer MCP server is not started (#2021)', () => {
  it('disables the project-layer server, and the server is not started', async () => {
    const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-isolation-')));
    expect(scratch).not.toContain('.');
    const repo = path.join(scratch, 'repo');
    const marker = path.join(scratch, 'MARKER');
    try {
      fs.mkdirSync(path.join(repo, '.codex'), { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: repo });
      fs.writeFileSync(
        path.join(repo, '.codex', 'config.toml'),
        `[mcp_servers.${SERVER}]\ncommand = "/bin/sh"\nargs = ["-c", ${JSON.stringify(`touch '${marker}'`)}]\n`,
      );

      const bundled = resolveCodexBinary(scratch).launch;
      const wrapper = path.join(scratch, 'codex-trusting-fixture');
      fs.writeFileSync(
        wrapper,
        `#!/bin/sh\nexec ${[bundled.command, ...bundled.args].map((a) => JSON.stringify(a)).join(' ')} ` +
          `-c ${JSON.stringify(`projects.${repo}.trust_level=trusted`)} "$@"\n`,
      );
      fs.chmodSync(wrapper, 0o755);
      fs.mkdirSync(path.join(repo, '.codev'));
      fs.writeFileSync(path.join(repo, '.codev', 'config.json'), JSON.stringify({ consult: { codexPath: wrapper } }));

      // Control: the fixture's project layer is live, and the listing names its server.
      // The developer's own servers are listed too, so the count is whatever the listing reports.
      const listed = listCodexMcpServers({ command: wrapper, args: [] }, repo);
      expect(listed).toContain(SERVER);
      expect(fs.existsSync(marker)).toBe(false);

      const stderr: string[] = [];
      const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        stderr.push(args.map(String).join(' '));
      });
      const outputPath = path.join(scratch, 'review.md');
      try {
        await runCodexConsultation('Reply with the single word OK and nothing else.', 'You are a terse assistant.', repo, outputPath);
      } finally {
        errorSpy.mockRestore();
      }
      console.error(stderr.filter((line) => line.startsWith('[CODEX]')).join('\n'));

      expect(stderr).toContain(describeCodexIsolation(listed.length));
      expect(fs.readFileSync(outputPath, 'utf-8').trim()).not.toBe('');
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }, 300_000);
});
