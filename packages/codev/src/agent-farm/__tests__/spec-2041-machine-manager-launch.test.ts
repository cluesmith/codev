/**
 * Spec 2041 (R2: the Machine Manager runs on any supported harness): the Machine Manager's real
 * launch, built for EVERY harness, as Tower's spawn builds it: the shell from the machine
 * config, the role and skills written into the home (`prepareMachineManagerHome`), then the command, arguments,
 * environment and role injection (`resolveMachineManagerLaunch`).
 *
 * Found by hand on 2 Dec 2026: an opencode Machine Manager failed before opencode was ever spawned.
 * OpenCode's `buildRoleInjection` refuses (it is for architects, whose directory is the person's
 * repository), and the tests had only resolved the opencode shell, never built its launch. Every
 * built-in harness has a row here, and a harness added without one fails the first test.
 *
 * The home also gets the package's `afx` and `codev` skills, by codev init's copier, and the
 * package's role says what Codev is (the owner's request, 2 Dec): checked per harness against
 * the package itself, not a stand-in.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveMachineManagerShell, type MachineManagerShell } from '../utils/config.js';
import { BUILTIN_HARNESSES, OPENCODE_HARNESS, toShellPath, type HarnessProvider } from '../utils/harness.js';
import {
  ensureMachineManagerHome,
  prepareMachineManagerHome,
  resolveMachineManagerLaunch,
  splitCommand,
  writeHomeRoleFiles,
  MACHINE_MANAGER_ROLE_FILE,
  MACHINE_MANAGER_SKILLS,
  type MachineManagerLaunch,
} from '../servers/machine-manager.js';
import { SKILL_PROVIDERS } from '../../lib/scaffold.js';
import { getSkeletonDir } from '../../lib/skeleton.js';
import { hashSkillDir, skillRelDir } from '../../lib/skill-refresh.js';
import { lifecycleReporterDir, LIFECYCLE_REPORTER_SETTINGS_NAME } from '../utils/lifecycle-reporter.js';

const ROLE = 'THE MACHINE MANAGER ROLE';
/** Spec 2245: the reporter's settings, installed in the test run's sandboxed agent-farm directory. */
// The harness hands --settings a forward-slash path (toShellPath, #1658): on Windows, not path.join's spelling.
const REPORTER_SETTINGS = toShellPath(path.join(lifecycleReporterDir(), LIFECYCLE_REPORTER_SETTINGS_NAME));
/** The stand-in package's copy of one skill. */
const skillText = (provider: string, name: string) => `THE ${provider} ${name} SKILL`;

let root: string;
let home: string;
let skeleton: string;
let mmHome: string;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-launch-'));
  home = path.join(root, 'home');
  skeleton = path.join(root, 'skeleton');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(skeleton, 'roles'), { recursive: true });
  fs.writeFileSync(path.join(skeleton, 'roles', 'machine-manager.md'), ROLE);
  for (const provider of SKILL_PROVIDERS) {
    // Every skill the package ships, so the copy is seen to take only the Machine Manager's.
    for (const name of [...MACHINE_MANAGER_SKILLS, 'porch']) {
      const dir = path.join(skeleton, skillRelDir(provider, name));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), skillText(provider, name));
    }
  }
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEV_SKIP_RESUME: process.env.CODEV_SKIP_RESUME };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.CODEV_SKIP_RESUME;
  mmHome = ensureMachineManagerHome(path.join(root, 'agent-farm'));
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

/** Tower's spawn, up to the point where it hands the command to the shellper. */
function buildLaunch(shell: MachineManagerShell): { command: string; launch: MachineManagerLaunch; roleFile: string } {
  const role = prepareMachineManagerHome(mmHome, { homeDir: home, skeletonDir: skeleton });
  const launch = resolveMachineManagerLaunch({ shell, home: mmHome, role, storedSessionId: null, foreignHolder: false, homeDir: home });
  return { command: splitCommand(shell.command).command, launch, roleFile: role.file };
}

/** The files at the top of the home besides the role file, with their contents (skills apart). */
function homeFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of fs.readdirSync(mmHome)) {
    if (name === MACHINE_MANAGER_ROLE_FILE || !fs.statSync(path.join(mmHome, name)).isFile()) continue;
    out[name] = fs.readFileSync(path.join(mmHome, name), 'utf-8');
  }
  return out;
}

/** Each provider's skills in the home, by name. */
function homeSkills(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const provider of SKILL_PROVIDERS) {
    const dir = path.join(mmHome, `.${provider}`, 'skills');
    out[provider] = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }
  return out;
}

/** Where each harness reads them: the providers codev init installs for a project. */
const EXPECTED_SKILLS = Object.fromEntries(SKILL_PROVIDERS.map((p) => [p, [...MACHINE_MANAGER_SKILLS].sort()]));

type Row = {
  config: Parameters<typeof resolveMachineManagerShell>[0];
  /** What the launch must be: command, arguments (with any pinned session id), environment and files. */
  expect: (built: { command: string; launch: MachineManagerLaunch; roleFile: string }) => void;
};

/** Every built-in harness, as a Machine Manager configured for it is launched. */
const BUILTIN_ROWS: Record<string, Row> = {
  claude: {
    config: { shell: { machineManager: 'claude' } },
    expect: ({ command, launch }) => {
      expect(command).toBe('claude');
      expect(launch.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      // Spec 2245: the lifecycle reporter rides on the Machine Manager's launch, after its role.
      expect(launch.args).toEqual([
        ...BUILTIN_HARNESSES.claude.session!.newSessionArgs(launch.sessionId!), '--append-system-prompt', ROLE,
        '--settings', REPORTER_SETTINGS,
      ]);
      expect(launch.env).toEqual({});
      expect(homeFiles()).toEqual({});
    },
  },
  codex: {
    config: { shell: { machineManager: 'codex' } },
    expect: ({ command, launch, roleFile }) => {
      expect(command).toBe('codex');
      expect(launch.sessionId).toBeNull();
      expect(launch.args).toEqual(['-c', `model_instructions_file=${roleFile}`]);
      expect(launch.env).toEqual({});
      expect(homeFiles()).toEqual({});
    },
  },
  opencode: {
    config: { shell: { machineManager: 'opencode' } },
    expect: ({ command, launch }) => {
      expect(command).toBe('opencode');
      expect(launch.sessionId).toBeNull();
      // No role arguments: OpenCode reads its role from opencode.json in its working directory.
      expect(launch.args).toEqual([]);
      expect(launch.env).toEqual({});
      expect(JSON.parse(homeFiles()['opencode.json'])).toEqual({ instructions: [MACHINE_MANAGER_ROLE_FILE] });
      expect(Object.keys(homeFiles())).toEqual(['opencode.json']);
    },
  },
};

describe('the Machine Manager launch, for every harness', () => {
  it('has a row for every built-in harness', () => {
    expect(Object.keys(BUILTIN_ROWS).sort()).toEqual(Object.keys(BUILTIN_HARNESSES).sort());
  });

  for (const [name, row] of Object.entries(BUILTIN_ROWS)) {
    it(`${name}: builds the real launch, with the role given to the harness`, () => {
      const shell = resolveMachineManagerShell(row.config);
      expect(shell.harnessName).toBe(name);
      expect(shell.harness).toBe(BUILTIN_HARNESSES[name]);
      row.expect(buildLaunch(shell));
      // The afx and codev skills, and no other, copied from the package into the home.
      expect(homeSkills()).toEqual(EXPECTED_SKILLS);
      for (const provider of SKILL_PROVIDERS) {
        for (const skill of MACHINE_MANAGER_SKILLS) {
          expect(fs.readFileSync(path.join(mmHome, skillRelDir(provider, skill), 'SKILL.md'), 'utf-8')).toBe(skillText(provider, skill));
        }
      }
    });

    it(`${name}: with the package's own role and skills, the role says what Codev is and the skills are the package's`, () => {
      const shell = resolveMachineManagerShell(row.config);
      // No stand-in: the installed package's role and skills, as Tower launches it.
      const role = prepareMachineManagerHome(mmHome, { homeDir: home });
      // The launch builds with it, and the role file every harness is pointed at carries the section.
      resolveMachineManagerLaunch({ shell, home: mmHome, role, storedSessionId: null, foreignHolder: false, homeDir: home });
      expect(fs.readFileSync(role.file, 'utf-8')).toBe(role.content);
      const what = role.content.indexOf('## What Codev is');
      expect(what).toBeGreaterThan(0);
      expect(what).toBeLessThan(role.content.indexOf('## What you are responsible for'));
      for (const term of ['A workspace', 'An architect', 'A builder', '`porch`', 'Gates', 'Tower', 'Codev Cloud', 'global.db', '~/.codev/config.json', '.codev/config.json', 'CLAUDE.md']) {
        expect(role.content.slice(what), term).toContain(term);
      }
      expect(homeSkills()).toEqual(EXPECTED_SKILLS);
      for (const provider of SKILL_PROVIDERS) {
        for (const skill of MACHINE_MANAGER_SKILLS) {
          const rel = skillRelDir(provider, skill);
          expect(hashSkillDir(path.join(mmHome, rel)), rel).toBe(hashSkillDir(path.join(getSkeletonDir(), rel)));
        }
      }
    });
  }

  it('every launch refreshes the skills: an edited or stale copy is replaced by the package\'s', () => {
    const shell = resolveMachineManagerShell({ shell: { machineManager: 'claude' } });
    buildLaunch(shell);
    const copy = path.join(mmHome, skillRelDir('claude', 'afx'), 'SKILL.md');
    fs.writeFileSync(copy, 'EDITED');
    buildLaunch(shell);
    expect(fs.readFileSync(copy, 'utf-8')).toBe(skillText('claude', 'afx'));
  });

  it('a skill missing from the package stops the launch with the reason, and no skill is copied', () => {
    fs.rmSync(path.join(skeleton, skillRelDir('codex', 'codev')), { recursive: true });
    const shell = resolveMachineManagerShell({ shell: { machineManager: 'claude' } });
    expect(() => buildLaunch(shell)).toThrow("the Machine Manager's codev skill (.codex/skills/codev/SKILL.md) was not found in the installed package");
    expect(homeSkills()).toEqual({ claude: [], codex: [] });
  });

  it('a custom harness from the machine config: its role arguments, after the configured flags', () => {
    const shell = resolveMachineManagerShell({
      shell: { machineManager: 'mytool --quiet', machineManagerHarness: 'mytool' },
      harness: { mytool: { roleArgs: ['--system-file', '${ROLE_FILE}'], roleScriptFragment: '' } },
    });
    const { command, launch, roleFile } = buildLaunch(shell);
    expect(command).toBe('mytool');
    expect(launch.args).toEqual(['--quiet', '--system-file', roleFile]);
    expect(homeFiles()).toEqual({});
  });

  it('a harness that cannot take the role stops the launch with the Machine Manager\'s reason, its own kept as the cause', () => {
    const refusing: HarnessProvider = {
      buildRoleInjection: () => { throw new Error('X is only supported as a builder shell, not as an architect shell.'); },
      buildScriptRoleInjection: () => ({ fragment: '', env: {} }),
    };
    const shell: MachineManagerShell = { command: 'xtool', harness: refusing, harnessName: 'xtool' };
    let caught: Error | undefined;
    try {
      buildLaunch(shell);
    } catch (err) {
      caught = err as Error;
    }
    expect(caught?.message).toMatch(/^the Machine Manager cannot run on the xtool harness, which has no way to take its role/);
    expect(caught?.message).toContain('shell.machineManagerHarness');
    expect(caught?.message).not.toMatch(/architect|builder/);
    expect((caught?.cause as Error).message).toMatch(/not as an architect shell/);
  });
});

describe('OpenCode: role files in the Machine Manager\'s home only', () => {
  it('a person\'s opencode.json in the home keeps its keys and instructions, with the role added', () => {
    fs.writeFileSync(path.join(mmHome, 'opencode.json'), JSON.stringify({ model: 'local/x', instructions: ['notes.md'] }));
    buildLaunch(resolveMachineManagerShell({ shell: { machineManager: 'opencode' } }));
    expect(JSON.parse(fs.readFileSync(path.join(mmHome, 'opencode.json'), 'utf-8')))
      .toEqual({ model: 'local/x', instructions: ['notes.md', MACHINE_MANAGER_ROLE_FILE] });
    // A second launch adds nothing twice.
    buildLaunch(resolveMachineManagerShell({ shell: { machineManager: 'opencode' } }));
    expect(JSON.parse(fs.readFileSync(path.join(mmHome, 'opencode.json'), 'utf-8')).instructions)
      .toEqual(['notes.md', MACHINE_MANAGER_ROLE_FILE]);
  });

  it('an opencode.json that is not a JSON object stops the launch, naming it, and is left as it was', () => {
    const file = path.join(mmHome, 'opencode.json');
    for (const bad of ['{ not json', '[1, 2]']) {
      fs.writeFileSync(file, bad);
      expect(() => buildLaunch(resolveMachineManagerShell({ shell: { machineManager: 'opencode' } }))).toThrow(file);
      expect(fs.readFileSync(file, 'utf-8')).toBe(bad);
    }
  });

  it('writeHomeRoleFiles writes a file that is not JSON as given', () => {
    writeHomeRoleFiles(mmHome, [{ relativePath: path.join('sub', 'role.txt'), content: 'R' }]);
    expect(fs.readFileSync(path.join(mmHome, 'sub', 'role.txt'), 'utf-8')).toBe('R');
  });

  it('an architect on OpenCode is still refused, and a builder worktree still gets the same opencode.json', () => {
    expect(() => OPENCODE_HARNESS.buildRoleInjection('r', '/w/.architect-role.md')).toThrow(/not as an architect shell/);
    expect(OPENCODE_HARNESS.getWorktreeFiles!('r', '/w/.builder-role.md', '/w')).toEqual([{
      relativePath: 'opencode.json',
      content: '{\n  "instructions": [\n    ".builder-role.md"\n  ]\n}\n',
    }]);
  });
});
