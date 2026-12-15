/**
 * Spec 2296: the Machine Manager's role must fit the command line Windows allows its shellper.
 *
 * On Windows a shellper starts as `node shellper-main.js <JSON config>` (`terminal/session-manager.ts`), and that
 * config carries the Machine Manager's arguments, its whole role among them as `--append-system-prompt <role>`,
 * and its whole environment. Windows refuses a command line longer than 32,767 characters, and the Machine Manager
 * then fails to start with `spawn ENAMETOOLONG`. A role grown to 17.5 KB did exactly that on the Windows runner,
 * where the environment is large; main's 12.5 KB role started there. So the role holds judgment, and how a
 * message reads and how `afx notify` behaves are in the afx skill, which Tower writes into the Machine Manager's
 * directory instead.
 *
 * This test goes when the limit does: once the shellper's config no longer travels on its command line (#1697).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withPtyTerminalType } from '../../lib/agent-env.js';
import { quoteWindowsArg } from '../../lib/platform/windows/command-line.js';
import { machineManagerEnv, writeMachineManagerRole } from '../servers/machine-manager.js';
import { CLAUDE_HARNESS } from '../utils/harness.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SKELETON = path.join(REPO_ROOT, 'codev-skeleton');

/** The longest command line Windows takes, in characters (CreateProcess's lpCommandLine). */
const WINDOWS_COMMAND_LINE_LIMIT = 32_767;

/**
 * An environment a little larger than the Windows runner's, measured as the shellper's config carries it (JSON).
 * The runner's own took 13,814 characters of the command line there. A role that leaves less room than this fails
 * here, on any machine, before a Windows run finds it.
 */
const LARGE_ENVIRONMENT_JSON = 15_000;

/**
 * The shipped role, as Tower writes it for a launch with no override, with the line endings it ships with (LF).
 * A Windows checkout with `core.autocrlf` reads the role with CRLF: one character more a line, which costs two on
 * the command line, where JSON writes each CR as `\r`, about 500 for this role. An installed package has LF, so the
 * room a Windows run prints from a checkout is less than an installed Tower has.
 */
function shippedRole(): { content: string; file: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-role-size-'));
  try {
    const role = writeMachineManagerRole(home, { homeDir: path.join(home, 'no-override'), skeletonDir: SKELETON });
    return { ...role, content: role.content.replace(/\r\n/g, '\n') };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/** The shellper's command line for the Machine Manager on Windows, built as `session-manager.ts` builds it. */
function shellperCommandLine(role: { content: string; file: string }, env: Record<string, string>): string {
  const user = 'C:\\Users\\runneradmin';
  const injection = CLAUDE_HARNESS.buildRoleInjection(role.content, `${user}\\.agent-farm\\machine-manager\\.machine-manager-role.md`);
  const config = {
    command: `${user}\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`,
    args: [...injection.args, '--settings', `${user}\\.agent-farm\\machine-manager\\.claude\\codev-lifecycle-settings.json`],
    cwd: `${user}\\.agent-farm\\machine-manager`,
    env: withPtyTerminalType(env),
    cols: 200,
    rows: 50,
    socketPath: '\\\\.\\pipe\\codev-shellper-runneradmin-00000000-0000-4000-8000-000000000000',
    socketDir: `${user}\\.codev\\run`,
    sessionId: '00000000-0000-4000-8000-000000000000',
    deferPty: true,
  };
  return [
    'C:\\Program Files\\nodejs\\node.exe',
    `${user}\\AppData\\Roaming\\npm\\node_modules\\@cluesmith\\codev\\dist\\terminal\\shellper-main.js`,
    JSON.stringify(config),
  ].map(quoteWindowsArg).join(' ');
}

/** A Windows environment whose JSON is `size` characters: tool paths, as a runner's are. */
function largeEnvironment(size: number): Record<string, string> {
  const env: Record<string, string> = {};
  for (let i = 0; JSON.stringify(env).length < size; i++) {
    env[`TOOL_${String(i).padStart(4, '0')}_HOME`] = `C:\\hostedtoolcache\\windows\\tool-${i}\\1.0.0\\x64\\bin`;
  }
  return env;
}

describe("Spec 2296: the Machine Manager's role fits Windows' command line, with its environment", () => {
  const role = shippedRole();

  it('with an environment as large as the Windows runner\'s', () => {
    const line = shellperCommandLine(role, largeEnvironment(LARGE_ENVIRONMENT_JSON));
    expect(line.length, `the shellper's command line is ${line.length} characters, with a ${role.content.length}-character role`)
      .toBeLessThanOrEqual(WINDOWS_COMMAND_LINE_LIMIT);
  });

  it("with this machine's own environment, as Tower would give it to the Machine Manager", () => {
    const env = machineManagerEnv(process.env, 4100);
    const line = shellperCommandLine(role, env);
    const withNone = shellperCommandLine(role, {}).length;
    // On the Windows runner this is the figure that counts; printed so a run says how much room is left.
    console.log(`[spec-2296 role size] role ${role.content.length} chars as shipped (LF); command line ${line.length} of ${WINDOWS_COMMAND_LINE_LIMIT}; `
      + `environment takes ${line.length - withNone}; room left ${WINDOWS_COMMAND_LINE_LIMIT - line.length}`);
    expect(line.length).toBeLessThanOrEqual(WINDOWS_COMMAND_LINE_LIMIT);
  });

  it('the guard catches the role that did not start on the runner', () => {
    // 17.5 KB, as this work's role first was: over the limit with the large environment.
    const grown = { ...role, content: role.content + 'x'.repeat(17_502 - role.content.length) };
    expect(shellperCommandLine(grown, largeEnvironment(LARGE_ENVIRONMENT_JSON)).length).toBeGreaterThan(WINDOWS_COMMAND_LINE_LIMIT);
  });
});
