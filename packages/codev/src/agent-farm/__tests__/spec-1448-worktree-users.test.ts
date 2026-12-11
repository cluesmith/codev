/**
 * Spec 1448 — what uses a builder worktree (part 3 of afx cleanup's rule), on hand-built process
 * tables: no live process, no Tower, no file system. Every case passes `host` explicitly, so the
 * POSIX tables read the same on a Windows runner.
 */

import { describe, expect, it } from 'vitest';
import type { ProcessCensusEntry } from '../../lib/platform/processes.js';
import { parseLsofCwds } from '../../lib/platform/posix/processes.js';
import {
  classifyWorktreeUsers,
  commandLineNames,
  commandText,
  integrationPathsSetting,
  isPathInside,
  parseTerminalList,
  type LiveTerminal,
  type TerminalsRead,
  type UsersInput,
} from '../lib/worktree-users.js';
import { posixProgram } from '../../terminal/__tests__/census-fixtures.js';

const WT = '/ws/.builders/air-17';
const SELF = 9999;

const entry = (pid: number, ppid: number, cmdline: string): ProcessCensusEntry => ({ pid, ppid, rssKb: 1, cmdline, program: posixProgram(cmdline) });
const shellper = (pid: number, cwd: string, ppid = 1): ProcessCensusEntry =>
  entry(pid, ppid, `node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify({ command: 'claude', args: [], cwd, socketPath: `/s/shellper-${pid}.sock` })}`);
const terminal = (id: string, pid: number, label: string): LiveTerminal => ({ id, pid, label });

const LAUNCHD = entry(1, 0, '/sbin/launchd');
// Tower's daemon, a parent of shellpers and nothing more here. Its command line is not the real
// one: Spec 2041's launcher scan reads any test naming Tower's server script as one starting it.
const TOWER = entry(50, 1, 'node codev-tower-daemon');

function input(overrides: Partial<UsersInput>): UsersInput {
  return {
    census: [LAUNCHD, TOWER],
    cwds: new Map(),
    worktree: WT,
    worktreeReal: WT,
    terminals: { ok: true, terminals: [] },
    ownTerminalId: null,
    recordedOwnPid: null,
    selfPid: SELF,
    host: 'posix',
    ...overrides,
  };
}

describe('Spec 1448 — path boundaries', () => {
  const at = { worktree: WT, worktreeReal: WT, host: 'posix' as const };

  it.each([
    ['the worktree itself', `vim ${WT}`],
    ['a file inside it', `node ${WT}/dist/server.js --port 3000`],
    ['a quoted path', `sh -c "cd '${WT}/src' && make"`],
    ['an option value', `tsc --project=${WT}/tsconfig.json`],
    ['a JSON config', `{"cwd":"${WT}","x":1}`],
  ])('names it: %s', (_name, cmdline) => {
    expect(commandLineNames(cmdline, at)).toBe(true);
  });

  it.each([
    ['a longer sibling name', `ls ${WT}09/src`],
    ['a sibling with a suffix', `ls ${WT}.bak`],
    ['the tail of a longer path', `ls /other${WT}`],
    ['nothing of it', 'node /ws/dist/server.js'],
  ])('does not name it: %s', (_name, cmdline) => {
    expect(commandLineNames(cmdline, at)).toBe(false);
  });

  it('Windows: either slash, any case, and the JSON-escaped form', () => {
    const win = { worktree: 'C:\\ws\\.builders\\air-17', worktreeReal: 'c:\\ws\\.builders\\air-17', host: 'win32' as const };
    expect(commandLineNames('"C:\\WS\\.builders\\air-17\\node_modules\\.bin\\vite.cmd" dev', win)).toBe(true);
    expect(commandLineNames('node c:/ws/.builders/air-17/server.js', win)).toBe(true);
    expect(commandLineNames('{"cwd":"C:\\\\ws\\\\.builders\\\\air-17"}', win)).toBe(true);
    expect(commandLineNames('node C:\\ws\\.builders\\air-1709\\server.js', win)).toBe(false);
  });

  it('isPathInside: the directory and below, never a sibling or its parent', () => {
    expect(isPathInside(WT, WT, 'posix')).toBe(true);
    expect(isPathInside(`${WT}/src/x`, WT, 'posix')).toBe(true);
    expect(isPathInside(`${WT}09`, WT, 'posix')).toBe(false);
    expect(isPathInside('/ws/.builders', WT, 'posix')).toBe(false);
    expect(isPathInside(`${WT}/..foo`, WT, 'posix')).toBe(true);
    expect(isPathInside('C:\\WS\\.Builders\\Air-17\\x', 'c:\\ws\\.builders\\air-17', 'win32')).toBe(true);
  });
});

describe('Spec 1448 — classifying the processes that use a worktree', () => {
  it('a process whose working directory is a subdirectory blocks, named by pid and command', () => {
    const server = entry(500, 1, 'node dist/server.js');
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, TOWER, server], cwds: new Map([[500, `${WT}/src`]]) }));
    expect(users).toEqual({ stop: [], blockers: [{ kind: 'process', pid: 500, command: 'node dist/server.js' }] });
  });

  it('a process whose command line names a file in the worktree blocks', () => {
    const editor = entry(510, 1, `vim ${WT}/README.md`);
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, editor], cwds: new Map([[510, '/Users/me']]) }));
    expect(users.blockers).toEqual([{ kind: 'process', pid: 510, command: `vim ${WT}/README.md` }]);
  });

  it("cleanup's own children (its `git -C <worktree>` reads) never block; a process cleanup did not start still does", () => {
    const self = entry(SELF, 1, 'node afx cleanup -p air-17');
    const git = entry(700, SELF, `git -C ${WT} status --porcelain=v1`);
    const grandchild = entry(701, 700, `git-remote-https origin ${WT}`);
    const stranger = entry(702, 1, `git -C ${WT} status`);
    const users = classifyWorktreeUsers(
      input({ census: [LAUNCHD, self, git, grandchild, stranger], cwds: new Map([[700, WT], [701, WT], [702, WT]]) }),
    );
    expect(users).toEqual({ stop: [], blockers: [{ kind: 'process', pid: 702, command: `git -C ${WT} status` }] });
  });

  it('a path-boundary non-match (.builders/air-17 vs air-1709) does not block', () => {
    const other = entry(520, 1, `node ${WT}09/server.js`);
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, other], cwds: new Map([[520, `${WT}09`]]) }));
    expect(users).toEqual({ stop: [], blockers: [] });
  });

  it('an afx dev terminal blocks once, as that terminal, however many processes it runs', () => {
    const dev = shellper(600, WT, 50);
    const npm = entry(601, 600, 'npm run dev');
    const vite = entry(602, 601, 'node node_modules/.bin/vite');
    const users = classifyWorktreeUsers(
      input({
        census: [LAUNCHD, TOWER, dev, npm, vite],
        cwds: new Map([[600, WT], [601, WT], [602, WT]]),
        terminals: { ok: true, terminals: [terminal('t-dev', 600, 'Dev: air-17')] },
      }),
    );
    expect(users).toEqual({ stop: [], blockers: [{ kind: 'terminal', pid: 600, terminal: terminal('t-dev', 600, 'Dev: air-17') }] });
  });

  it("the builder's own session is not a blocker; its shellper is in stop", () => {
    const own = shellper(700, WT, 50);
    const claude = entry(701, 700, 'claude --session-id abc');
    const vitest = entry(702, 701, 'node node_modules/.bin/vitest run');
    const users = classifyWorktreeUsers(
      input({
        census: [LAUNCHD, TOWER, own, claude, vitest],
        cwds: new Map([[700, WT], [701, WT], [702, `${WT}/packages/x`]]),
        terminals: { ok: true, terminals: [terminal('t-own', 700, 'builder air-17')] },
        ownTerminalId: 't-own',
      }),
    );
    expect(users).toEqual({ stop: [own], blockers: [] });
  });

  it('an orphan shellper in the worktree (no live terminal owns it) is not a blocker; it is in stop', () => {
    const orphan = shellper(800, WT);
    const child = entry(801, 800, 'claude --resume abc');
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, TOWER, orphan, child], cwds: new Map([[800, WT], [801, WT]]) }));
    expect(users).toEqual({ stop: [orphan], blockers: [] });
  });

  it('Tower unreachable: a shellper that is not the builder\'s own blocks; the recorded own shellper is still stopped', () => {
    const own = shellper(700, WT);
    const other = shellper(800, WT);
    const down: TerminalsRead = { ok: false, reason: 'Tower not running', unreachable: true };
    const users = classifyWorktreeUsers(
      input({ census: [LAUNCHD, own, other], cwds: new Map([[700, WT], [800, WT]]), terminals: down, ownTerminalId: 't-own', recordedOwnPid: 700 }),
    );
    expect(users).toEqual({ stop: [own], blockers: [{ kind: 'unowned-shellper', pid: 800, towerUnreachable: true }] });
  });

  it('a recorded own pid that is no longer a shellper in the worktree (pid reuse) is not exempt', () => {
    const reused = entry(700, 1, 'node dist/server.js');
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, reused], cwds: new Map([[700, WT]]), ownTerminalId: 't-own', recordedOwnPid: 700 }));
    expect(users).toEqual({ stop: [], blockers: [{ kind: 'process', pid: 700, command: 'node dist/server.js' }] });
  });

  it('a process under another session (the architect cd-ing into the worktree) blocks as itself', () => {
    const architect = shellper(900, '/ws');
    const shell = entry(901, 900, 'bash');
    const make = entry(902, 901, 'make test');
    const users = classifyWorktreeUsers(
      input({
        census: [LAUNCHD, TOWER, architect, shell, make],
        cwds: new Map([[900, '/ws'], [901, '/ws'], [902, WT]]),
        terminals: { ok: true, terminals: [terminal('t-arch', 900, 'architect')] },
      }),
    );
    expect(users.blockers).toEqual([{ kind: 'process', pid: 902, command: 'make test' }]);
  });

  it('a process with no session above it, under a shellper outside the worktree, blocks as itself', () => {
    const architect = shellper(900, '/ws');
    const make = entry(902, 900, 'make test');
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, architect, make], cwds: new Map([[902, WT]]) }));
    expect(users.blockers).toEqual([{ kind: 'process', pid: 902, command: 'make test' }]);
  });

  it('cleanup itself is never a user', () => {
    const self = entry(SELF, 1, `node afx cleanup ${WT}`);
    expect(classifyWorktreeUsers(input({ census: [LAUNCHD, self], cwds: new Map([[SELF, WT]]) }))).toEqual({ stop: [], blockers: [] });
  });

  it('Windows: no working directories; the shellper config and command lines still find users', () => {
    const wt = 'C:\\ws\\.builders\\air-17';
    const config = JSON.stringify({ command: 'claude', cwd: wt, sessionId: 'abc' });
    const quoted = `"${config.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const orphan = entry(800, 4, `"C:\\node.exe" C:\\codev\\shellper-main.js ${quoted}`);
    const vite = entry(810, 4, `"C:\\WS\\.builders\\air-17\\node_modules\\.bin\\vite.cmd" dev`);
    const users = classifyWorktreeUsers(input({ census: [orphan, vite], cwds: null, worktree: wt, worktreeReal: wt.toLowerCase(), host: 'win32' }));
    expect(users.stop).toEqual([orphan]);
    expect(users.blockers).toEqual([{ kind: 'process', pid: 810, command: vite.cmdline }]);
  });
});

describe('Spec 1448 — reading the inputs', () => {
  it('parseLsofCwds: p/f/n records, only the cwd descriptor, a path with spaces', () => {
    const captured = ['p416', 'fcwd', 'n/', 'p472', 'fcwd', 'n/Users/me/Development/shannon', 'p638', 'ftxt', 'n/usr/lib/dyld', 'fcwd', 'n/Users/me/a b', ''].join('\n');
    expect(parseLsofCwds(captured)).toEqual(new Map([[416, '/'], [472, '/Users/me/Development/shannon'], [638, '/Users/me/a b']]));
  });

  it('parseLsofCwds: output of another shape throws, never an empty map', () => {
    expect(() => parseLsofCwds('pabc\nfcwd\nn/\n')).toThrow('unexpected lsof output');
    expect(() => parseLsofCwds('n/\n')).toThrow('a name before any process');
  });

  it("parseTerminalList: Tower's list, without exited terminals or ones with no process", () => {
    const body = {
      terminals: [
        { id: 'a', pid: 10, label: 'Dev: air-17', status: 'running' },
        { id: 'b', pid: 11, label: 'old', status: 'exited' },
        { id: 'c', pid: -1, label: 'starting', status: 'running' },
        { id: 'd', pid: 12, status: 'running' },
      ],
    };
    expect(parseTerminalList(body)).toEqual({ ok: true, terminals: [terminal('a', 10, 'Dev: air-17'), terminal('d', 12, '')] });
    expect(parseTerminalList({})).toMatchObject({ ok: false, unreachable: false });
    expect(parseTerminalList({ terminals: [{ id: 1, pid: 2 }] })).toMatchObject({ ok: false });
  });

  it('commandText: one line, control characters escaped, cut to its width', () => {
    expect(commandText('node\tserver.js\n --port 1')).toBe('node server.js --port 1');
    expect(commandText('x\u001b[2Jy')).toBe('x\\u001b[2Jy');
    expect(commandText('a'.repeat(200))).toHaveLength(120);
    expect(commandText('')).toBe('(command line not readable)');
  });

  it('integrationPathsSetting: an array of absolute or ~/ paths; anything else names the key and file', () => {
    expect(integrationPathsSetting(undefined, null)).toEqual({ ok: true, paths: [] });
    expect(integrationPathsSetting(['~/Library/x', '/opt/y'], '/w/.codev/config.json', 'posix')).toEqual({ ok: true, paths: ['~/Library/x', '/opt/y'] });
    expect(integrationPathsSetting('~/x', '/w/.codev/config.json')).toEqual({
      ok: false,
      reason: 'cleanup.integrationPaths must be an array of paths (in /w/.codev/config.json)',
    });
    expect(integrationPathsSetting(['plugins/x'], '/w/.codev/config.local.json', 'posix')).toEqual({
      ok: false,
      reason: 'cleanup.integrationPaths entry "plugins/x" is relative; each must be absolute or start with ~/ (in /w/.codev/config.local.json)',
    });
    expect(integrationPathsSetting([''], null)).toEqual({ ok: false, reason: 'cleanup.integrationPaths must contain only non-empty strings (got "")' });
  });
});
