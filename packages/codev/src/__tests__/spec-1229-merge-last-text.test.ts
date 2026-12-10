/**
 * Spec 1229, contracts 6, 10 and 11 in the framework text (S17, S18).
 *
 * The ordering ("Merge last") lives in one partial per tree, included by the six protocols whose
 * project ends in a merge; SPIR's and ASPIR's verify-before-the-merge text (contract 6) lives in
 * a second partial both include. An include that does not resolve collapses to '' silently, so
 * the decisive check is the RENDERED protocol text, through the same `resolveCodevIncludes` the
 * spawn path uses (`{{protocol_reference}}`).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveCodevIncludes } from '../lib/skeleton.js';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const TREES = ['codev', 'codev-skeleton'] as const;
const MERGING = ['bugfix', 'air', 'pir', 'spir', 'aspir', 'maintain'] as const;
const VERIFYING = ['spir', 'aspir'] as const;

// A Windows checkout may carry CRLF line endings; every assertion here is about the text, so
// it is read with LF line endings.
const toLf = (text: string) => text.replace(/\r\n/g, '\n');
const read = (rel: string) => toLf(fs.readFileSync(path.join(repoRoot, rel), 'utf-8'));

/** Every markdown file under a directory, relative to the repo root. */
function markdownUnder(rel: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(repoRoot, rel), { withFileTypes: true })) {
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) out.push(...markdownUnder(child));
    else if (entry.name.endsWith('.md')) out.push(child);
  }
  return out;
}

/** Contract 10's steps, each as the partial states it. */
const MERGE_LAST = [
  '## Merge last',
  '`porch approve <id> <gate> --a-human-explicitly-approved-this`',
  'Then porch writes the project\'s final record,\n   pushes it, and hands the merge task',
  '**Wait for `codev check pr <N>` to report `CLEAR` on that head.**',
  '**Merge exactly the head porch names**',
  '**Your thread\'s last entry goes in before the merge too.**',
  'After the merge, porch records\nnothing that reaches the default branch.',
];

/** Contract 6, as the verify partial states it. */
const VERIFY = [
  '## Verify, before the merge',
  '**Every time, asked or not, show the PR\'s head running.**',
  'Write what you ran and what you\n  saw in your thread, committed on the PR branch, before `porch done`.',
  '**The human\'s own verify is asked only when the architect asks for it.**',
  '`porch verify <id> --ask "<reason>"`',
  '**Asked:** `porch done` in `verify` requests `verify-approval`.',
  '`verify_skip_reason: not requested`',
  '`porch next` then hands the merge task',
];

describe('Spec 1229 S17: the partials, one source per tree and identical across trees', () => {
  it.each(['merge-last.md', 'verify-before-merge.md'])('protocols/%s is byte-identical in both trees', (file) => {
    expect(read(`codev-skeleton/protocols/${file}`)).toBe(read(`codev/protocols/${file}`));
  });

  it('merge-last.md states contract 10', () => {
    const partial = read('codev/protocols/merge-last.md');
    for (const step of MERGE_LAST) expect(partial).toContain(step);
  });

  it('verify-before-merge.md states contract 6', () => {
    const partial = read('codev/protocols/verify-before-merge.md');
    for (const part of VERIFY) expect(partial).toContain(part);
  });
});

describe('Spec 1229 S17: each protocol renders the ordering', () => {
  for (const tree of TREES) {
    describe(tree, () => {
      // A workspace whose codev/protocols is this tree's, so its includes resolve to this tree's
      // partials (tier 2) rather than to the built skeleton.
      let workspace: string;
      beforeAll(() => {
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-last-1229-'));
        fs.cpSync(path.join(repoRoot, tree, 'protocols'), path.join(workspace, 'codev', 'protocols'), { recursive: true });
      });
      afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }));

      const render = (proto: string) =>
        toLf(resolveCodevIncludes(fs.readFileSync(path.join(workspace, 'codev', 'protocols', proto, 'protocol.md'), 'utf-8'), workspace));

      it.each(MERGING)('%s/protocol.md includes the partial once and renders contract 10', (proto) => {
        const source = read(`${tree}/protocols/${proto}/protocol.md`);
        expect(source.split('{{> protocols/merge-last.md}}')).toHaveLength(2);
        const rendered = render(proto);
        expect(rendered).not.toContain('{{> protocols/merge-last.md}}');
        expect(rendered.split('## Merge last')).toHaveLength(2);
        for (const step of MERGE_LAST) expect(rendered).toContain(step);
      });

      it.each(VERIFYING)('%s/protocol.md renders contract 6, before the merge', (proto) => {
        const rendered = render(proto);
        for (const part of VERIFY) expect(rendered).toContain(part);
        // Verify precedes the merge in the text as in the flow.
        expect(rendered.indexOf('## Verify, before the merge')).toBeLessThan(rendered.indexOf('## Merge last'));
      });

      it.each(VERIFYING)('%s: no text puts verify after the merge', (proto) => {
        const texts = [
          render(proto),
          read(`${tree}/protocols/${proto}/builder-prompt.md`),
          ...fs.readdirSync(path.join(repoRoot, tree, 'protocols', proto, 'prompts')).map((f) => read(`${tree}/protocols/${proto}/prompts/${f}`)),
        ];
        for (const text of texts) {
          const lines = text.split('\n').filter((l) => /verif/i.test(l) && /after (the )?(final )?(PR )?merge|post-merge|merges.*enters/i.test(l));
          expect(lines).toEqual([]);
        }
      });

      it.each(VERIFYING)('%s/builder-prompt.md states contract 6 in its own place', (proto) => {
        const prompt = read(`${tree}/protocols/${proto}/builder-prompt.md`);
        const verify = prompt.slice(prompt.indexOf('## Verify Phase'), prompt.indexOf('## Notifications'));
        expect(verify).toContain('`porch next` moves the project to **verify**, before the\nmerge');
        expect(verify).toContain('Show the PR\'s head running');
        expect(verify).toContain('Every time, asked\n   or not.');
        expect(verify).toContain('`porch verify {{project_id}} --ask "<reason>"`');
        expect(verify).toContain('porch records\n   verify as not requested.');
        expect(verify).toContain('merge exactly the head it names');
      });
    });
  }
});

describe('Spec 1229 S17: no framework text merges ahead of porch, or records a merge', () => {
  const files = TREES.flatMap((tree) => [...markdownUnder(`${tree}/protocols`), ...markdownUnder(`${tree}/roles`)]);

  it('scanned both trees\' protocols and roles', () => {
    expect(files).toEqual(expect.arrayContaining([
      'codev/protocols/merge-last.md', 'codev-skeleton/protocols/merge-last.md',
      'codev/roles/builder.md', 'codev-skeleton/roles/architect.md',
    ]));
  });

  it.each([
    ['names `porch done --merged`', /porch done[^\n]*--merged/],
    ['says "please merge"', /please merge/i],
    ['says "merge the PR"', /merge the PR\b/i],
    ['says "Entering verify"', /Entering verify/],
    ['tells an agent to read a protocol by path', /read[^.\n]{0,20}`?codev\/protocols\//i],
  ])('no file %s', (_what, pattern) => {
    const hits = files.flatMap((file) => read(file).split('\n')
      .map((line, i) => ({ file, line: i + 1, text: line.trim() }))
      .filter((h) => pattern.test(h.text)));
    expect(hits).toEqual([]);
  });
});

describe('Spec 1229 S18: both roles carry the merge-last, verify and follow-on rules', () => {
  for (const tree of TREES) {
    it.each(['builder', 'architect'])(`${tree}/roles/%s.md`, (role) => {
      const text = read(`${tree}/roles/${role}.md`);
      expect(text).toContain('**The merge comes last, from porch.**');
      expect(text).toContain('`porch verify <id> --ask "<reason>"`');
      expect(text).toContain('**A follow-on PR in a finished project** (the interim rule; its full form is #2167).');
      expect(text).toContain('A gate\ndecides the PR it was requested for.');
    });

    it(`${tree}/roles/architect.md says when to ask for the human's verify`, () => {
      expect(read(`${tree}/roles/architect.md`)).toContain(
        'Ask for the human\'s verify when the change\'s real test is the human\'s own use of it: something they see or operate.',
      );
    });

    it(`${tree}/roles/builder.md: one ready-for-cleanup line, after the merge, for every protocol`, () => {
      const lines = read(`${tree}/roles/builder.md`).split('\n').filter((l) => /Ready for cleanup/.test(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\| PR merged — every protocol/);
    });
  }

  it('both trees\' roles are identical', () => {
    for (const role of ['builder', 'architect']) expect(read(`codev-skeleton/roles/${role}.md`)).toBe(read(`codev/roles/${role}.md`));
  });
});
