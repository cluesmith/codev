/**
 * CLI Integration: `afx attention lint` (Issue #2071; `afx decisions lint` before Spec 2209, which
 * still works), run from the built CLI.
 *
 * A hub chains posting behind it (`afx decisions lint item.md && <post>`), so the exit code
 * is the contract: 0 with nothing to fix, 1 with findings, 2 when the file cannot be read.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setupCliEnv, teardownCliEnv, runAfx, type CliEnv } from './helpers.js';

const CLEAN = `### web-4 · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?

- **Impact:** on staging, a person whose session expires while editing keeps the page and the draft.
- **Context:** users whose session expires while they edit lose their draft when the page reloads.
- **Recommendation (web):** \`retry\`, the smaller change for the user.
- **Links:** ![before](decision-assets/web-4.png)

**Your word:** \`retry\` = keep the page / \`signout\` = sign the user out
`;

const BAD = `### web-5 · Merge the builder's work?

- **Problem:** see [the plan](codev/plans/missing.md) and https://github.com/o/r/blob/main/a.ts
- **Recommendation (web):** \`signout\`

**Your word:** \`retry\` (recommended) = keep the page / \`signout\` = sign out / \`hold\`
`;

describe('afx decisions lint (CLI)', () => {
  let env: CliEnv;
  let workspace: string;

  beforeEach(() => {
    env = setupCliEnv();
    workspace = join(env.dir, 'workspace');
    mkdirSync(join(workspace, 'codev', 'state', 'decision-assets'), { recursive: true });
    writeFileSync(join(workspace, 'codev', 'state', 'decision-assets', 'web-4.png'), '');
  });

  afterEach(() => {
    teardownCliEnv(env);
  });

  it('init writes the starter word list; a clean item exits 0 with "0 to fix"', () => {
    const init = runAfx(['decisions', 'init'], workspace, env.env);
    expect(init.status).toBe(0);
    expect(existsSync(join(workspace, 'codev', 'resources', 'decision-words.md'))).toBe(true);

    writeFileSync(join(workspace, 'item.md'), CLEAN);
    const result = runAfx(['decisions', 'lint', 'item.md'], workspace, env.env);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['item.md: 0 to fix']);
  });

  it('a bad item exits 1 and prints each finding with its line, then the count', () => {
    runAfx(['decisions', 'init'], workspace, env.env);
    writeFileSync(join(workspace, 'item.md'), BAD);
    const result = runAfx(['decisions', 'lint', 'item.md'], workspace, env.env);
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split('\n')).toEqual([
      'item.md:1: the heading has no stamp the tab can read; write ### web-5 · <YYYY-MM-DD HH:mm UTC> · <question>',
      'item.md:1: "builder" is on the do-not-write list; write "the coding agent" instead',
      'item.md:3: the first bullet is **Problem:**; start with - **Impact:** what changes for the owner, or for a person using the product, on a yes',
      "item.md:3: the link codev/plans/missing.md names a path that does not exist (a relative path is read from the decisions file's folder, a /-rooted one from the workspace root); fix the path",
      'item.md:3: the link https://github.com/o/r/blob/main/a.ts names `main`, which can move; link to a commit instead: /blob/<commit sha>/…',
      'item.md:4: the recommendation names `signout` but the word line puts `retry` first; put `signout` first on the word line',
      'item.md:6: text between `retry` and its " = " hides the description from the tab; write `retry` = <what happens>',
      'item.md:6: `hold` has no description; write `hold` = <what happens on that word>',
      'item.md:6: 3 options and no table; add a table with a row per option and columns for what differs for the owner (what happens, what it costs, what a person sees)',
      'item.md: 9 to fix',
    ]);
  });

  it('says the words check did not run without a list, and does not count it', () => {
    writeFileSync(join(workspace, 'item.md'), CLEAN);
    const result = runAfx(['decisions', 'lint', 'item.md'], workspace, env.env);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual([
      'codev/resources/decision-words.md does not exist, so the words check did not run; afx attention init writes a starter list',
      'item.md: 0 to fix',
    ]);
  });

  it('with no file, checks the open items of the decisions file; exit 2 when a file cannot be read', () => {
    expect(runAfx(['decisions', 'lint'], workspace, env.env).status).toBe(2);
    runAfx(['decisions', 'init'], workspace, env.env);
    const empty = runAfx(['decisions', 'lint'], workspace, env.env);
    expect(empty.status).toBe(0);
    expect(empty.stdout.trim()).toBe('codev/state/pending-decisions.md: 0 to fix');

    const missing = runAfx(['decisions', 'lint', 'nope.md'], workspace, env.env);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('Cannot read nope.md');
  });

  it('Issue #2437: a decisions file whose only item is above ## Open exits 1, with one finding on its heading', () => {
    runAfx(['attention', 'init'], workspace, env.env);
    const file = `# Pending decisions\n\n_Status: 1 open. Next id: main-2._\n\n${CLEAN.replace('web-4', 'main-1')}\n## Open\n\n## Ruled\n`;
    writeFileSync(join(workspace, 'codev', 'state', 'hidden.md'), file);
    const result = runAfx(['attention', 'lint', 'codev/state/hidden.md'], workspace, env.env);
    expect(result.status).toBe(1);
    expect(result.stdout.trim().split('\n')).toEqual([
      'codev/state/hidden.md:5: the item main-1 is outside ## Open and ## Ruled, so the tab shows it nowhere; move it under ## Open',
      'codev/state/hidden.md: 1 to fix',
    ]);
  });

  // Spec 2209: `afx attention` is the command's name; `afx decisions` stays, printing the same.
  it('afx attention init and lint print what afx decisions init and lint print, and the old names print no notice', () => {
    const init = runAfx(['attention', 'init'], workspace, env.env);
    expect(init.status).toBe(0);
    expect(init.stdout).toContain('The Attention tab appears in the dashboard within a few seconds.');
    const again = { attention: runAfx(['attention', 'init'], workspace, env.env), decisions: runAfx(['decisions', 'init'], workspace, env.env) };
    expect(again.decisions.status).toBe(again.attention.status);
    expect(again.decisions.stdout).toBe(again.attention.stdout);
    expect(again.decisions.stderr).toBe(again.attention.stderr);

    writeFileSync(join(workspace, 'item.md'), BAD);
    const lint = { attention: runAfx(['attention', 'lint', 'item.md'], workspace, env.env), decisions: runAfx(['decisions', 'lint', 'item.md'], workspace, env.env) };
    expect(lint.attention.status).toBe(1);
    expect(lint.decisions.status).toBe(1);
    expect(lint.decisions.stdout).toBe(lint.attention.stdout);
    expect(lint.decisions.stderr).toBe(lint.attention.stderr);
  });
});
