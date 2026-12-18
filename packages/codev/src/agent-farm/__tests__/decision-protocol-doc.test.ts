/**
 * Issue #1826 — the owner's process ships with the Attention tab (the Decisions tab before Spec 2209).
 *
 * `resources/decision-protocol.md` is the canonical description of the file the tab
 * parses, so its examples run through the tab's own parser, lint, splice and notice, and its
 * question message through what Tower sends: a format change on either side that the other
 * does not follow fails here. The twin and link checks are the standing "grep both trees"
 * lesson, executed; Spec 2209 (S17) adds that the command reference, the architect's role, the
 * `afx` skill and the architecture notes describe the four kinds and the questions. Spec 2269 adds
 * the owner's requests to `main`: section 3f's messages are what Tower sends, and the role, the
 * command reference and the skill teach them.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseDecisions } from '../servers/decisions/parse.js';
import { spliceRuling } from '../servers/decisions/splice.js';
import { rulingNotice } from '../servers/decisions/notice.js';
import { resolveStamp } from '../servers/decisions/stamp.js';
import { DECISIONS_FILE_TEMPLATE, DECISION_WORDS_TEMPLATE } from '../servers/decisions/template.js';
import { lintDecisions, parseWordList } from '../servers/decisions/lint.js';
import { questionMessage, requestDoneNotice, requestMessage } from '../servers/decisions/thread.js';
import { formatUserViaAttentionTabMessage } from '../utils/message-format.js';

const REPO = resolve(import.meta.dirname, '../../../../..');
// LF-normalized: the block and section patterns below are LF, and a CRLF checkout
// (core.autocrlf on Windows) would match none of them.
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8').replace(/\r\n/g, '\n');

const DOC = 'codev-skeleton/resources/decision-protocol.md';
const doc = read(DOC);

/** The doc's ```markdown blocks, de-indented (one sits inside a list item). */
const blocks = [...doc.matchAll(/^( *)```markdown\n([\s\S]*?)^\1```$/gm)].map(([, indent, body]) =>
  body.split('\n').map(line => line.slice(indent.length)).join('\n').trimEnd(),
);

/** The one markdown block containing `marker`. */
function block(marker: string): string {
  const found = blocks.filter(b => b.includes(marker));
  expect(found, `exactly one markdown block containing ${marker}`).toHaveLength(1);
  return found[0];
}

const fileSkeleton = block('## Ruled');
const template = block('<recommended word>');
const example = block('### web-4');
const choice = block('### ops-3');
const qaPair = block('**You asked');
const zoned = block('### web-6');
const task = block('### web-9');
const information = block('### ops-8');
const operational = block('### ops-7 ');
const cleared = block('→ CLEARED');
/** Every example item: each block with a word line (the zoned block shows headings only). */
const itemBlocks = blocks.filter(b => /^\*\*Your word:\*\*/m.test(b));
/** The example items that are decisions, and one of each other kind (section 2a). */
const decisionBlocks = [template, example, choice];
const kindBlocks = [task, information, operational];

/** The file skeleton with `item` posted at the top of `## Open`. */
const posted = (item: string) => fileSkeleton.replace('## Open\n', `## Open\n\n${item}\n`);
/** An item block's `**Your word:**` line. */
const wordLineOf = (item: string) => item.split('\n').find(line => line.startsWith('**Your word:**'))!;

describe('decision-protocol.md — its examples are what the tab parses', () => {
  it('the file skeleton parses with no problems and no items', () => {
    const parsed = parseDecisions(fileSkeleton);
    expect(parsed.problems).toEqual([]);
    expect(parsed.items).toEqual([]);
  });

  it('the file skeleton is the template `afx attention init` writes, and section 4 names the command above it (#1840)', () => {
    expect(`${fileSkeleton}\n`).toBe(DECISIONS_FILE_TEMPLATE);
    const section4 = doc.slice(doc.indexOf('## 4. The file\n'));
    expect(section4.indexOf('`afx attention init`')).toBeGreaterThan(0);
    expect(section4.indexOf('`afx attention init`')).toBeLessThan(section4.indexOf('```markdown'));
  });

  it('an item outside ## Open and ## Ruled is refused, and the doc says so; no example is one, and each above ## Open is (Issue #2437)', () => {
    const tabReads = doc.slice(doc.indexOf('### What the tab reads\n'), doc.indexOf('## 3. What the hub does\n'));
    expect(tabReads.replace(/\s+/g, ' ')).toContain(
      'An item outside `## Open` and `## Ruled`, above `## Open` or under any other heading, is refused: the tab does not show it but names it as a problem of the file, and `afx attention lint` reports its line.',
    );
    const options = { target: 'decisions-file', words: null, linkTarget: () => 'exists' } as const;
    const outsideFindings = (text: string) => lintDecisions(text, options).filter(f => f.message.includes('is outside ## Open and ## Ruled'));
    expect(parseDecisions(DECISIONS_FILE_TEMPLATE).problems).toEqual([]);
    for (const b of itemBlocks) {
      const heading = b.split('\n')[0];
      expect(parseDecisions(posted(b)).problems, heading).toEqual([]);
      expect(outsideFindings(posted(b)), heading).toEqual([]);
      const above = fileSkeleton.replace('## Open\n', `${b}\n\n## Open\n`);
      expect(parseDecisions(above).problems, heading).toEqual(['items-outside-open']);
      expect(outsideFindings(above), heading).toHaveLength(1);
    }
  });

  it('the item template reads its id, question and options; the first option is recommended and each carries its description', () => {
    const [item] = parseDecisions(posted(template)).items;
    expect(item.id).toBe('<name>-<n>');
    // The stamp placeholder is not a stamp, so it stays in the question as written.
    expect(item.stamp).toBeNull();
    expect(item.question).toMatch(/^<YYYY-MM-DD HH:mm UTC> · <The decision and its consequence, in plain words>$/);
    expect(item.options).toEqual([
      { word: '<recommended word>', description: '<what happens on that word>', recommended: true },
      { word: '<other word>', description: '<what happens on that word>', recommended: false },
    ]);
  });

  it('every example item parses with no problems and yields its options with descriptions (#2070)', () => {
    // The template, both decisions, and one item of each other kind.
    expect(itemBlocks).toEqual([...decisionBlocks, ...kindBlocks]);
    for (const b of itemBlocks) {
      const parsed = parseDecisions(posted(b));
      expect(parsed.problems).toEqual([]);
      expect(parsed.items).toHaveLength(1);
      const [item] = parsed.items;
      expect(item).toMatchObject({ problems: [], writable: true, currentRuling: '' });
      expect(item.options.length, item.id).toBeGreaterThanOrEqual(item.kind === 'decision' ? 2 : 1);
      for (const option of item.options) expect(option.description, `${item.id} ${option.word}`).not.toBe('');
      // Every description is on the word line, not borrowed from a body **Options:** entry.
      expect(b).not.toContain('**Options:**');
    }
  });

  it("every example item has section 2's shape: Impact, Context, the hub's check, a recommendation where its kind needs one, pinned links, the word line last (#2070)", () => {
    for (const b of itemBlocks) {
      const lines = b.split('\n');
      const labels = lines.filter(line => line.startsWith('- **')).map(line => /^- \*\*([^*]+?):\*\*/.exec(line)?.[1]);
      const [item] = parseDecisions(posted(b)).items;
      expect(labels.slice(0, 2)).toEqual(['Impact', 'Context']);
      // Section 2a: a task and an information item have no recommendation, nor has an operational item with one action.
      if (item.kind === 'decision' || (item.kind === 'operational' && item.options.length >= 2)) {
        expect(labels.slice(-3), item.id).toEqual(["Hub's check", expect.stringMatching(/^Recommendation \(.+\)$/), 'Links']);
      } else {
        expect(labels.slice(-2), item.id).toEqual(["Hub's check", 'Links']);
        expect(labels, item.id).not.toContainEqual(expect.stringMatching(/^Recommendation/));
      }
      expect(lines.at(-1)).toBe(wordLineOf(b));
      expect(lines.at(-2)).toBe('');
      expect(wordLineOf(b)).not.toMatch(/recommended\)/i);
    }
    for (const b of [example, choice, operational]) {
      const [item] = parseDecisions(posted(b)).items;
      const recommendation = b.split('\n').find(line => line.startsWith('- **Recommendation ('))!;
      // Exactly one option in backticks, and it is the first on the word line.
      expect([...recommendation.matchAll(/`([^`]+)`/g)].map(m => m[1])).toEqual([item.options[0].word]);
    }
  });

  it('each worked example links every artifact it rests on, each pinned to a commit or a fixed run, never a branch (#2070)', () => {
    const REPO_URL = 'https://github.com/example/app/';
    const urlsIn = (text: string) => (text.match(/https:\/\/\S+/g) ?? []).map(url => url.replace(/[;,.]$/, ''));
    const linksOf = (b: string) => b.split('\n').find(line => line.startsWith('- **Links:**'))!;
    // Read from each item: what its Testing/Measured and Hub's check name as read or relied on.
    const restsOn: [string, string[]][] = [
      [example, ['pull/412/commits/3f2c1ab', 'blob/3f2c1ab/codev/specs/412-session-expiry.md', 'actions/runs/7351', 'actions/runs/7352']],
      [choice, ['blob/9e41d0c/ops/backup-usage.csv', 'blob/9e41d0c/ops/restore-log.csv', 'blob/9e41d0c/ops/backup-price.md', 'blob/9e41d0c/ops/backup.yaml']],
      [task, ['actions/runs/7360']],
      [information, ['blob/b7d20e4/ops/load-test-search.md', 'actions/runs/7375']],
      [operational, ['actions/runs/7381', 'actions/runs/7389', 'blob/c41e9a2/ops/backup.yaml']],
    ];
    for (const [b, artifacts] of restsOn) {
      expect(urlsIn(linksOf(b))).toEqual(artifacts.map(artifact => REPO_URL + artifact));
      // Every URL in the item, Links or not, is pinned.
      for (const url of urlsIn(b)) {
        expect(url, url).toMatch(/^https:\/\/github\.com\/example\/app\/(?:blob\/[0-9a-f]{7,40}\/\S+|pull\/\d+\/commits\/[0-9a-f]{7,40}|actions\/runs\/\d+)$/);
      }
    }
    expect(example).toContain('Both runs are linked.');
  });

  it('two options sit on the word line only; three or more also get a table whose rows are the options (#2070)', () => {
    const [two] = parseDecisions(posted(example)).items;
    expect(two.options.map(o => o.word)).toEqual(['retry', 'signout']);
    expect(example).not.toMatch(/^\|/m);

    const [three] = parseDecisions(posted(choice)).items;
    expect(three.question).toBe('Backups stop on 2026-11-02 when their storage fills: pay for more, keep fewer days, or leave out uploaded files');
    expect(three.options.map(o => o.word)).toEqual(['storage', 'fewer', 'noattach']);
    const table = choice.split('\n').filter(line => line.startsWith('|'));
    expect(table[0]).toBe('| Option | What happens | What it costs | What a person sees |');
    expect(table.slice(2).map(row => /^\| `([^`]+)` \|/.exec(row)?.[1])).toEqual(three.options.map(o => o.word));
  });

  it('the worked example reads its question and options from the heading and the word line', () => {
    const [item] = parseDecisions(posted(example)).items;
    expect(item).toMatchObject({ id: 'web-4', qa: [] });
    expect(item.question).toBe('Keep the page when a session expires mid-edit, so nobody loses a draft?');
    expect(item.options).toEqual([
      { word: 'retry', description: 'merge the fix as built: refresh the sign-in in the background and keep the page', recommended: true },
      { word: 'signout', description: 'rework the fix to sign the person out and keep the draft on this device', recommended: false },
    ]);
  });

  it('"(recommended)" between a word and its ` = ` stops the tab reading the description, as section 2 warns', () => {
    expect(doc).toContain('Do not write "(recommended)"');
    const wordLine = wordLineOf(example);
    const marked = wordLine.replace('`retry` =', '`retry` (recommended) =');
    const [item] = parseDecisions(posted(example.replace(wordLine, marked))).items;
    expect(item.options[0]).toEqual({ word: 'retry', description: '', recommended: true });
  });

  it('a rewrite in place (same id, new stamp) refuses a word sent from the old text (3d)', () => {
    const text = posted(example);
    const [before] = parseDecisions(text).items;
    const rewritten = posted(example.replace('2026-10-18 01:40 UTC', '2026-10-18 03:15 UTC'));
    const [after] = parseDecisions(rewritten).items;
    expect(after.id).toBe(before.id);
    const result = spliceRuling(rewritten, { id: 'web-4', word: 'retry', fingerprint: before.fingerprint });
    expect(result).toMatchObject({ ok: false, code: 'item-changed' });
    expect(doc.replace(/\s+/g, ' ')).toContain('a word the owner sends from the old text is refused');
  });

  it("the chat example's Waiting on you list gives each worked example's words, the recommended one first (3e)", () => {
    const chat = [...doc.matchAll(/^```text\n([\s\S]*?)^```$/gm)].map(m => m[1]).find(b => b.includes('Waiting on you:\n')) ?? '';
    const waiting = chat.slice(chat.indexOf('Waiting on you:\n'));
    for (const b of [example, choice]) {
      const [item] = parseDecisions(posted(b)).items;
      const line = waiting.split('\n').find(l => l.includes(`(${item.id}):`));
      expect(line, item.id).toMatch(new RegExp(`: ${item.options.map(o => `\`${o.word}\``).join(' / ')}$`));
    }
  });

  it('the flow rules of #2070 are stated: file intake, the hub checks and lints before posting, named corrections, chat', () => {
    const prose = doc.replace(/\s+/g, ' ');
    // Section 1: the file form beside the quoted one.
    expect(doc).toContain("afx send architect:main 'DECISION <name>-<n>: <question>\n<path to the file holding the item>'");
    expect(doc).toContain("afx send architect:main 'DECISION <name>-<n>: <question>\n<the item, exactly as it should appear>'");
    // Section 3 step 1: check, then lint, then post.
    expect(prose).toMatch(/1\. \*\*Check\.\*\* Before posting.*`afx attention lint <file>`.*posts only when the lint reports nothing to fix\..*2\. \*\*Post\.\*\*/);
    // 3d and 3e.
    expect(prose).toContain('"Earlier you were told X. That was mine and it was wrong; this replaces it."');
    expect(prose).toContain('A departure from something the owner approved is named as one');
    expect(prose).toContain('A plain "ok"** approves only when exactly one thing is waiting. With several, the hub asks which, in one line, and touches nothing.');
    expect(prose).toContain('ends with a "Waiting on you" list');
    // Before an item at all.
    expect(prose).toContain('ask what the owner could notice that the agents could not');
  });

  it('the old fixed-label rule is gone: labels between Context and Recommendation fit the item', () => {
    expect(doc).not.toContain('never rename them');
    expect(doc).not.toContain('**Root cause:**');
    expect(doc.replace(/\s+/g, ' ')).toContain('The labels between `Context` and `Recommendation` are chosen to fit the item');
  });

  it("the worked example's stamp converts using only the zone it carries", () => {
    const [item] = parseDecisions(posted(example)).items;
    expect(item.stamp).toEqual({ raw: '2026-10-18 01:40 UTC', instant: '2026-10-18T01:40:00.000Z' });
  });

  it('agents write stamps as YYYY-MM-DD HH:mm UTC: every dated example stamp is that form, and the command the doc gives prints it', () => {
    const stamps = blocks.flatMap(b => [...b.matchAll(/^### \S+ · (\d{4}-\d{2}-\d{2} [^·]*?) · /gm)].map(m => m[1]));
    expect(stamps.length).toBeGreaterThan(0);
    for (const stamp of stamps) expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
    expect(template).toContain('### <name>-<n> · <YYYY-MM-DD HH:mm UTC> · ');
    expect(doc).toContain("`date -u '+%Y-%m-%d %H:%M UTC'`");
    // What that command prints at 01:05 UTC.
    expect(resolveStamp('2026-10-18 01:05 UTC')).toEqual({ raw: '2026-10-18 01:05 UTC', instant: '2026-10-18T01:05:00.000Z' });
  });

  it('a submit writes the word and comment after the word line, the notice names them, and the card is then ruled', () => {
    const text = posted(example);
    const [before] = parseDecisions(text).items;
    const request = { id: 'web-4', word: 'retry', comment: 'Ship it after the release.', fingerprint: before.fingerprint };
    const result = spliceRuling(text, request);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain(`${wordLineOf(example)}\nretry\n\nShip it after the release.\n`);
    const [after] = parseDecisions(result.text).items;
    expect(after.currentRuling).toBe('retry\n\nShip it after the release.');
    expect(after.writable).toBe(false);
    expect(rulingNotice(request)).toBe('RULED web-4: retry\nShip it after the release.');
    expect(doc).toContain('`RULED <id>: <word>`');
    // The comment survives the hub's relay and its `## Ruled` record, not only the notice.
    expect(doc).toMatch(/'RULING <id>: <word> \(owner, <time> UTC\)'`, with the owner's\s+comment verbatim/);
    expect(doc).toContain('→ `<word>` — "<comment>"');
  });

  it("the owner's question blocks the card until the hub lifts it into a You asked / answer pair (3c)", () => {
    const text = posted(example);
    const [before] = parseDecisions(text).items;
    const question = 'Could retry hide a real sign-out from the user?';
    const request = { id: 'web-4', comment: question, fingerprint: before.fingerprint };
    const asked = spliceRuling(text, request);
    expect(asked.ok).toBe(true);
    if (!asked.ok) return;
    expect(parseDecisions(asked.text).items[0]).toMatchObject({ currentRuling: question, writable: false });
    expect(rulingNotice(request)).toBe(`ANSWERED web-4 in the owner's own words:\n${question}`);
    expect(doc).toContain("`ANSWERED <id> in the owner's own words:`");
    expect(doc).not.toContain('`QUESTION <id>:`');

    // The hub pastes the pair above the word line and leaves nothing under it.
    const answered = posted(example.replace('\n\n**Your word:**', `\n\n${qaPair}\n\n**Your word:**`));
    const [item] = parseDecisions(answered).items;
    expect(item).toMatchObject({ problems: [], writable: true, currentRuling: '' });
    expect(item.qa).toEqual([
      { kind: 'asked', time: '02:05 UTC', instant: expect.stringMatching(/T02:05:00\.000Z$/), timeOnly: true, markdown: `"${question}"`, answered: true },
      {
        kind: 'answer',
        name: 'Web',
        time: '02:12 UTC',
        instant: expect.stringMatching(/T02:12:00\.000Z$/),
        timeOnly: true,
        markdown:
          'No. A refresh that fails still signs the user out and says why.\n' +
          'Main checked the test that forces a failed refresh: it signs out and shows the message.',
      },
    ]);
    expect(item.bodyMarkdown).not.toContain('You asked');
    expect(item.options.map(o => o.description)[0]).toBe('merge the fix as built: refresh the sign-in in the background and keep the page');
  });

  it("a word typed by hand where the file's header says rules the item; on the word line itself it does not", () => {
    expect(fileSkeleton).toContain("one word on the line under an item's **Your word:** line");
    const wordLine = wordLineOf(example);
    const under = parseDecisions(posted(example.replace(wordLine, `${wordLine}\nretry`))).items[0];
    expect(under).toMatchObject({ currentRuling: 'retry', writable: false });
    const onLine = parseDecisions(posted(example.replace(wordLine, `${wordLine} retry`))).items[0];
    expect(onLine).toMatchObject({ currentRuling: '', writable: true });
  });

  it('every time the hub writes is UTC: no placeholder leaves the zone open, and the doc gives the command', () => {
    expect(doc).not.toContain('<time> <zone>');
    expect(doc).toContain("`date -u '+%H:%M UTC'`");
    for (const b of blocks) {
      for (const [, time] of b.matchAll(/\*\*(?:You asked|.+?'s answer) \(([^)]*)\):\*\*/g)) expect(time).toMatch(/^\d{2}:\d{2} UTC$/);
    }
  });

  it('no time in the doc assumes a zone: every example time carries one or its file names one, and none is written as PT-only', () => {
    expect(doc).not.toMatch(/(?:am|pm) PT\b/);
    expect(doc).not.toMatch(/_Zone: PT_/);
    for (const b of blocks) if (!b.includes('_Zone: ')) expect(b).not.toMatch(/\d{1,2}:\d{2} (?:am|pm)(?! [A-Z])/);
  });

  describe("the file-zone example: a bare time converts, a heading without a stamp keeps its question (#1836)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reads the bare time as today in the file zone, with no reason on either heading', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-15T17:00:00.000Z'));
      const items = parseDecisions(zoned).items;
      expect(items.map(i => [i.id, i.stamp, i.question])).toEqual([
        ['web-6', { raw: '01:40', instant: '2026-01-15T01:40:00.000Z', timeOnly: true }, 'Should the export keep the old column names?'],
        ['web-5', null, 'Should the nightly report move to the morning?'],
      ]);
      expect(resolveStamp('01:40', 'UTC')).toEqual(items[0].stamp);
      expect(doc).toContain('`_Zone: <zone>_`');
    });

    it('the file template ships `_Zone: UTC_`, and a bare time posted into it converts in UTC', () => {
      expect(fileSkeleton).toContain('_Status: 0 open._\n_Zone: UTC_\n');
      expect(doc).toContain('The `_Zone: UTC_` line stays UTC.');
      expect(doc).toContain('the file\'s `_Zone: UTC_` line stays UTC (section 4)');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-15T17:00:00.000Z'));
      const bareTime = example.replace('2026-10-18 01:40 UTC', '21:40');
      const [item] = parseDecisions(posted(bareTime)).items;
      expect(item.stamp).toEqual({ raw: '21:40', instant: '2026-01-15T21:40:00.000Z', timeOnly: true });
      // A person's time in another zone, typed into the same file, keeps its own zone.
      const typed = parseDecisions(posted(example.replace('2026-10-18 01:40 UTC', '4:40 pm ET'))).items[0];
      expect(typed.stamp).toEqual({ raw: '4:40 pm ET', instant: '2026-01-15T21:40:00.000Z', timeOnly: true });
    });

    it('without the zone line, the bare time is shown as written with no reason', () => {
      const [item] = parseDecisions(zoned.replace(/^_Zone: .*\n/m, '')).items;
      expect(item.stamp).toEqual({ raw: '01:40', instant: null, timeOnly: true });
    });
  });

  it('every zone the doc names converts, and the ambiguous abbreviations it names do not', () => {
    const zones = ['PT', 'MT', 'CT', 'ET', 'AKT', 'HT', 'UTC', 'GMT', 'EST', 'EDT', 'CET', 'CEST', 'JST', 'AEST', 'AEDT', 'CST',
      '+05:30', 'UTC+5:30', 'GMT-3', 'Europe/Berlin'];
    for (const zone of zones) {
      expect(doc).toContain(`\`${zone}\``);
      expect(resolveStamp(`2026-01-15 9:00 am ${zone}`)?.instant, zone).not.toBeNull();
    }
    expect(resolveStamp('2026-01-15 9:00 am CST')?.instant).toBe('2026-01-15T15:00:00.000Z');
    for (const zone of ['IST', 'BST', 'AST']) {
      expect(doc).toContain(`\`${zone}\``);
      expect(resolveStamp(`2026-01-15 9:00 am ${zone}`)?.unconvertedReason, zone).toBe('unknown-zone');
    }
  });
});

describe('decision-protocol.md — the four kinds and the questions (Spec 2209, S17)', () => {
  const prose = doc.replace(/\s+/g, ' ');
  const WORDS = parseWordList(DECISION_WORDS_TEMPLATE);

  it('has one example of each kind, and each reads as its kind', () => {
    const kinds = itemBlocks.map(b => parseDecisions(posted(b)).items[0].kind);
    expect(kinds).toEqual(['decision', 'decision', 'decision', 'task', 'information', 'operational']);
    // A decision needs no kind line; the other three start with theirs, as the first line under the heading.
    for (const b of decisionBlocks) expect(b).not.toContain('**Kind:**');
    for (const [b, kind] of [[task, 'task'], [information, 'information'], [operational, 'operational']] as const) {
      expect(b.split('\n')[2]).toBe(`**Kind:** ${kind}`);
    }
  });

  it('each kind example passes the lint, with the starter word list and no relative link', () => {
    for (const b of [...decisionBlocks.slice(1), ...kindBlocks]) {
      const findings = lintDecisions(b, { target: 'items', words: WORDS, linkTarget: () => 'missing' });
      expect(findings, b.split('\n')[0]).toEqual([]);
    }
  });

  it("each kind takes its words: a task's done, an information item's seen, an operational item's action, and the hub is told", () => {
    const words: [string, string[]][] = [[task, ['done', 'cannot']], [information, ['seen']], [operational, ['retry', 'wait']]];
    for (const [b, expected] of words) {
      const text = posted(b);
      const [item] = parseDecisions(text).items;
      expect(item.options.map(o => o.word)).toEqual(expected);
      const request = { id: item.id, word: expected[0], fingerprint: item.fingerprint };
      const result = spliceRuling(text, request);
      expect(result.ok, item.id).toBe(true);
      if (!result.ok) continue;
      expect(parseDecisions(result.text).items[0]).toMatchObject({ currentRuling: expected[0], writable: false });
      expect(rulingNotice(request)).toBe(`RULED ${item.id}: ${expected[0]}`);
    }
  });

  it("section 2a's word table is the lint's: a task's other words, an information item's, and a recommendation on a task are each reported or not", () => {
    const lintOf = (b: string) => lintDecisions(b, { target: 'items', words: WORDS, linkTarget: () => 'missing' }).map(f => f.message);
    expect(lintOf(task.replace('`cannot` =', '`later` ='))).toContainEqual(expect.stringContaining("a task's words are `done` then `cannot`"));
    expect(lintOf(information.replace('`seen` = close it', '`seen` = close it / `more` = ask for more'))).toContainEqual(
      expect.stringContaining("an information item's one word is `seen`"),
    );
    // An operational item with two actions needs its recommendation; a decision's table rule holds for it too.
    expect(lintOf(operational.replace(/^- \*\*Recommendation.*\n/m, ''))).toContainEqual(expect.stringContaining('no **Recommendation:** bullet'));
    for (const row of ['| Decision | Two or more options | Required, names the first | Required |', '| Task | Exactly `done`, then `cannot` | Not needed | n/a |',
      '| Information | Exactly `seen` | Not needed | n/a |', '| Operational | One or more actions, or `seen` | Required when there are two or more | Required |']) {
      expect(doc).toContain(row);
    }
  });

  it('a kind line anywhere but first is text, an unknown kind takes no word, and no kind line is a decision', () => {
    const late = parseDecisions(posted(task.replace('**Kind:** task\n\n', '').replace('- **Context:**', '**Kind:** task\n- **Context:**')));
    expect(late.items[0].kind).toBe('decision');
    const unknown = parseDecisions(posted(task.replace('**Kind:** task', '**Kind:** chore'))).items[0];
    expect(unknown).toMatchObject({ kind: 'unknown', writable: false });
    expect(prose).toContain('An item without one is a decision, so a file written before kinds reads as it always did.');
    expect(prose).toContain('A kind line anywhere else is ordinary text, and the lint says so.');
  });

  it("the tab's groups, their order and the word labels are the page's own", () => {
    const kindsSource = read('packages/workspace-views/src/components/decisions/kinds.ts');
    const headings = [...kindsSource.matchAll(/\{ kind: '(\w+)', heading: '([^']+)' \}/g)].map(m => m[2]).filter(h => h !== 'Unknown kind');
    expect(prose).toContain(`in this order: ${headings.join(', ')}, each group`);
    for (const [, label] of kindsSource.matchAll(/wordLabel: '([^']+)'/g)) expect(prose).toContain(`"${label}"`);
    expect(prose).toContain('under the label "Closed"');
  });

  it("names History by the label the page shows, and says what is in it (Spec 2338)", () => {
    const history = read('packages/workspace-views/src/components/decisions/History.tsx');
    const label = /<summary>([^<]+)<\/summary>/.exec(history)?.[1];
    expect(label).toBe('History');
    expect(prose).toContain(`in the group "${label}" at the bottom of the page`);
    expect(prose).toContain('it lists the last fifty topics');
    expect(prose).toContain('A line the record holds is shown as its item, never twice.');
    expect(prose).toContain('One box at the top searches every topic, not only the fifty.');
  });

  it('a task never asks for a secret through the tab, and says so in the words the page shows', () => {
    const shown = /<p className="decisions-no-secrets">([^<]+)<\/p>/.exec(read('packages/workspace-views/src/components/decisions/AskForm.tsx'))?.[1];
    expect(shown).toBe('Do not type a password or key here.');
    expect(prose).toContain(`**A task never asks for a secret through the tab.**`);
    expect(prose).toContain(`"${shown}"`);
    expect(task).toContain('type nothing from it here');
  });

  it('the message that opens an item starts with its kind, and two more close one: CLEARED and WITHDRAWN', () => {
    expect(prose).toContain('The first line is `<KIND> <name>-<n>: <title>`. `<KIND>` is the item\'s kind (section 2a): `DECISION`, `TASK`, `INFORMATION` or `OPERATIONAL`.');
    expect(prose).toContain('`CLEARED <id>: <what happened>`');
    expect(prose).toContain('`WITHDRAWN <id>: <why>`');
    expect(prose).toContain('``- **<id>** · <title> → CLEARED <time> UTC: <what happened>``');
    expect(prose).toContain('``- **<id>** · <title> → WITHDRAWN <time> UTC: <why>``');
    // The example record is that form, for the operational example.
    const [item] = parseDecisions(posted(operational)).items;
    expect(cleared).toMatch(new RegExp(`^- \\*\\*${item.id}\\*\\* · ${item.question.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} → CLEARED \\d{2}:\\d{2} UTC: \\S`));
    // A task's done is checked by the architect, and a failure raises a new task.
    expect(prose).toContain("On a task's `done`, the architect first checks that the task worked; if it did not, it raises a new task");
  });

  it("the question message in 3c is what Tower sends the item's architect, header and all", () => {
    const message = doc.match(/^```text\n(### \[USER via Attention tab[\s\S]*?)^```$/m)?.[1].trimEnd();
    expect(message).toBeDefined();
    const time = /\| (\S+)\] ###/.exec(message!)?.[1];
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(time!));
      const [item] = parseDecisions(posted(example)).items;
      const body = questionMessage({ id: item.id, number: 1, title: item.question, text: 'Could retry hide a real sign-out from the user?' });
      expect(message).toBe(formatUserViaAttentionTabMessage('web', body));
    } finally {
      vi.useRealTimers();
    }
  });

  it("the answer commands in 3c are the one the message gives, with a file or in quotes", () => {
    const command = /^Answer it on the item, in plain words: (.*) --file <file>$/m.exec(doc)?.[1];
    expect(command).toBe('afx attention answer web-4 1');
    expect(doc).toContain(`${command} --file answer.md\n`);
    expect(doc).toContain(`${command} 'No. A refresh that fails`);
    expect(prose).toContain('`afx attention show <id>` still prints the item\'s questions and answers, open or closed.');
    expect(prose).toContain('A question or an answer holds at most 10,000 characters');
  });
});

describe("decision-protocol.md — the owner's requests to main (Spec 2269)", () => {
  const prose = doc.replace(/\s+/g, ' ');
  const section = doc.slice(doc.indexOf('### 3f. Requests from the owner'), doc.indexOf('## 4. The file\n'));
  const ID = 'request.3f9a2c1b';

  it('3f sits between 3e and section 4, and the opening points at it', () => {
    expect(doc.indexOf('### 3f. Requests from the owner')).toBeGreaterThan(doc.indexOf('### 3e. Chat'));
    expect(section).toContain('```text');
    expect(prose).toContain('A request is not an item and never enters the file; `main` answers it with the same command, in a thread of its own (section 3f).');
  });

  it("the request message in 3f is what Tower sends main, header and all", () => {
    const message = section.match(/^```text\n(### \[USER via Attention tab[\s\S]*?)^```$/m)?.[1].trimEnd();
    expect(message).toBeDefined();
    const time = /\| (\S+)\] ###/.exec(message!)?.[1];
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(time!));
      const body = requestMessage({ id: ID, number: 1, text: "Why did last night's backup fail? Run it again if it was the network." });
      expect(message).toBe(formatUserViaAttentionTabMessage('main', body));
    } finally {
      vi.useRealTimers();
    }
  });

  it("the reply's heading, the answer command and the DONE line are Tower's own", () => {
    const sectionProse = section.replace(/\s+/g, ' ');
    const replyHeading = requestMessage({ id: ID, number: 2, text: 'Yes.' }).split('\n')[0];
    expect(sectionProse).toContain(`\`${replyHeading}\``);
    expect(sectionProse).toContain(`\`${requestDoneNotice(ID)}\``);
    const command = /^Answer it in plain words: (.*) --file <file>$/m.exec(section)?.[1];
    expect(command).toBe(`afx attention answer ${ID} 1`);
    expect(sectionProse).toContain(`\`${command} --file answer.md\``);
  });

  it('names the reserved prefix the lint refuses, and the commands that list and print requests', () => {
    const sectionProse = section.replace(/\s+/g, ' ');
    const findings = lintDecisions(`### ${ID} · 2026-10-18 01:40 UTC · A question?\n`, { target: 'items', words: null, linkTarget: () => 'exists' });
    expect(findings.map(f => f.message)).toContainEqual(expect.stringMatching(/^the id begins request\., which Tower keeps for requests/));
    expect(sectionProse).toContain('No item\'s id begins `request.`, and `afx attention lint` reports one that does.');
    // Spec 2294: nor `stuck.`, the prefix of the entries Tower makes itself.
    expect(sectionProse).toContain('Their ids begin `stuck.`, which no item\'s does either: the lint reports one.');
    expect(sectionProse).toContain('**`afx attention requests`** lists the workspace\'s open requests');
    expect(sectionProse).toContain('`afx attention show <request-id>` prints a request\'s thread, `(open)` or `(done)`.');
  });

  it('3f says what tracking is, that an answer brings a request back, and what to do when the Machine Manager asks (Spec 2299)', () => {
    const sectionProse = section.replace(/\s+/g, ' ');
    expect(sectionProse).toContain('beside Done: it leaves their open list for a collapsed Tracking list, where it stays until an architect answers it again');
    expect(sectionProse).toContain('Each new answer brings the request back to the owner\'s open list');
    expect(sectionProse).toContain('write the whole answer, not an addition');
    expect(sectionProse).toContain('asked for the news, answer the request');
    expect(sectionProse).toContain('`afx attention track <request-id>` is the owner\'s Track from a terminal');
  });
});

describe('decision-protocol.md — reaches both trees and is linked where adopters look', () => {
  it('the instance copy is byte-identical to the skeleton', () => {
    expect(read('codev/resources/decision-protocol.md')).toBe(doc);
  });

  for (const tree of ['codev', 'codev-skeleton']) {
    it(`${tree}: the Attention tab section of agent-farm.md links the doc, and the link resolves`, () => {
      const rel = `${tree}/resources/commands/agent-farm.md`;
      const section = read(rel).match(/^### Attention tab\n[\s\S]*?(?=^### )/m)?.[0] ?? '';
      expect(section).toContain('](../decision-protocol.md)');
      expect(section.split('\n\n')[1]).toMatch(/^Turn the tab on with `afx attention init`\./);
      expect(existsSync(resolve(REPO, dirname(rel), '../decision-protocol.md'))).toBe(true);
    });

    it(`${tree}: agent-farm.md describes the four kinds, the questions and the commands that answer them (S17)`, () => {
      const reference = read(`${tree}/resources/commands/agent-farm.md`);
      const section = reference.match(/^### Attention tab\n[\s\S]*?(?=^### )/m)?.[0] ?? '';
      for (const kind of ['decision', 'task', 'information', 'operational']) expect(section).toContain(`**${kind}**`);
      expect(section).toContain('`QUESTION <id> #<n>: <title>`');
      expect(section).not.toContain('The file is the only state');
      for (const heading of ['### afx attention init', '### afx attention lint', '### afx attention answer', '### afx attention show']) {
        expect(reference, heading).toContain(`\n${heading}\n`);
      }
      expect(reference).toContain('afx attention answer <id> <number> [<answer>] [--file <path>]');
      expect(reference).toContain('afx machine attention [--tower <tower>] [--workspace <name>] [--json]');
    });

    it(`${tree}: the architect role points at the doc`, () => {
      expect(read(`${tree}/roles/architect.md`)).toContain('`codev/resources/decision-protocol.md`');
      expect(read(`${tree}/roles/architect.md`)).toContain('run `afx attention init` and follow `codev/resources/decision-protocol.md`');
    });

    it(`${tree}: the architect role raises each kind and answers a question on the item (S17)`, () => {
      const role = read(`${tree}/roles/architect.md`).replace(/\s+/g, ' ');
      expect(role).toContain('`DECISION`, `TASK`, `INFORMATION` or `OPERATIONAL`');
      expect(role).toContain('`CLEARED <id>: <what happened>`');
      expect(role).toContain('`afx attention answer <id> <number> --file <file>`');
    });

    it(`${tree}: the role, and the command reference, teach the owner's requests to main (Spec 2269)`, () => {
      const role = read(`${tree}/roles/architect.md`).replace(/\s+/g, ' ');
      expect(role).toContain('it arrives as `REQUEST <request-id> #<n>`. Answer it with the same command');
      expect(role).toContain('`afx attention requests` lists the open ones.');
      const reference = read(`${tree}/resources/commands/agent-farm.md`);
      expect(reference).toContain('\n### afx attention requests\n');
      const section = reference.match(/^### Attention tab\n[\s\S]*?(?=^### )/m)?.[0] ?? '';
      expect(section).toContain('**Requests.**');
      expect(section).toContain('`REQUEST <request-id> #1 from the owner`');
      expect(section).toContain('](#afx-attention-requests)');
    });

    it(`${tree}: the role and the command reference teach tracking (Spec 2299)`, () => {
      const role = read(`${tree}/roles/architect.md`).replace(/\s+/g, ' ');
      expect(role).toContain('it takes answers as before, and a new one brings it back to their open list');
      const reference = read(`${tree}/resources/commands/agent-farm.md`);
      for (const heading of ['### afx attention track', '### afx attention tracked']) expect(reference, heading).toContain(`\n${heading}\n`);
      expect(reference).toContain('afx attention show <id> [--workspace <workspace>]');
      const section = reference.match(/^### Attention tab\n[\s\S]*?(?=^### )/m)?.[0] ?? '';
      expect(section).toContain('**Tracking.**');
      expect(section).toContain('](#afx-attention-tracked)');
    });

    it(`${tree}: the architect role leads a decision with its impact, not the old fixed labels (#2070)`, () => {
      const role = read(`${tree}/roles/architect.md`);
      expect(role).not.toContain('Problem · Root Cause · Fix · Testing');
      expect(role).toMatch(/lead with its \*\*Impact\*\*/);
    });
  }

  it('the afx skill gives the Attention commands, the same in all four copies (S17)', () => {
    const copies = ['.claude/skills/afx/SKILL.md', '.codex/skills/afx/SKILL.md', 'codev-skeleton/.claude/skills/afx/SKILL.md', 'codev-skeleton/.codex/skills/afx/SKILL.md'].map(read);
    for (const copy of copies.slice(1)) expect(copy).toBe(copies[0]);
    for (const command of ['afx attention init', 'afx attention lint [file]', 'afx attention answer <id> <n>', 'afx attention show <id>', 'afx machine attention [--tower <tower>]']) {
      expect(copies[0], command).toContain(command);
    }
    expect(copies[0]).toContain('decision, task, information or operational');
    // Spec 2269: the owner's requests to main.
    expect(copies[0]).toContain('afx attention requests');
    expect(copies[0]).toContain('`REQUEST <request-id> #<n>`');
    // Spec 2299: tracking one.
    for (const command of ['afx attention track <id>', 'afx attention tracked', 'afx attention show <id> --workspace <name>']) {
      expect(copies[0], command).toContain(command);
    }
  });

  it('the architecture notes say where the questions live: the file is no longer the only state (S17)', () => {
    const arch = read('codev/resources/arch.md');
    expect(arch).not.toContain('The file is the only state');
    expect(arch).toContain('`attention_thread`');
    expect(arch).toContain('`attention_request_tracked`');
  });

  it("the doc's own link to agent-farm.md resolves", () => {
    expect(doc).toContain('](commands/agent-farm.md)');
    expect(existsSync(resolve(REPO, 'codev-skeleton/resources/commands/agent-farm.md'))).toBe(true);
  });
});
