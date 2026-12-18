/**
 * Issue #2071 — the checks behind `afx decisions lint`: what the tab reads, the item's
 * shape, the word list, and links. One describe per check; the CLI itself is covered by
 * src/__tests__/cli/decisions-lint.e2e.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWordList, lintDecisionsFile } from '../commands/decisions.js';
import {
  WordListError,
  isDecisionsFileText,
  lintDecisions,
  parseWordList,
  type LintOptions,
} from '../servers/decisions/lint.js';
import { DECISION_WORDS_TEMPLATE } from '../servers/decisions/template.js';

const WORDS = parseWordList(DECISION_WORDS_TEMPLATE);

const CLEAN = [
  '### web-4 · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?',
  '',
  '- **Impact:** on staging, a person whose session expires while editing keeps the page and the draft.',
  '- **Context:** users whose session expires while they edit lose their draft when the page reloads.',
  '- **Testing:** unit tests cover both paths; a live check with a forced expiry kept the draft.',
  '- **Recommendation (web):** `retry`, the smaller change for the user.',
  '- **Links:** [the fix](https://github.com/example/app/blob/0a1b2c3d4e5f/src/login.ts)',
  '',
  '**Your word:** `retry` = keep the page / `signout` = sign the user out',
  '',
].join('\n');

function lint(text: string, options: Partial<LintOptions> = {}) {
  return lintDecisions(text, { target: 'items', words: WORDS, linkTarget: () => 'exists', ...options });
}

/** Replace the one line of CLEAN that starts with `prefix`. */
function withLine(prefix: string, line: string): string {
  const lines = CLEAN.split('\n');
  const at = lines.findIndex(l => l.startsWith(prefix));
  expect(at).not.toBe(-1);
  lines[at] = line;
  return lines.join('\n');
}

describe('a clean item', () => {
  it('has nothing to fix, as an item file and as the open item of a decisions file', () => {
    expect(lint(CLEAN)).toEqual([]);
    const file = `# Pending\n\n_Zone: UTC_\n\n## Open\n\n${CLEAN}\n## Ruled\n`;
    expect(isDecisionsFileText(file)).toBe(true);
    expect(isDecisionsFileText(CLEAN)).toBe(false);
    expect(lint(file, { target: 'decisions-file' })).toEqual([]);
  });

  it('numbers lines from the top of the item file, not from the virtual ## Open', () => {
    const findings = lint(withLine('- **Impact:**', '- **Problem:** the draft is lost.'));
    expect(findings).toEqual([{ line: 3, message: expect.stringContaining('the first bullet is **Problem:**') }]);
  });
});

describe('check 1: what the tab reads', () => {
  it('reports a heading without a stamp, without a question, and without an id', () => {
    expect(lint(withLine('### web-4', '### web-4 · Keep the page?'))).toEqual([
      { line: 1, message: 'the heading has no stamp the tab can read; write ### web-4 · <YYYY-MM-DD HH:mm UTC> · <question>' },
    ]);
    expect(lint(withLine('### web-4', '### web-4 · 2026-10-18 01:40 UTC')).map(f => f.message)).toEqual([
      'the heading has no question; write ### web-4 · <stamp> · <the decision and what it changes>',
    ]);
    expect(lint(withLine('### web-4', '###')).map(f => f.message)).toEqual([
      expect.stringContaining('the heading has no id'),
    ]);
  });

  it('reports a missing word line, a second one, and a shared id', () => {
    const noWord = CLEAN.replace(/\*\*Your word:\*\*.*\n/, '');
    expect(lint(noWord).map(f => f.message)).toEqual([expect.stringContaining('no **Your word:** line; end the item with')]);

    const twice = withLine('- **Links:**', '**Your word:** `retry` = keep / `signout` = sign out');
    expect(lint(twice)).toContainEqual({ line: 9, message: 'a second **Your word:** line; keep exactly one, as the last line of the item' });

    const shared = lint(`${CLEAN}\n${CLEAN}`).filter(f => f.message.includes('another item has the id web-4'));
    expect(shared.map(f => f.line)).toEqual([1, 11]);
  });

  it('needs two options, each described on the word line or under **Options:**', () => {
    expect(lint(withLine('**Your word:**', '**Your word:** `retry` = keep the page')).map(f => f.message)).toEqual([
      expect.stringContaining('the word line has 1 option; give at least two'),
    ]);
    expect(lint(withLine('**Your word:**', '**Your word:** `retry` = keep the page / `signout`'))).toEqual([
      { line: 9, message: '`signout` has no description; write `signout` = <what happens on that word>' },
    ]);
    const fromOptions = withLine('- **Testing:**', '- **Options:** (a) `retry` = keep the page (b) `signout` = sign the user out');
    expect(lint(fromOptions.replace(/\*\*Your word:\*\*.*/, '**Your word:** `retry` / `signout`'))).toEqual([]);
  });

  it('in an item file the word line is last; in a decisions file what follows it is the ruling', () => {
    expect(lint(`${CLEAN}\nretry, but ask web first\n`)).toEqual([
      { line: 11, message: "text after the **Your word:** line reads as the owner's ruling; move it above the word line" },
    ]);
    const ruled = `## Open\n\n${CLEAN}retry, but ask the builder first\n`;
    expect(lint(ruled, { target: 'decisions-file' })).toEqual([]);
  });

  it('reports a # or ## heading in an item file, and an item file without an item', () => {
    expect(lint(`${CLEAN}\n## Notes\n`)).toContainEqual({ line: 11, message: expect.stringContaining('a ## heading: the tab reads nothing after it') });
    expect(lint('Just some notes.\n')).toEqual([{ line: 1, message: expect.stringContaining('no item; an item starts with ###') }]);
  });

  describe('an item outside ## Open and ## Ruled, which the tab shows nowhere (Issue #2437)', () => {
    const ISSUE_FILE = [
      '# Pending decisions',
      '',
      '_Status: 1 open. Next id: main-2._',
      '',
      '### main-1 · 2026-12-17 22:00 UTC · Release the thing?',
      '',
      '- **Impact:** everyone.',
      '- **Recommendation (main):** `yes`.',
      '- **Links:** none',
      '',
      '**Your word:** `yes` = it goes out / `no` = it does not',
      '',
      '## Open',
      '',
      '## Ruled',
      '',
    ].join('\n');
    const outside = (id: string) => `the item ${id} is outside ## Open and ## Ruled, so the tab shows it nowhere; move it under ## Open`;

    it("the issue's file: one finding, on the item's heading line", () => {
      expect(isDecisionsFileText(ISSUE_FILE)).toBe(true);
      expect(lint(ISSUE_FILE, { target: 'decisions-file' })).toEqual([{ line: 5, message: outside('main-1') }]);
    });

    it('one under another ## heading or after ## Ruled ends is reported; one under ## Ruled or in a code block is not', () => {
      const file = `# Pending\n\n\`\`\`\n${CLEAN}\`\`\`\n\n## Open\n\n${CLEAN}\n## Ruled\n\n${CLEAN.replace('web-4', 'web-1')}\n## Notes\n\n${CLEAN.replace('web-4', 'web-7')}`;
      const findings = lint(file, { target: 'decisions-file' });
      const at = file.split('\n').findIndex(line => line.startsWith('### web-7')) + 1;
      expect(findings).toEqual([{ line: at, message: outside('web-7') }]);
    });

    it('a correct file has no such finding', () => {
      expect(lint(`# Pending\n\n## Open\n\n${CLEAN}\n## Ruled\n\n${CLEAN.replace('web-4', 'web-1')}`, { target: 'decisions-file' })).toEqual([]);
    });
  });

  it('reports an id beginning request., which Tower keeps for requests, in an item file and in the decisions file (Spec 2269)', () => {
    const reserved = withLine('### web-4', '### request.3f9a2c1b · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?');
    const finding = { line: 1, message: 'the id begins request., which Tower keeps for requests; write it as <name>-<n>' };
    expect(lint(reserved)).toEqual([finding]);
    expect(lint(`## Open\n\n${reserved}\n## Ruled\n`, { target: 'decisions-file' })).toEqual([{ ...finding, line: 3 }]);
    // Only the prefix is kept: an id that merely contains "request" is an ordinary item's.
    expect(lint(withLine('### web-4', '### main-12 · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?'))).toEqual([]);
    expect(lint(withLine('### web-4', '### request-3 · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?'))).toEqual([]);
  });

  it('reports an id beginning stuck., which Tower keeps for stuck terminals (Spec 2294)', () => {
    const reserved = withLine('### web-4', '### stuck.architect.main · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?');
    const finding = { line: 1, message: 'the id begins stuck., which Tower keeps for stuck terminals; write it as <name>-<n>' };
    expect(lint(reserved)).toEqual([finding]);
    expect(lint(`## Open\n\n${reserved}\n## Ruled\n`, { target: 'decisions-file' })).toEqual([{ ...finding, line: 3 }]);
    expect(lint(withLine('### web-4', '### stuck-3 · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit?'))).toEqual([]);
  });

  it("reports the decisions file's own problems", () => {
    expect(lint('# Decisions\n', { target: 'decisions-file' })).toEqual([
      { line: 1, message: 'no ## Open heading, so the tab shows no items; add ## Open above them' },
    ]);
    const doubled = '## Open\n\n## Ruled\n\n## Open\n\n## Ruled\n';
    expect(lint(doubled, { target: 'decisions-file' })).toEqual([
      { line: 5, message: 'a second ## Open heading; keep one and move its items under it' },
      { line: 7, message: 'a second ## Ruled heading; keep one' },
    ]);
  });
});

describe("check 2: the item's shape", () => {
  it('starts the body with an Impact bullet', () => {
    expect(lint(withLine('- **Impact:**', '- the draft is lost.'))).toEqual([
      { line: 3, message: expect.stringContaining('the first bullet has no **Label:**; start with - **Impact:**') },
    ]);
    const noBullets = '### web-4 · 2026-10-18 01:40 UTC · Keep the page?\n\nRecommendation: `retry`.\n\n**Your word:** `retry` = keep / `signout` = sign out\n';
    expect(lint(noBullets).map(f => f.message)).toEqual([
      expect.stringContaining('no bullets; start the body with - **Impact:**'),
      expect.stringContaining('no **Recommendation:** bullet'),
    ]);
  });

  it('has one Recommendation naming exactly one option, the first on the word line', () => {
    expect(lint(withLine('- **Recommendation', '- **Links:** none')).map(f => f.message)).toEqual([
      expect.stringContaining('no **Recommendation:** bullet'),
    ]);
    expect(lint(withLine('- **Recommendation', '- **Recommendation (web):** retry, the smaller change.'))).toEqual([
      { line: 6, message: 'the recommendation names no option in backticks; name exactly one, the first on the word line (`retry`)' },
    ]);
    expect(lint(withLine('- **Recommendation', '- **Recommendation (web):** `retry` over `signout`.'))).toEqual([
      { line: 6, message: 'the recommendation names 2 options (`retry`, `signout`); name exactly one' },
    ]);
    expect(lint(withLine('- **Recommendation', '- **Recommendation (web):** `signout`, the safer change.'))).toEqual([
      { line: 6, message: 'the recommendation names `signout` but the word line puts `retry` first; put `signout` first on the word line' },
    ]);
    // A backticked span that is not an option, and a continuation line, are read as written.
    const continued = withLine('- **Recommendation', '- **Recommendation (web):** the smaller change,\n  `retry`, because `refresh()` already exists.');
    expect(lint(continued)).toEqual([]);
  });

  it('needs a table with three or more options', () => {
    const three = withLine('**Your word:**', '**Your word:** `retry` = keep the page / `signout` = sign out / `hold` = change nothing');
    expect(lint(three)).toEqual([{ line: 9, message: expect.stringContaining('3 options and no table; add a table with a row per option') }]);
    const table = three.replace(
      '- **Links:**',
      '| Option | What happens |\n| --- | --- |\n| `retry` | the page stays |\n\n- **Links:**',
    );
    expect(lint(table)).toEqual([]);
    const fencedTable = three.replace('- **Links:**', '```\n| a | b |\n| --- | --- |\n```\n- **Links:**');
    expect(lint(fencedTable).map(f => f.message)).toEqual([expect.stringContaining('3 options and no table')]);
  });

  it('reports text between an option and its " = ", and not also a missing description', () => {
    const marked = withLine('**Your word:**', '**Your word:** `retry` (recommended) = keep the page / `signout` = sign the user out');
    expect(lint(marked)).toEqual([
      { line: 9, message: 'text between `retry` and its " = " hides the description from the tab; write `retry` = <what happens>' },
    ]);
  });
});

describe('check 2, by kind (Spec 2209)', () => {
  const HEADING = '### ops-7 · 2026-12-11 16:40 UTC · The nightly backup has failed twice';
  /** An item of `kind` with `bullets` and the word line `words`; the kind line is line 3. */
  const item = (kind: string | null, bullets: string[], words: string) =>
    [HEADING, '', ...(kind === null ? [] : [`**Kind:** ${kind}`, '']), ...bullets, '', words, ''].join('\n');
  const IMPACT = '- **Impact:** a third failure leaves two days without a backup.';
  const RECOMMEND = '- **Recommendation (ops):** `retry`, since the disk has room again.';
  const TASK_WORDS = '**Your word:** `done` = you are signed in / `cannot` = say why in the comment';
  const SEEN = '**Your word:** `seen` = close it';

  it('passes one good item of each kind', () => {
    expect(lint(item('decision', [IMPACT, RECOMMEND], '**Your word:** `retry` = run it now / `wait` = leave it until tonight'))).toEqual([]);
    expect(lint(item('task', ['- **Impact:** the deploy waits until you sign in.', '- **How:** run `gh auth login` on the Mac.'], TASK_WORDS))).toEqual([]);
    expect(lint(item('information', ['- **Impact:** the new cache halves the page time.', '- **Results:** 2.1 s to 1.0 s.'], SEEN))).toEqual([]);
    expect(lint(item('operational', [IMPACT], '**Your word:** `retry` = run it again now'))).toEqual([]);
    expect(lint(item('operational', [IMPACT], SEEN))).toEqual([]);
    expect(lint(item('operational', [IMPACT, RECOMMEND], '**Your word:** `retry` = run it now / `wait` = leave it until tonight'))).toEqual([]);
  });

  it("checks a task's and an information item's fixed words, in order", () => {
    const taskWords = 'a task\'s words are `done` then `cannot`; write **Your word:** `done` = <what it means on this item> / `cannot` = <what to write in the comment>';
    expect(lint(item('task', [IMPACT], '**Your word:** `yes` = signed in / `no` = not'))).toEqual([{ line: 7, message: taskWords }]);
    expect(lint(item('task', [IMPACT], '**Your word:** `cannot` = say why / `done` = signed in'))).toEqual([{ line: 7, message: taskWords }]);
    expect(lint(item('task', [IMPACT], '**Your word:** `done` = signed in'))).toEqual([{ line: 7, message: taskWords }]);
    expect(lint(item('information', [IMPACT], '**Your word:** `seen` = close it / `ask` = more'))).toEqual([
      { line: 7, message: 'an information item\'s one word is `seen`; write **Your word:** `seen` = <what happens on it>' },
    ]);
  });

  it('still needs each fixed word described', () => {
    expect(lint(item('information', [IMPACT], '**Your word:** `seen`'))).toEqual([
      { line: 7, message: '`seen` has no description; write `seen` = <what happens on that word>' },
    ]);
  });

  it('asks a recommendation of an operational item only between two or more actions, and a table at three', () => {
    expect(lint(item('operational', [IMPACT], '**Your word:** `retry` = run it now / `wait` = leave it until tonight')).map(f => f.message)).toEqual([
      expect.stringContaining('no **Recommendation:** bullet'),
    ]);
    expect(lint(item('operational', [IMPACT, RECOMMEND], '**Your word:** `retry` = now / `wait` = tonight / `skip` = not at all')).map(f => f.message)).toEqual([
      expect.stringContaining('3 options and no table'),
    ]);
    expect(lint(item('operational', [IMPACT], '**Your word:**')).map(f => f.message)).toEqual([
      'the word line has no option; give one or more actions, or `seen` when there is nothing to choose: **Your word:** `<word>` = <what happens> / `<word>` = <what happens>',
    ]);
  });

  it('words the Impact a body starts with by kind', () => {
    const first = (kind: string, words: string) => lint(item(kind, ['- **Results:** 2.1 s to 1.0 s.'], words))[0].message;
    expect(first('task', TASK_WORDS)).toBe('the first bullet is **Results:**; start with - **Impact:** what is stuck until it is done');
    expect(first('information', SEEN)).toBe('the first bullet is **Results:**; start with - **Impact:** what the result means for the owner');
    expect(first('operational', SEEN)).toBe('the first bullet is **Results:**; start with - **Impact:** what is broken, and for whom');
  });

  it('names an unknown kind on its line, and checks the rest as a decision', () => {
    expect(lint(item('urgent', [IMPACT, RECOMMEND], '**Your word:** `retry` = run it now / `wait` = leave it'))).toEqual([
      { line: 3, message: 'the kind "urgent" is not one the tab knows, so the item takes no word; write **Kind:** decision, task, information or operational' },
    ]);
  });

  it('names a kind line with no kind as one', () => {
    expect(lint(item('', [IMPACT, RECOMMEND], '**Your word:** `retry` = run it now / `wait` = leave it'))).toEqual([
      { line: 3, message: 'the **Kind:** line names no kind, so the item takes no word; write **Kind:** decision, task, information or operational' },
    ]);
  });

  it('reports a kind line that is not the first under the heading, outside code blocks', () => {
    expect(lint(item(null, [IMPACT, RECOMMEND, '', '**Kind:** task'], '**Your word:** `retry` = run it now / `wait` = leave it'))).toEqual([
      { line: 6, message: 'a **Kind:** line counts only as the first line under the heading, and the tab reads this one as text; move it there' },
    ]);
    expect(lint(item(null, [IMPACT, RECOMMEND, '', '```', '**Kind:** task', '```'], '**Your word:** `retry` = run it now / `wait` = leave it'))).toEqual([]);
  });
});

describe('check 3: words', () => {
  it('matches a literal case-insensitively on word boundaries, and a /…/ expression', () => {
    const text = withLine('- **Context:**', '- **Context:** the Builder finished phase 2; the builders, gated, wait.');
    expect(lint(text)).toEqual([
      { line: 4, message: '"Builder" is on the do-not-write list; write "the coding agent" instead' },
      { line: 4, message: '"phase 2" is on the do-not-write list; write "what that phase builds" instead' },
    ]);
  });

  it('checks the heading and the word line descriptions', () => {
    const heading = withLine('### web-4', '### web-4 · 2026-10-18 01:40 UTC · Merge the worktree?');
    expect(lint(heading)).toEqual([{ line: 1, message: expect.stringContaining('"worktree" is on the do-not-write list') }]);
    const word = withLine('**Your word:**', '**Your word:** `retry` = pass the gate / `signout` = sign out');
    expect(lint(word)).toEqual([{ line: 9, message: expect.stringContaining('"gate" is on the do-not-write list') }]);
  });

  it('does not match inside code spans, code blocks, link targets, URLs or the owner\'s own questions', () => {
    const text = CLEAN.replace(
      '- **Links:**',
      [
        '- **Testing:** `builder` and ``a `gate` b`` ran; [the notes](docs/builder.md) and <https://example.com/builder> too.',
        '- **Also:** https://example.com/worktree/x',
        '```',
        'builder worktree gate',
        '```',
        '- **You asked (02:05 UTC):** "Does the builder keep the gate?"',
        '  "And the worktree?"',
        "- **Web's answer (02:12 UTC):** The builder keeps it.",
        '- **Links:**',
      ].join('\n'),
    );
    expect(lint(text)).toEqual([{ line: 14, message: expect.stringContaining('"builder" is on the do-not-write list') }]);
  });

  it('does not run without a list', () => {
    expect(lint(withLine('- **Context:**', '- **Context:** the builder.'), { words: null })).toEqual([]);
  });

  it('reads the list: backticked cells, phrases, and its errors with their lines', () => {
    expect(WORDS.map(w => [w.entry, w.instead])).toEqual([
      ['builder', 'the coding agent'],
      ['worktree', 'the work on X'],
      ['gate', 'the approval'],
      ['/phase \\d+/', 'what that phase builds'],
    ]);
    const list = parseWordList('| Do not write | Write instead |\n|:--|--|\n| `pull request` | the change |\n| a \\| b | c |\n');
    expect(list.map(w => w.entry)).toEqual(['pull request', 'a | b']);
    expect('a  Pull  Request'.match(list[0].pattern)).toEqual(['Pull  Request']);

    const errorOf = (text: string) => {
      try {
        parseWordList(text);
      } catch (err) {
        expect(err).toBeInstanceOf(WordListError);
        return { line: (err as WordListError).line, message: (err as Error).message };
      }
      throw new Error('expected a WordListError');
    };
    expect(errorOf('# Words\n')).toEqual({ line: 1, message: 'no | Do not write | Write instead | table' });
    expect(errorOf('| Do not write | Write instead |\n| a | b |\n')).toEqual({ line: 2, message: expect.stringContaining('| --- | --- | row') });
    expect(errorOf('| Do not write | Write instead |\n| --- |\n| a | b |\n')).toEqual({ line: 2, message: expect.stringContaining('| --- | --- | row') });
    expect(errorOf('| Do not write | Write instead |\n| --- | --- | --- |\n')).toEqual({ line: 2, message: expect.stringContaining('| --- | --- | row') });
    expect(errorOf('| Do not write | Write instead |\n| --- | --- |\n| a |\n')).toEqual({ line: 3, message: expect.stringContaining('a row needs two cells') });
    expect(errorOf('| Do not write | Write instead |\n| --- | --- |\n| /a(/ | b |\n')).toEqual({
      line: 3,
      message: expect.stringContaining('/a(/ is not a regular expression'),
    });
  });
});

describe('check 4: links', () => {
  it('checks that a relative or /-rooted path exists, as written and decoded', () => {
    const linkTarget = vi.fn((p: string) => (p === 'decision-assets/missing.png' ? 'missing' : 'exists') as 'missing' | 'exists');
    const text = withLine(
      '- **Links:**',
      '- **Links:** ![shot](decision-assets/missing.png) [spec](/codev/specs/my%20spec.md#goal) [top](#top) [mail](mailto:a@b.c)',
    );
    expect(lint(text, { linkTarget })).toEqual([
      { line: 7, message: expect.stringContaining('the link decision-assets/missing.png names a path that does not exist') },
    ]);
    expect(linkTarget.mock.calls.map(call => call[0])).toEqual(['decision-assets/missing.png', '/codev/specs/my spec.md']);
  });

  it('decodes a path as the tab decodes an image source, and leaves a //-link to the URL checks', () => {
    const linkTarget = vi.fn(() => 'exists' as const);
    const text = withLine('- **Links:**', '- **Links:** [q](docs/a%3Fb%23c.md?x=1#top) [cdn](//github.com/o/r/blob/main/a.ts)');
    expect(lint(text, { linkTarget })).toEqual([{ line: 7, message: expect.stringContaining('names `main`, which can move') }]);
    expect(linkTarget.mock.calls.map(call => call[0])).toEqual(['docs/a?b#c.md']);
  });

  it('checks a reference definition as a link, and keeps its target out of the words check', () => {
    const linkTarget = vi.fn((p: string) => (p === 'decision-assets/builder.png' ? 'missing' : 'exists') as 'missing' | 'exists');
    const text = withLine(
      '- **Links:**',
      '- **Links:** ![shot][img] [code][src]\n\n[img]: decision-assets/builder.png\n[src]: <https://github.com/o/r/blob/main/a.ts> "the code"',
    );
    expect(lint(text, { linkTarget })).toEqual([
      { line: 9, message: expect.stringContaining('the link decision-assets/builder.png names a path that does not exist') },
      { line: 10, message: expect.stringContaining('the link https://github.com/o/r/blob/main/a.ts names `main`') },
    ]);
  });

  it('reads ]( as a link only after an unescaped [ that opens its text', () => {
    const linkTarget = vi.fn(() => 'missing' as const);
    const text = withLine('- **Links:**', '- **Links:** \\[example](missing.md), see ](missing.md), [a \\] b](found.md), [[x]](nested.md)');
    expect(lint(text, { linkTarget }).map(f => f.message)).toEqual([
      expect.stringContaining('the link found.md names a path that does not exist'),
      expect.stringContaining('the link nested.md names a path that does not exist'),
    ]);
    expect(linkTarget.mock.calls.map(call => call[0])).toEqual(['found.md', 'nested.md']);
  });

  it('reports a broken %-escape instead of guessing the path', () => {
    const linkTarget = vi.fn(() => 'exists' as const);
    expect(lint(withLine('- **Links:**', '- **Links:** [spec](docs/100%.md)'), { linkTarget })).toEqual([
      { line: 7, message: 'the link docs/100%.md has a broken %-escape; write the path as it is on disk' },
    ]);
    expect(linkTarget).not.toHaveBeenCalled();
  });

  it('reports a link that leads outside the workspace', () => {
    expect(lint(withLine('- **Links:**', '- **Links:** [x](../../../etc/hosts)'), { linkTarget: () => 'outside' })).toEqual([
      { line: 7, message: 'the link ../../../etc/hosts leads outside the workspace, where the tab does not read; link to a file inside the workspace' },
    ]);
  });

  it('does not check a path in a code span, or the owner\'s own question', () => {
    const linkTarget = vi.fn(() => 'missing' as const);
    const text = withLine('- **Links:**', '- **Links:** `[spec](missing.md)`\n- **You asked (02:05 UTC):** what about [this](missing.md)?');
    expect(lint(text, { linkTarget })).toEqual([]);
    expect(linkTarget).not.toHaveBeenCalled();
  });

  it('needs a forge link to name a commit, in a link and as a bare URL', () => {
    const text = withLine(
      '- **Links:**',
      '- **Links:** [code](https://github.com/o/r/blob/main/src/a.ts), https://github.com/o/r/tree/feature/x, https://github.com/o/r/pull/12',
    );
    expect(lint(text)).toEqual([
      { line: 7, message: 'the link https://github.com/o/r/blob/main/src/a.ts names `main`, which can move; link to a commit instead: /blob/<commit sha>/…' },
      { line: 7, message: 'the link https://github.com/o/r/tree/feature/x names `feature`, which can move; link to a commit instead: /tree/<commit sha>/…' },
    ]);
  });
});

describe('the command: reading the file, the config and the word list', () => {
  let tmpDir: string;
  let workspace: string;
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(workspace, rel)), { recursive: true });
    fs.writeFileSync(path.join(workspace, rel), text);
  };

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-lint-')));
    workspace = path.join(tmpDir, 'workspace');
    fs.mkdirSync(path.join(workspace, 'codev'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reads an item file against the workspace: links from the decisions folder, words from the list', async () => {
    write('codev/state/decision-assets/web-4.png', '');
    write('codev/resources/decision-words.md', DECISION_WORDS_TEMPLATE);
    write('item.md', withLine('- **Links:**', '- **Links:** ![shot](decision-assets/web-4.png) [root](/codev/state/decision-assets/web-4.png) [gone](gone.md)'));
    const report = await lintDecisionsFile({ file: 'item.md', workspaceRoot: workspace, cwd: workspace });
    expect(report.toFix).toBe(1);
    expect(report.lines).toEqual([expect.stringMatching(/^item\.md:7: the link gone\.md names a path that does not exist/), 'item.md: 1 to fix']);
  });

  it('fails, rather than reporting nothing to fix, when the decisions file or the config cannot be used', async () => {
    await expect(lintDecisionsFile({ workspaceRoot: workspace })).rejects.toThrow(
      'codev/state/pending-decisions.md does not exist; create it with afx attention init',
    );
    write('.codev/config.json', JSON.stringify({ dashboard: { decisionsFile: '../outside.md' } }));
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), '## Open\n');
    await expect(lintDecisionsFile({ workspaceRoot: workspace })).rejects.toThrow('../outside.md resolves outside the workspace');
    write('.codev/config.json', JSON.stringify({ dashboard: { decisionsFile: '/abs.md' } }));
    write('item.md', CLEAN);
    await expect(lintDecisionsFile({ file: 'item.md', workspaceRoot: workspace, cwd: workspace })).rejects.toThrow(
      'dashboard.decisionsFile must be relative to the workspace root',
    );
  });

  it('fails on a word list it cannot use, naming the list and the line', async () => {
    write('item.md', CLEAN);
    write('codev/resources/decision-words.md', '| Do not write | Write instead |\n| --- | --- |\n| /a(/ | b |\n');
    await expect(lintDecisionsFile({ file: 'item.md', workspaceRoot: workspace, cwd: workspace })).rejects.toThrow(
      'codev/resources/decision-words.md:3: /a(/ is not a regular expression',
    );
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'fails when a link target cannot be looked at, rather than calling it missing',
    async () => {
      write('item.md', withLine('- **Links:**', '- **Links:** [locked](locked/a.md)'));
      write('codev/state/locked/a.md', '');
      fs.chmodSync(path.join(workspace, 'codev/state/locked'), 0o000);
      try {
        await expect(lintDecisionsFile({ file: 'item.md', workspaceRoot: workspace, cwd: workspace })).rejects.toThrow(
          /Cannot check the link target .*locked\/a\.md/,
        );
      } finally {
        fs.chmodSync(path.join(workspace, 'codev/state/locked'), 0o755);
      }
    },
  );

  it('holds links to the workspace as the tab does: by .., by a /-rooted .., and through a symlink', async () => {
    fs.writeFileSync(path.join(tmpDir, 'outside.md'), '');
    write('codev/state/inside.md', '');
    fs.symlinkSync(path.join(tmpDir, 'outside.md'), path.join(workspace, 'codev', 'state', 'escape.md'));
    write(
      'item.md',
      withLine('- **Links:**', '- **Links:** [a](../../../outside.md) [b](/../outside.md) [c](escape.md) [d](inside.md) [e](/) [f](inside.md/x)'),
    );
    const report = await lintDecisionsFile({ file: 'item.md', workspaceRoot: workspace, cwd: workspace });
    expect(report.lines.filter(line => line.includes('leads outside the workspace')).map(line => line.split(' ')[3])).toEqual([
      '../../../outside.md',
      '/../outside.md',
      'escape.md',
    ]);
    // A path that runs on past a file (ENOTDIR) is a missing path, a finding, not a failure.
    expect(report.lines.filter(line => line.includes('names a path that does not exist')).map(line => line.split(' ')[3])).toEqual(['inside.md/x']);
    expect(report.toFix).toBe(4);
  });

  it('init refuses to write the word list through a symlink that leaves the workspace', async () => {
    fs.mkdirSync(path.join(tmpDir, 'elsewhere'));
    fs.symlinkSync(path.join(tmpDir, 'elsewhere'), path.join(workspace, 'codev', 'resources'));
    await expect(createWordList(workspace)).rejects.toThrow('codev/resources/decision-words.md resolves outside the workspace');
    expect(fs.readdirSync(path.join(tmpDir, 'elsewhere'))).toEqual([]);
  });
});
