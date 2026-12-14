/**
 * Issue #2304: a PR review reads the pull request with the forge commands of the workspace it
 * runs in, and a read that fails stops the review instead of reaching the reviewer as an empty one.
 *
 * Each test runs `consult` in a scratch workspace whose `.codev/config.json` names its own forge
 * commands. The reviewer is a stand-in `hermes` that saves the prompt it was given, so a missing
 * prompt means that no review was run. A stand-in `gh` first on PATH records its command line and
 * fails, so a read that ignores the workspace's settings shows up as a call to it.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { writeWarmExecutables } from '../../../__tests__/helpers/warm-executables.js';

/** A shorter time limit for the one test that runs into it. */
let forgeTimeoutMs: number | undefined;

vi.mock('../../../lib/forge.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../lib/forge.js')>();
  return {
    ...real,
    executeForgeCommandDetailed: ((concept, env, options) =>
      real.executeForgeCommandDetailed(concept, env, { ...options, ...(forgeTimeoutMs ? { timeoutMs: forgeTimeoutMs } : {}) })
    ) as typeof real.executeForgeCommandDetailed,
  };
});

const { consult, _filesInDiff: filesInDiff, _composePRQueryText: composePRQueryText } = await import('../index.js');

const OWN_DIFF = [
  'diff --git a/src/own.ts b/src/own.ts',
  '--- a/src/own.ts',
  '+++ b/src/own.ts',
  '@@ -1 +1 @@',
  '-before',
  '+change from the own forge',
  '',
].join('\n');

/** The stand-ins are `sh` scripts. */
describe.skipIf(process.platform === 'win32')('#2304 consult reads the PR through the workspace\'s forge settings', { timeout: 60_000 }, () => {
  let root: string;
  let ws: string;
  /** A new number for each workspace: `consult` writes `pr-<n>.diff` once per process. */
  let pr = 100;
  let originalCwd: string;
  let originalPath: string | undefined;
  let errors: string[];

  const put = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  /** A workspace at `dir` (under the scratch root), as the current directory, with `forge` in its config. */
  const workspace = (forge: Record<string, string | null> = {}, parent = '') => {
    pr++;
    ws = path.join(root, parent, `ws-${pr}`);
    put(path.join(ws, 'codev/roles/consultant.md'), '# Role: Consultant\n');
    for (const type of ['pr', 'spec']) put(path.join(ws, `codev/consult-types/${type}-review.md`), `Review the ${type}.\n`);
    put(path.join(ws, 'view.json'), JSON.stringify({ title: 'PR on the own forge', baseRefName: 'trunk', changedFiles: 1 }));
    put(path.join(ws, 'own.diff'), OWN_DIFF);
    // `cat` of a relative path: the commands run in the workspace.
    put(path.join(ws, '.codev/config.json'), JSON.stringify({
      forge: {
        'pr-search': `printf '[{"number":${pr},"headRefName":"own-branch","baseRefName":"main"}]'`,
        'pr-view': 'if [ "$CODEV_INCLUDE_COMMENTS" = 1 ]; then echo "own comment on $CODEV_PR_NUMBER"; else cat view.json; fi',
        'pr-diff': 'cat own.diff',
        ...forge,
      },
      // The base of integration reviews only: a `pr` review that read it would fail on it.
      consult: { integrationBranch: 'no-such-branch' },
    }));
    execFileSync('git', ['init', '-q', '-b', 'own-branch', ws]);
    process.chdir(ws);
  };

  /** The prompt the reviewer was given; null when no reviewer ran. */
  const reviewed = () => {
    const file = path.join(root, 'prompt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
  };
  const ghCalls = () => {
    const file = path.join(root, 'gh-calls');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  };
  const diffFile = (prompt: string) => fs.readFileSync(/\*\*Diff file\*\*: `([^`]+)`/.exec(prompt)![1], 'utf-8');

  const reviewPR = () => consult({ model: 'hermes', type: 'pr', issue: '42' });

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'consult-2304-')));
    fs.mkdirSync(path.join(root, 'bin'));
    await writeWarmExecutables({
      [path.join(root, 'bin/gh')]: `#!/bin/sh\necho "gh $*" >> '${root}/gh-calls'\necho 'stand-in gh: not this forge' >&2\nexit 1\n`,
      [path.join(root, 'bin/hermes')]: `#!/bin/sh\nprintf '%s' "$3" > '${root}/prompt'\necho 'VERDICT: APPROVE'\n`,
    });
  }, 60_000);
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  beforeEach(() => {
    for (const file of ['prompt', 'gh-calls']) fs.rmSync(path.join(root, file), { force: true });
    originalCwd = process.cwd();
    originalPath = process.env.PATH;
    process.env.PATH = `${path.join(root, 'bin')}${path.delimiter}${originalPath}`;
    forgeTimeoutMs = undefined;
    errors = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args.join(' ')); });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    process.env.PATH = originalPath;
  });

  it('gives the reviewer what the workspace\'s own pr-view and pr-diff print, and never calls gh', async () => {
    workspace();
    await reviewPR();
    const prompt = reviewed()!;
    expect(prompt).toContain('PR on the own forge');
    expect(prompt).toContain(`own comment on ${pr}`);
    expect(prompt).toContain('## Changed Files (1)\n- src/own.ts\n');
    expect(diffFile(prompt)).toContain('change from the own forge');
    expect(ghCalls()).toBe('');
  });

  it('does the same in a builder worktree, where the PR is the current branch\'s', async () => {
    workspace({
      'pr-search': `test "$CODEV_SEARCH_QUERY" = head:own-branch && printf '[{"number":${pr + 1}}]'`,
    }, 'main/.builders');
    put(path.join(ws, 'codev/projects/bugfix-42-x/status.yaml'), 'id: bugfix-42\ntitle: x\nprotocol: bugfix\nphase: pr\niteration: 1\n');
    await consult({ model: 'hermes', type: 'pr' });
    expect(reviewed()).toContain(`own comment on ${pr}`);
    expect(ghCalls()).toBe('');
  });

  it('stops, naming pr-diff and its error, when the diff command fails', async () => {
    workspace({ 'pr-diff': 'echo "diff too large" >&2; exit 1' });
    await expect(reviewPR()).rejects.toThrow(
      'The pr-diff forge command failed: diff too large\nTo review the diff from git instead, run the same command with --base trunk',
    );
    expect(reviewed()).toBeNull();
  });

  describe('with --base, when the forge cannot give the diff', () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: ws, stdio: 'pipe' });
    const commit = (file: string, content: string) => {
      put(path.join(ws, file), content);
      git('add', file);
      git('commit', '-q', '-m', file);
    };
    /** The PR's branch, `own-branch`, one commit ahead of `trunk`, both on a bare `origin`. */
    const withOrigin = (parent?: string) => {
      workspace({ 'pr-diff': 'echo run >> pr-diff-runs; echo "diff too large" >&2; exit 1' }, parent);
      const origin = `${ws}-origin.git`;
      execFileSync('git', ['init', '-q', '--bare', origin]);
      git('remote', 'add', 'origin', origin);
      commit('shared.txt', 'shared\n');
      git('push', '-q', 'origin', 'HEAD:refs/heads/trunk');
      commit('from-git.ts', 'change read from git\n');
      git('push', '-q', 'origin', 'own-branch');
    };
    const expectReviewedFromGit = () => {
      const prompt = reviewed()!;
      expect(prompt).toContain('PR on the own forge');
      expect(prompt).toContain('## Changed Files (1)\n- from-git.ts\n');
      expect(diffFile(prompt)).toContain('+change read from git');
      expect(fs.existsSync(path.join(ws, 'pr-diff-runs'))).toBe(false);
    };

    it('reviews the diff from git, without running pr-diff', async () => {
      withOrigin();
      await consult({ model: 'hermes', type: 'pr', issue: '42', base: 'trunk' });
      expectReviewedFromGit();
    });

    it('does the same in a builder worktree', async () => {
      withOrigin('main/.builders');
      put(path.join(ws, 'codev/projects/bugfix-42-x/status.yaml'), 'id: bugfix-42\ntitle: x\nprotocol: bugfix\nphase: pr\niteration: 1\n');
      await consult({ model: 'hermes', type: 'pr', base: 'trunk' });
      expectReviewedFromGit();
    });

    it('stops when git finds no difference for a PR with changes', async () => {
      withOrigin();
      git('push', '-q', 'origin', 'own-branch:trunk'); // as after the merge
      await expect(consult({ model: 'hermes', type: 'pr', issue: '42', base: 'trunk' })).rejects.toThrow(
        `Git finds no difference between PR #${pr} and the base branch given, but pr-view counts 1 changed file(s)`,
      );
      expect(reviewed()).toBeNull();
    });
  });

  it('leaves no earlier verdict at the output path when it stops', async () => {
    workspace({ 'pr-diff': 'exit 1' });
    const output = path.join(ws, 'review.txt');
    put(output, 'VERDICT: APPROVE\n');
    await expect(consult({ model: 'hermes', type: 'pr', issue: '42', output })).rejects.toThrow('The pr-diff forge command failed');
    expect(fs.existsSync(output)).toBe(false);
  });

  it('stops when the diff command fails after printing part of the diff', async () => {
    workspace({ 'pr-diff': 'cat own.diff; echo "connection lost" >&2; exit 1' });
    await expect(reviewPR()).rejects.toThrow('The pr-diff forge command failed: connection lost');
    expect(reviewed()).toBeNull();
  });

  it('stops when the diff command runs past its time limit', async () => {
    workspace({ 'pr-diff': 'exec sleep 20' });
    forgeTimeoutMs = 2_000;
    await expect(reviewPR()).rejects.toThrow('The pr-diff forge command failed: it timed out');
    expect(reviewed()).toBeNull();
  });

  it('stops when the workspace disables pr-diff', async () => {
    workspace({ 'pr-diff': null });
    await expect(reviewPR()).rejects.toThrow("The pr-diff forge command failed: concept 'pr-diff' is disabled");
    expect(reviewed()).toBeNull();
  });

  it('stops when the diff command prints nothing for a PR with changes', async () => {
    workspace({ 'pr-diff': 'true' });
    await expect(reviewPR()).rejects.toThrow(`The pr-diff forge command printed nothing for PR #${pr}, but pr-view counts 1 changed file(s).\nTo review the diff from git instead, run the same command with --base trunk`);
    expect(reviewed()).toBeNull();
  });

  it('stops when the diff command prints nothing and pr-view does not count the changed files', async () => {
    workspace({ 'pr-diff': 'true' });
    put(path.join(ws, 'view.json'), JSON.stringify({ title: 'PR on the own forge', additions: 0, deletions: 0 }));
    await expect(reviewPR()).rejects.toThrow('but pr-view does not say that the PR has no changes');
    expect(reviewed()).toBeNull();
  });

  it('reviews a PR that has no changes', async () => {
    workspace({ 'pr-diff': 'true' });
    put(path.join(ws, 'view.json'), JSON.stringify({ title: 'Nothing left in it', changedFiles: 0 }));
    await reviewPR();
    expect(reviewed()).toContain('Nothing left in it');
    expect(reviewed()).toContain('(0 bytes, 0 lines)');
  });

  it('stops, naming pr-view, when the description cannot be read', async () => {
    workspace({ 'pr-view': 'echo "no such PR" >&2; exit 1' });
    await expect(reviewPR()).rejects.toThrow('The pr-view forge command failed: no such PR');
    expect(reviewed()).toBeNull();
  });

  it('stops when pr-view prints something that is not JSON', async () => {
    workspace({ 'pr-view': 'echo "please log in"' });
    await expect(reviewPR()).rejects.toThrow(`The pr-view forge command printed no JSON for PR #${pr}`);
    expect(reviewed()).toBeNull();
  });

  it('reviews without the comments when only they cannot be read, and says so', async () => {
    workspace({ 'pr-view': 'if [ "$CODEV_INCLUDE_COMMENTS" = 1 ]; then echo "comments are off" >&2; exit 1; else cat view.json; fi' });
    await reviewPR();
    expect(reviewed()).toContain('(Comments could not be read. The pr-view forge command failed: comments are off)');
    expect(reviewed()).not.toContain('(No comments)');
  });

  it('says that the PR search failed, not that there is no PR', async () => {
    workspace({ 'pr-search': 'echo "search is down" >&2; exit 1' });
    await expect(reviewPR()).rejects.toThrow('The pr-search forge command failed: search is down');
    workspace({ 'pr-search': 'echo "please log in"' });
    await expect(reviewPR()).rejects.toThrow('The pr-search forge command printed no JSON list');
    workspace({ 'pr-search': 'echo "[]"' });
    await expect(reviewPR()).rejects.toThrow('No PR found for issue #42');
    expect(reviewed()).toBeNull();
  });

  it('warns a spec review that the PR search failed, and reads the spec from the workspace', async () => {
    workspace({ 'pr-search': 'echo "search is down" >&2; exit 1' });
    put(path.join(ws, 'codev/specs/42-x.md'), '# The spec in the workspace\n');
    await consult({ model: 'hermes', type: 'spec', issue: '42' });
    expect(reviewed()).toContain('The spec in the workspace');
    expect(errors.join('\n')).toContain('Warning: The pr-search forge command failed: search is down');
  });
});

/**
 * A current gh exits 1 on a diff with terminal escape sequences unless `--allow-escape-sequences`
 * is given. Once a failed read stops the review, such a PR could never be reviewed.
 */
describe.skipIf(process.platform === 'win32')('#2304 the github pr-diff script prints a diff with terminal escape sequences', () => {
  let bin: string;
  const gh = (name: string) => path.join(bin, name, 'gh');
  const prDiff = async (name: string) => {
    const script = fileURLToPath(new URL('../../../../scripts/forge/github/pr-diff.sh', import.meta.url));
    return promisify(execFile)(script, { env: { ...process.env, CODEV_PR_NUMBER: '7', PATH: `${path.dirname(gh(name))}${path.delimiter}${process.env.PATH}` } });
  };

  beforeAll(async () => {
    bin = fs.mkdtempSync(path.join(tmpdir(), 'gh-pr-diff-'));
    for (const name of ['current', 'older']) fs.mkdirSync(path.join(bin, name));
    await writeWarmExecutables({
      [gh('current')]: `#!/bin/sh
case "$*" in
  'pr diff --help') echo '      --allow-escape-sequences   Allow printing terminal escape sequences' ;;
  'pr diff 7 --allow-escape-sequences') printf '+\\033[2K\\n' ;;
  *) echo 'the diff contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' >&2; exit 1 ;;
esac
`,
      [gh('older')]: `#!/bin/sh
case "$*" in
  'pr diff --help') echo '      --name-only   Display only names of changed files' ;;
  'pr diff 7') printf '+\\033[2K\\n' ;;
  *) echo "unknown flag: $*" >&2; exit 1 ;;
esac
`,
    });
  }, 60_000);
  afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

  it.each(['current', 'older'])('with a %s gh', async (name) => {
    expect((await prDiff(name)).stdout).toBe('+\u001b[2K\n');
  }, 60_000);
});

describe('#2304 the changed files are read from the diff', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf-8' });
  const write = (file: string, content: string | Buffer) => fs.writeFileSync(path.join(repo, file), content);

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(tmpdir(), 'files-in-diff-'));
    git('init', '-q', '-b', 'main');
    for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'Test'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) {
      git('config', key, value);
    }
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('names the same files as git: edits, additions, deletions, renames, binaries, odd names, header-like lines', () => {
    const long = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    write('edited.txt', long.join('\n') + '\n');
    write('deleted.txt', 'gone\n');
    write('renamed-from.txt', 'the same content\n');
    write('renamed-edited-from.txt', long.join('\n') + '\n');
    write('image.bin', Buffer.from([0, 1, 2]));
    write('notes.sql', '-- a/not-a-file\nkept\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');

    write('edited.txt', ['first', ...long.slice(1, 29), 'last, with no newline'].join('\n'));
    fs.rmSync(path.join(repo, 'deleted.txt'));
    git('mv', 'renamed-from.txt', 'renamed-to.txt');
    git('mv', 'renamed-edited-from.txt', 'renamed-edited-to.txt');
    write('renamed-edited-to.txt', [...long, 'one more'].join('\n') + '\n');
    write('image.bin', Buffer.from([0, 9, 9]));
    write('empty.txt', '');
    write('with space.txt', 'x\n');
    write('naïve.txt', 'x\n');
    // Removed and added lines that read as `--- a/…`, `+++ b/…` and `diff --git …` in the diff.
    write('notes.sql', '++ b/not-a-file\nkept\ndiff --git a/no b/no\n');
    git('add', '-A');

    const names = git('diff', '--cached', '-M', '--name-only').trim().split('\n').map((f) => f.replace(/^"(.*)"$/, '$1'));
    expect(names).toHaveLength(9);
    expect(filesInDiff(git('diff', '--cached', '-M'))).toEqual(names);
  });

  it('reads a diff with no `diff --git` lines, as glab prints it, with either line ending', () => {
    const lines = [
      'src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +1,2 @@', '--- a/no', '+++ b/no', ' kept',
      '+LICENSE', '--- /dev/null', '+++ b/LICENSE', '@@ -0,0 +1 @@', '+text',
      'old.ts', '--- a/old.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-text',
    ];
    for (const end of ['\n', '\r\n']) expect(filesInDiff(lines.join(end))).toEqual(['src/a.ts', 'LICENSE', 'old.ts']);
  });

  it('does not tell the reviewer that no file changed when the diff names none it can read', () => {
    const prompt = composePRQueryText({ prId: '7', info: '{}', changedFiles: filesInDiff('a/x differs from b/x'), comments: '', diffPath: '/d', diffBytes: 20, diffLines: 1 });
    expect(prompt).toContain('(No file header was recognized in the diff; see the diff file for the files it changes.)');
  });
});
