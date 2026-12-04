/**
 * Regression guard for cluesmith/codev#2072: three faults in shipped framework files, each in
 * both trees.
 *
 * 1. The `e2e_tests` check ran `npm run test:e2e 2>&1 || echo '…'`, so a failing e2e suite
 *    passed. The check is run here through porch's own `runCheck`, against a directory with no
 *    package.json (a non-Node project: skipped with a notice), and packages with no `test:e2e`
 *    script, one that fails and one that passes.
 * 2. The consultant role lacked the rule against searching from the filesystem root that the
 *    architect and builder roles carry.
 * 3. The PR review prompts asked for every commit in the protocol's format and the branch
 *    current with its base. Porch writes `chore(porch): …` commits on every branch, and a base
 *    moves whenever anything merges, so reviewers asked for renames, squashes and rebases.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCheck } from '../commands/porch/checks.js';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
const TREES = ['codev-skeleton', 'codev'];

const protocolFiles = () =>
  TREES.flatMap((tree) =>
    fs
      .readdirSync(path.join(repoRoot, tree, 'protocols'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(repoRoot, tree, 'protocols', d.name, 'protocol.json')))
      .map((d) => `${tree}/protocols/${d.name}/protocol.json`),
  );

/** Every shell command in a protocol.json: each `command` value, and each phase_completion predicate. */
function shellCommands(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const v of node) shellCommands(v, out);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'command' && typeof value === 'string') out.push(value);
      else if (key === 'phase_completion' && value && typeof value === 'object') {
        out.push(...Object.values(value).filter((v): v is string => typeof v === 'string'));
      } else shellCommands(value, out);
    }
  }
  return out;
}

/** The `e2e_tests` check as protocol.json defines it, on whichever phase carries it. */
const e2eCheck = (f: string): { command?: string; description?: string } | undefined =>
  (JSON.parse(read(f)).phases as Array<{ checks?: Record<string, { command?: string; description?: string }> }>)
    .map((phase) => phase.checks?.e2e_tests)
    .find(Boolean);

describe('#2072 the e2e_tests check carries the e2e script\'s exit code', () => {
  const E2E_PROTOCOLS = ['air', 'spir', 'aspir'];
  const e2eCommands = TREES.flatMap((tree) =>
    E2E_PROTOCOLS.map((p) => {
      const f = `${tree}/protocols/${p}/protocol.json`;
      return { f, command: e2eCheck(f)?.command };
    }),
  );

  it.each(e2eCommands)('$f defines an e2e_tests check', ({ command }) => {
    expect(typeof command).toBe('string');
  });

  let root: string;
  const pkg = (name: string, scripts: Record<string, string>) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', scripts }));
    return dir;
  };
  let cases: Array<{ label: string; cwd: string; passes: boolean; notice: boolean }>;
  const NOTICE = 'e2e tests skipped (no package.json)';

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2072-'));
    const noPackageJson = path.join(root, 'no-package-json');
    fs.mkdirSync(noPackageJson);
    cases = [
      { label: 'no package.json', cwd: noPackageJson, passes: true, notice: true },
      { label: 'no test:e2e script', cwd: pkg('none', {}), passes: true, notice: false },
      { label: 'a test:e2e script that exits 1', cwd: pkg('fails', { 'test:e2e': 'node -e "process.exit(1)"' }), passes: false, notice: false },
      { label: 'a test:e2e script that exits 0', cwd: pkg('passes', { 'test:e2e': 'node -e "process.exit(0)"' }), passes: true, notice: false },
    ];
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  // The six copies share one command today; each distinct command is run once.
  const distinct = [...new Set(e2eCommands.map((c) => c.command).filter((c): c is string => !!c))];

  it.each(distinct)('`%s` passes only when there is nothing to run or the script succeeds', async (command) => {
    for (const c of cases) {
      const result = await runCheck('e2e_tests', command, c.cwd, { PROJECT_ID: '2072', PROJECT_TITLE: '2072-test' });
      expect(result.passed, `${c.label}: ${result.error ?? ''}`).toBe(c.passes);
      expect(result.output.includes(NOTICE), `${c.label}: notice printed`).toBe(c.notice);
    }
  }, 60_000);

  it.each(e2eCommands)('$f says when the check is skipped', ({ f }) => {
    const description = e2eCheck(f)?.description;
    expect(description).toMatch(/skipped when package\.json has no test:e2e script/i);
    expect(description).toMatch(/notice when the project has no package\.json/i);
  });
});

describe('#2072 no shipped check swallows its own failure', () => {
  it.each(protocolFiles())('%s has no command ending in `|| echo` or `|| true`', (f) => {
    const swallowing = shellCommands(JSON.parse(read(f))).filter((c) => /\|\|\s*(echo\b.*|true|:)\s*$/.test(c));
    expect(swallowing).toEqual([]);
  });
});

describe('#2072 every shipped role says never to search from the filesystem root', () => {
  // Every shipped role describes an agent with a shell or file-search tools. A role added
  // later without them would need an explicit exemption here, with its reason.
  const roles = TREES.flatMap((tree) =>
    fs
      .readdirSync(path.join(repoRoot, tree, 'roles'))
      .filter((f) => f.endsWith('.md'))
      .map((f) => `${tree}/roles/${f}`),
  );

  it('finds the consultant role in both trees', () => {
    expect(roles).toEqual(expect.arrayContaining(['codev/roles/consultant.md', 'codev-skeleton/roles/consultant.md']));
  });

  it.each(roles)('%s', (f) => {
    const body = read(f);
    expect(body).toContain('Never search from the filesystem root');
    expect(body).toContain('`find /`');
  });

  it.each(TREES)('%s consultant role: a reviewer who cannot find a file says so', (tree) => {
    expect(read(`${tree}/roles/consultant.md`)).toContain('say so in your review instead of searching wider');
  });
});

describe('#2072 PR review prompts accept porch commits and do not ask for rebases', () => {
  const prompts = TREES.flatMap((tree) => [
    ...['bugfix', 'air', 'spir', 'aspir', 'pir'].map((p) => `${tree}/protocols/${p}/consult-types/pr-review.md`),
    `${tree}/protocols/bugfix/consult-types/impl-review.md`,
  ]);

  it.each(prompts)('%s', (f) => {
    const body = read(f);
    expect(body).not.toMatch(/up to date with (its base|the default branch)|current with its base|every commit starts/i);
    expect(body).toContain('`chore(porch): …`');
    expect(body).toMatch(/renaming, squashing or reordering commits, or rebasing onto the base when the (PR|branch) merges cleanly/);
    expect(body).toMatch(/a real merge conflict is in scope/i);
  });

  it.each(TREES)('%s BUGFIX protocol.md asks only the builder\'s own commits for the [Bugfix #<N>] prefix', (tree) => {
    const body = read(`${tree}/protocols/bugfix/protocol.md`);
    expect(body).not.toContain('Every commit on the branch');
    expect(body).toContain('Every commit you make starts with `[Bugfix #<N>]`');
    expect(body).toContain('`chore(porch): …` commits');
  });
});
