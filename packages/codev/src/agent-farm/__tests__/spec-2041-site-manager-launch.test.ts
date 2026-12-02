/**
 * Spec 2041 (R2: the Site Manager runs on any supported harness): the Site Manager's real
 * launch, built for EVERY harness, as Tower's spawn builds it: the shell from the machine
 * config, the role written into the home (`writeSiteManagerRole`), then the command, arguments,
 * environment and role injection (`resolveSiteManagerLaunch`).
 *
 * Found by hand on 2 Dec 2026: an opencode Site Manager failed before opencode was ever spawned.
 * OpenCode's `buildRoleInjection` refuses (it is for architects, whose directory is the person's
 * repository), and the tests had only resolved the opencode shell, never built its launch. Every
 * built-in harness has a row here, and a harness added without one fails the first test.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSiteManagerShell, type SiteManagerShell } from '../utils/config.js';
import { BUILTIN_HARNESSES, OPENCODE_HARNESS, type HarnessProvider } from '../utils/harness.js';
import {
  ensureSiteManagerHome,
  resolveSiteManagerLaunch,
  splitCommand,
  writeHomeRoleFiles,
  writeSiteManagerRole,
  SITE_MANAGER_ROLE_FILE,
  type SiteManagerLaunch,
} from '../servers/site-manager.js';

const ROLE = 'THE SITE MANAGER ROLE';

let root: string;
let home: string;
let skeleton: string;
let smHome: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-launch-'));
  home = path.join(root, 'home');
  skeleton = path.join(root, 'skeleton');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(skeleton, 'roles'), { recursive: true });
  fs.writeFileSync(path.join(skeleton, 'roles', 'site-manager.md'), ROLE);
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEV_SKIP_RESUME: process.env.CODEV_SKIP_RESUME };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.CODEV_SKIP_RESUME;
  smHome = ensureSiteManagerHome(path.join(root, 'agent-farm'));
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** Tower's spawn, up to the point where it hands the command to the shellper. */
function buildLaunch(shell: SiteManagerShell): { command: string; launch: SiteManagerLaunch; roleFile: string } {
  const role = writeSiteManagerRole(smHome, { homeDir: home, skeletonDir: skeleton });
  const launch = resolveSiteManagerLaunch({ shell, home: smHome, role, storedSessionId: null, foreignHolder: false, homeDir: home });
  return { command: splitCommand(shell.command).command, launch, roleFile: role.file };
}

/** The files in the home besides the role file, with their contents. */
function homeFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of fs.readdirSync(smHome)) {
    if (name === SITE_MANAGER_ROLE_FILE) continue;
    out[name] = fs.readFileSync(path.join(smHome, name), 'utf-8');
  }
  return out;
}

type Row = {
  config: Parameters<typeof resolveSiteManagerShell>[0];
  /** What the launch must be: command, arguments (with any pinned session id), environment and files. */
  expect: (built: { command: string; launch: SiteManagerLaunch; roleFile: string }) => void;
};

/** Every built-in harness, as a Site Manager configured for it is launched. */
const BUILTIN_ROWS: Record<string, Row> = {
  claude: {
    config: { shell: { siteManager: 'claude' } },
    expect: ({ command, launch }) => {
      expect(command).toBe('claude');
      expect(launch.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      expect(launch.args).toEqual([...BUILTIN_HARNESSES.claude.session!.newSessionArgs(launch.sessionId!), '--append-system-prompt', ROLE]);
      expect(launch.env).toEqual({});
      expect(homeFiles()).toEqual({});
    },
  },
  codex: {
    config: { shell: { siteManager: 'codex' } },
    expect: ({ command, launch, roleFile }) => {
      expect(command).toBe('codex');
      expect(launch.sessionId).toBeNull();
      expect(launch.args).toEqual(['-c', `model_instructions_file=${roleFile}`]);
      expect(launch.env).toEqual({});
      expect(homeFiles()).toEqual({});
    },
  },
  opencode: {
    config: { shell: { siteManager: 'opencode' } },
    expect: ({ command, launch }) => {
      expect(command).toBe('opencode');
      expect(launch.sessionId).toBeNull();
      // No role arguments: OpenCode reads its role from opencode.json in its working directory.
      expect(launch.args).toEqual([]);
      expect(launch.env).toEqual({});
      expect(JSON.parse(homeFiles()['opencode.json'])).toEqual({ instructions: [SITE_MANAGER_ROLE_FILE] });
      expect(Object.keys(homeFiles())).toEqual(['opencode.json']);
    },
  },
};

describe('the Site Manager launch, for every harness', () => {
  it('has a row for every built-in harness', () => {
    expect(Object.keys(BUILTIN_ROWS).sort()).toEqual(Object.keys(BUILTIN_HARNESSES).sort());
  });

  for (const [name, row] of Object.entries(BUILTIN_ROWS)) {
    it(`${name}: builds the real launch, with the role given to the harness`, () => {
      const shell = resolveSiteManagerShell(row.config);
      expect(shell.harnessName).toBe(name);
      expect(shell.harness).toBe(BUILTIN_HARNESSES[name]);
      row.expect(buildLaunch(shell));
    });
  }

  it('a custom harness from the machine config: its role arguments, after the configured flags', () => {
    const shell = resolveSiteManagerShell({
      shell: { siteManager: 'mytool --quiet', siteManagerHarness: 'mytool' },
      harness: { mytool: { roleArgs: ['--system-file', '${ROLE_FILE}'], roleScriptFragment: '' } },
    });
    const { command, launch, roleFile } = buildLaunch(shell);
    expect(command).toBe('mytool');
    expect(launch.args).toEqual(['--quiet', '--system-file', roleFile]);
    expect(homeFiles()).toEqual({});
  });

  it('a harness that cannot take the role stops the launch with the Site Manager\'s reason, its own kept as the cause', () => {
    const refusing: HarnessProvider = {
      buildRoleInjection: () => { throw new Error('X is only supported as a builder shell, not as an architect shell.'); },
      buildScriptRoleInjection: () => ({ fragment: '', env: {} }),
    };
    const shell: SiteManagerShell = { command: 'xtool', harness: refusing, harnessName: 'xtool' };
    let caught: Error | undefined;
    try {
      buildLaunch(shell);
    } catch (err) {
      caught = err as Error;
    }
    expect(caught?.message).toMatch(/^the Site Manager cannot run on the xtool harness, which has no way to take its role/);
    expect(caught?.message).toContain('shell.siteManagerHarness');
    expect(caught?.message).not.toMatch(/architect|builder/);
    expect((caught?.cause as Error).message).toMatch(/not as an architect shell/);
  });
});

describe('OpenCode: role files in the Site Manager\'s home only', () => {
  it('a person\'s opencode.json in the home keeps its keys and instructions, with the role added', () => {
    fs.writeFileSync(path.join(smHome, 'opencode.json'), JSON.stringify({ model: 'local/x', instructions: ['notes.md'] }));
    buildLaunch(resolveSiteManagerShell({ shell: { siteManager: 'opencode' } }));
    expect(JSON.parse(fs.readFileSync(path.join(smHome, 'opencode.json'), 'utf-8')))
      .toEqual({ model: 'local/x', instructions: ['notes.md', SITE_MANAGER_ROLE_FILE] });
    // A second launch adds nothing twice.
    buildLaunch(resolveSiteManagerShell({ shell: { siteManager: 'opencode' } }));
    expect(JSON.parse(fs.readFileSync(path.join(smHome, 'opencode.json'), 'utf-8')).instructions)
      .toEqual(['notes.md', SITE_MANAGER_ROLE_FILE]);
  });

  it('an opencode.json that is not a JSON object stops the launch, naming it, and is left as it was', () => {
    const file = path.join(smHome, 'opencode.json');
    for (const bad of ['{ not json', '[1, 2]']) {
      fs.writeFileSync(file, bad);
      expect(() => buildLaunch(resolveSiteManagerShell({ shell: { siteManager: 'opencode' } }))).toThrow(file);
      expect(fs.readFileSync(file, 'utf-8')).toBe(bad);
    }
  });

  it('writeHomeRoleFiles writes a file that is not JSON as given', () => {
    writeHomeRoleFiles(smHome, [{ relativePath: path.join('sub', 'role.txt'), content: 'R' }]);
    expect(fs.readFileSync(path.join(smHome, 'sub', 'role.txt'), 'utf-8')).toBe('R');
  });

  it('an architect on OpenCode is still refused, and a builder worktree still gets the same opencode.json', () => {
    expect(() => OPENCODE_HARNESS.buildRoleInjection('r', '/w/.architect-role.md')).toThrow(/not as an architect shell/);
    expect(OPENCODE_HARNESS.getWorktreeFiles!('r', '/w/.builder-role.md', '/w')).toEqual([{
      relativePath: 'opencode.json',
      content: '{\n  "instructions": [\n    ".builder-role.md"\n  ]\n}\n',
    }]);
  });
});
