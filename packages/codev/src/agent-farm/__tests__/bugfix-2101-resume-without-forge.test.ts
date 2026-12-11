/**
 * Bugfix #2101: `afx spawn <n> --resume` fetched the issue from the forge before
 * it resumed, so on a machine whose forge CLI was absent or signed out a builder
 * could not be resumed, though its worktree and porch record were all there.
 *
 * A resume now launches from the prompt its spawn saved in `.builder-prompt.txt`
 * (Issue #1267: that file is the builder's mission and the ground truth for its
 * mode), so it needs nothing from the forge:
 *   - a resumable conversation is picked up as before;
 *   - with no conversation, a fresh session starts from the saved prompt, which
 *     is never rewritten; the RESUME SESSION notice travels in its own file,
 *     read ahead of it. Before, this path rewrote the prompt from the template
 *     and the issue, which also flipped a `--soft` builder to strict;
 *   - only with no conversation and no saved prompt is the prompt rebuilt, which
 *     needs the issue: a failed fetch there is fatal and says why.
 *
 * Also #782 (adjacent): a resume without --protocol dispatches on the protocol
 * read from the worktree, so a PIR worktree no longer dies "Spec not found" and
 * a BUGFIX one no longer runs through the spec handler.
 *
 * Drives the real spawn() and startBuilderSession() against a temp git workspace
 * with real worktrees, the protocol files copied in, and a fake forge command
 * that records every call. Faked: the Tower client (no terminal is started), the
 * db row, and which conversation the harness reports for the worktree.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

type Session = { sessionId: string; args: string[]; scriptFragment: string };

const holder = vi.hoisted(() => ({
  session: null as Session | null,
  terminals: 0,
  rows: [] as Array<{ name: string; type: string }>,
}));

// Which conversation the builder harness finds for the worktree. Spec 2178: a resume's harness is
// resolved from the worktree's launch record (here none, so the default), through `resolveHarness`.
vi.mock('../utils/harness.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/harness.js')>();
  return {
    ...actual,
    resolveHarness: (...args: Parameters<typeof actual.resolveHarness>) =>
      ({ ...actual.resolveHarness(...args), buildResume: () => holder.session }),
  };
});

// Tower: the terminal the launch script would run in.
vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  return {
    ...actual,
    getTowerClient: () => ({
      createTerminal: async () => { holder.terminals++; return { id: 'term-2101' }; },
      getTerminalWsUrl: (id: string) => `ws://tower.test/${id}`,
    }),
  };
});

// The builder row (global.db).
vi.mock('../state.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state.js')>();
  return { ...actual, upsertBuilder: (row: { name: string; type: string }) => { holder.rows.push(row); } };
});

const { spawn } = await import('../commands/spawn.js');
const { buildContextFsPort, modeFromBuilderPrompt } = await import('../commands/reset/context.js');

const repoRoot = resolve(__dirname, '..', '..', '..', '..', '..');
const SESSION: Session = { sessionId: '2101abcd-0000-4000-8000-000000000000', args: [], scriptFragment: '--resume 2101abcd' };
const ISSUE = { title: 'Resume needs the forge', body: 'BODY-OF-ISSUE-2101' };
/** A prompt as the spawn saved it: a soft builder, which BUGFIX's default (strict) cannot recover. */
const SAVED_PROMPT = 'You are a Builder.\n\n# BUGFIX Builder (soft mode)\n\n## Mode: SOFT\n\nThe mission as spawned.\n';

let ws: string;
let forgeLog: string;
let originalCwd: string;
let originalHome: string | undefined;
let errorSpy: ReturnType<typeof vi.spyOn>;

function git(args: string[], cwd = ws): void {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

/** Point `forge.issue-view` at a script that logs each call, then answers or fails. */
function useForge(mode: 'ok' | 'fail'): void {
  const script = join(ws, '..', 'fake-forge.cjs');
  writeFileSync(script, [
    `require('fs').appendFileSync(${JSON.stringify(forgeLog)}, 'issue-view ' + process.env.CODEV_ISSUE_ID + '\\n');`,
    mode === 'fail'
      ? `process.stderr.write('gh: not logged in\\n'); process.exit(1);`
      : `process.stdout.write(${JSON.stringify(JSON.stringify(ISSUE))});`,
  ].join('\n'));
  writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({
    forge: { 'issue-view': `"${process.execPath}" "${script}"` },
  }));
}

function forgeCalls(): string[] {
  return existsSync(forgeLog) ? readFileSync(forgeLog, 'utf-8').trim().split('\n') : [];
}

/** A builder's worktree as a spawn left it: a real git worktree, its porch project, its saved prompt. */
function addWorktree(dir: string, opts: { porchDir?: string; savedPrompt?: boolean } = {}): void {
  git(['worktree', 'add', '-q', join('.builders', dir), '-b', `builder/${dir}`]);
  if (opts.porchDir) {
    const project = join(ws, '.builders', dir, 'codev', 'projects', opts.porchDir);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'status.yaml'), `id: x\nprotocol: x\nphase: x\n`);
  }
  if (opts.savedPrompt) writeFileSync(inWorktree(dir, '.builder-prompt.txt'), SAVED_PROMPT);
}

function inWorktree(dir: string, file: string): string {
  return join(ws, '.builders', dir, file);
}

function read(dir: string, file: string): string {
  return readFileSync(inWorktree(dir, file), 'utf-8');
}

/** The body of one `codev_launch_<name>()` function in the worktree's launch script. */
function launcher(dir: string, name: 'entry' | 'pinned'): string {
  const m = read(dir, '.builder-start.sh').match(new RegExp(`codev_launch_${name}\\(\\) \\{\\n {2}(.*)\\n\\}`));
  return m ? m[1] : '';
}

/** The launch command reads the notice file, then the saved prompt, as one prompt argument. */
const NOTICE_THEN_PROMPT = /"\$\(cat '[^']*\.builder-resume-notice\.txt' '[^']*\.builder-prompt\.txt'\)"/;

/** The fatal message spawn printed before exiting. */
function fatalMessage(): string {
  return errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
}

beforeEach(() => {
  originalCwd = process.cwd();
  originalHome = process.env.HOME;
  const root = mkdtempSync(join(tmpdir(), 'bugfix-2101-'));
  ws = join(root, 'ws');
  forgeLog = join(root, 'forge-calls.log');
  mkdirSync(join(ws, '.codev'), { recursive: true });
  for (const dir of ['roles', 'protocols/bugfix', 'protocols/pir', 'protocols/spir']) {
    cpSync(join(repoRoot, 'codev-skeleton', dir), join(ws, 'codev', dir), { recursive: true });
  }
  git(['init', '-q']);
  git(['config', 'user.email', 'test@test.local']);
  git(['config', 'user.name', 'Test']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(ws, '.gitignore'), '.builders/\n.codev/\n');
  git(['add', '.gitignore', 'codev']);
  git(['commit', '-q', '-m', 'init']);
  // Isolate HOME so a developer's ~/.codev/config.json cannot supply its own forge.
  process.env.HOME = root;
  process.chdir(ws);
  holder.session = null;
  holder.terminals = 0;
  holder.rows = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  rmSync(join(ws, '..'), { recursive: true, force: true });
});

describe('a resumed conversation needs nothing from the forge (#2101)', () => {
  it('BUGFIX: resumes with the forge signed out, never runs it, names the builder from its porch project', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(launcher('bugfix-2101', 'entry')).toContain(SESSION.scriptFragment);
    expect(read('bugfix-2101', '.builder-prompt.txt')).toBe(SAVED_PROMPT);
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101: resume-needs-the-forge', type: 'bugfix' })]);
  });

  it('spec handler, no spec file (the reported spike case): resumes without the forge, named from its porch project', async () => {
    addWorktree('spir-2101', { porchDir: '2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'spir', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(launcher('spir-2101', 'entry')).toContain(SESSION.scriptFragment);
    expect(holder.rows).toEqual([expect.objectContaining({ name: '2101-resume-needs-the-forge', type: 'spec' })]);
  });

  it('a worktree with two porch projects for the id is named by the bare issue, not a guess', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-first-title', savedPrompt: true });
    mkdirSync(inWorktree('bugfix-2101', join('codev', 'projects', 'bugfix-2101-second-title')));
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101' })]);
  });

  it('a worktree with no porch project is named by the bare issue', async () => {
    addWorktree('bugfix-2101', { savedPrompt: true });
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101' })]);
  });
});

describe('a resume with no conversation starts fresh from the saved prompt (#2101, #1267)', () => {
  it('BUGFIX: succeeds with the forge signed out, never runs it, leaves the saved prompt byte for byte', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(holder.terminals).toBe(1);
    expect(read('bugfix-2101', '.builder-prompt.txt')).toBe(SAVED_PROMPT);
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101: resume-needs-the-forge' })]);
  });

  it('the fresh session is told it is a resume: the notice file is read ahead of the saved prompt', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(read('bugfix-2101', '.builder-resume-notice.txt')).toContain('## RESUME SESSION');
    expect(launcher('bugfix-2101', 'entry')).not.toContain('--resume');
    expect(launcher('bugfix-2101', 'pinned')).toMatch(NOTICE_THEN_PROMPT);
  });

  it('a soft builder stays soft across the resume (the forge working, so only the rewrite could flip it)', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge', savedPrompt: true });
    useForge('ok');

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(modeFromBuilderPrompt(buildContextFsPort(), join(ws, '.builders', 'bugfix-2101'))).toBe('soft');
    expect(forgeCalls()).toEqual([]);
  });

  it('spec handler, no spec file: succeeds with the forge signed out, from the saved prompt', async () => {
    addWorktree('spir-2101', { porchDir: '2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');

    await spawn({ issueNumber: 2101, protocol: 'spir', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(read('spir-2101', '.builder-prompt.txt')).toBe(SAVED_PROMPT);
    expect(launcher('spir-2101', 'pinned')).toMatch(NOTICE_THEN_PROMPT);
    expect(holder.rows).toEqual([expect.objectContaining({ name: '2101-resume-needs-the-forge' })]);
  });

  it('a conversation resume adds no notice: the conversation already knows', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(existsSync(inWorktree('bugfix-2101', '.builder-resume-notice.txt'))).toBe(false);
    expect(launcher('bugfix-2101', 'pinned')).not.toContain('.builder-resume-notice.txt');
  });
});

describe('a resume with no conversation and no saved prompt rebuilds it, so needs the issue (#2101)', () => {
  it('BUGFIX: a failed fetch is fatal, says the issue is needed to rebuild the prompt, and names the command', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge' });
    useForge('fail');

    await expect(spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true }))
      .rejects.toThrow('process.exit(1)');

    expect(forgeCalls()).toEqual(['issue-view 2101']);
    expect(fatalMessage()).toContain('Failed to fetch issue #2101, needed to rebuild the builder prompt');
    expect(fatalMessage()).toContain('no saved .builder-prompt.txt');
    expect(fatalMessage()).toContain(`The 'issue-view' forge command failed: "${process.execPath}"`);
    expect(holder.terminals).toBe(0);
    expect(holder.rows).toEqual([]);
  });

  it('spec handler, no spec file: a failed fetch is fatal with the same reason', async () => {
    addWorktree('spir-2101', { porchDir: '2101-resume-needs-the-forge' });
    useForge('fail');

    await expect(spawn({ issueNumber: 2101, protocol: 'spir', resume: true, noRole: true }))
      .rejects.toThrow('process.exit(1)');

    expect(fatalMessage()).toContain('Failed to fetch issue #2101, needed to rebuild the builder prompt');
    expect(holder.terminals).toBe(0);
  });

  it('BUGFIX: with the forge working, the rebuilt prompt carries the issue, and the notice stays out of it', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge' });
    useForge('ok');

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual(['issue-view 2101']);
    const rebuilt = read('bugfix-2101', '.builder-prompt.txt');
    expect(rebuilt).toContain(ISSUE.title);
    expect(rebuilt).toContain(ISSUE.body);
    expect(rebuilt).not.toContain('RESUME SESSION');
    expect(launcher('bugfix-2101', 'pinned')).toMatch(NOTICE_THEN_PROMPT);
    expect(holder.rows).toEqual([expect.objectContaining({ name: `Bugfix #2101: ${ISSUE.title}` })]);
  });
});

describe('a fresh spawn still fetches first (#2101 reordering)', () => {
  it('a failed fetch is fatal before any worktree is made', async () => {
    useForge('fail');

    await expect(spawn({ issueNumber: 2101, protocol: 'bugfix', noRole: true, noComment: true }))
      .rejects.toThrow('process.exit(1)');

    expect(fatalMessage()).toContain('Failed to fetch issue #2101.');
    expect(fatalMessage()).not.toContain('needed to rebuild');
    expect(existsSync(join(ws, '.builders', 'bugfix-2101'))).toBe(false);
  });
});

describe('a resume without --protocol dispatches on the worktree protocol (#782)', () => {
  it('PIR: resumes through the PIR handler instead of dying "Spec not found"', async () => {
    addWorktree('pir-2101', { porchDir: '2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, resume: true, noRole: true });

    expect(fatalMessage()).not.toContain('Spec not found');
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'PIR #2101: resume-needs-the-forge', type: 'pir' })]);
  });

  it('PIR with --soft: the worktree decides, not the --soft spec-file guess (which says bugfix)', async () => {
    addWorktree('pir-2101', { porchDir: '2101-resume-needs-the-forge', savedPrompt: true });
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, resume: true, soft: true, noRole: true });

    expect(holder.rows).toEqual([expect.objectContaining({ type: 'pir' })]);
  });

  it('BUGFIX: resumes through the BUGFIX handler, so a rebuilt prompt is the issue\'s, not a spec\'s', async () => {
    addWorktree('bugfix-2101', { porchDir: 'bugfix-2101-resume-needs-the-forge' });
    useForge('ok');

    await spawn({ issueNumber: 2101, resume: true, noRole: true });

    expect(holder.rows).toEqual([expect.objectContaining({ type: 'bugfix' })]);
    const rebuilt = read('bugfix-2101', '.builder-prompt.txt');
    expect(rebuilt).toContain('You are implementing work for issue #2101.');
    expect(rebuilt).not.toContain('codev/specs/');
  });
});
