/**
 * Issue #1826 — the owner decisions process ships with the Decisions tab.
 *
 * `resources/decision-protocol.md` is the canonical description of the file the tab
 * parses, so its examples run through the tab's own parser, splice and notice: a format
 * change on either side that the other does not follow fails here. The twin and link
 * checks are the standing "grep both trees" lesson, executed.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseDecisions } from '../servers/decisions/parse.js';
import { spliceRuling } from '../servers/decisions/splice.js';
import { rulingNotice } from '../servers/decisions/notice.js';
import { resolveStamp } from '../servers/decisions/stamp.js';
import { DECISIONS_FILE_TEMPLATE } from '../servers/decisions/template.js';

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
/** Every example item: each block with a word line (the zoned block shows headings only). */
const itemBlocks = blocks.filter(b => /^\*\*Your word:\*\*/m.test(b));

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

  it('the file skeleton is the template `afx decisions init` writes, and section 4 names the command above it (#1840)', () => {
    expect(`${fileSkeleton}\n`).toBe(DECISIONS_FILE_TEMPLATE);
    const section4 = doc.slice(doc.indexOf('## 4. The file\n'));
    expect(section4.indexOf('`afx decisions init`')).toBeGreaterThan(0);
    expect(section4.indexOf('`afx decisions init`')).toBeLessThan(section4.indexOf('```markdown'));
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
    // The template and both worked examples.
    expect(itemBlocks).toEqual([template, example, choice]);
    for (const b of itemBlocks) {
      const parsed = parseDecisions(posted(b));
      expect(parsed.problems).toEqual([]);
      expect(parsed.items).toHaveLength(1);
      const [item] = parsed.items;
      expect(item).toMatchObject({ problems: [], writable: true, currentRuling: '' });
      expect(item.options.length, item.id).toBeGreaterThanOrEqual(2);
      for (const option of item.options) expect(option.description, `${item.id} ${option.word}`).not.toBe('');
      // Every description is on the word line, not borrowed from a body **Options:** entry.
      expect(b).not.toContain('**Options:**');
    }
  });

  it("every example item has section 2's shape: Impact, Context, the hub's check, one recommendation, pinned links, the word line last (#2070)", () => {
    for (const b of itemBlocks) {
      const lines = b.split('\n');
      const labels = lines.filter(line => line.startsWith('- **')).map(line => /^- \*\*([^*]+?):\*\*/.exec(line)?.[1]);
      expect(labels.slice(0, 2)).toEqual(['Impact', 'Context']);
      expect(labels.slice(-3)).toEqual(["Hub's check", expect.stringMatching(/^Recommendation \(.+\)$/), 'Links']);
      expect(lines.at(-1)).toBe(wordLineOf(b));
      expect(lines.at(-2)).toBe('');
      expect(wordLineOf(b)).not.toMatch(/recommended\)/i);
    }
    for (const b of [example, choice]) {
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

  it('a rewrite in place (same id, new stamp) refuses a submit started on the old text (3d)', () => {
    const text = posted(example);
    const [before] = parseDecisions(text).items;
    const rewritten = posted(example.replace('2026-10-18 01:40 UTC', '2026-10-18 03:15 UTC'));
    const [after] = parseDecisions(rewritten).items;
    expect(after.id).toBe(before.id);
    const result = spliceRuling(rewritten, { id: 'web-4', word: 'retry', fingerprint: before.fingerprint });
    expect(result).toMatchObject({ ok: false, code: 'item-changed' });
    expect(doc.replace(/\s+/g, ' ')).toContain('a submit the owner started on the old text is refused');
  });

  it("the chat example's Waiting on you list gives each worked example's words, the recommended one first (3e)", () => {
    const chat = doc.match(/^```text\n([\s\S]*?)^```$/m)?.[1] ?? '';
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
    expect(prose).toMatch(/1\. \*\*Check\.\*\* Before posting.*`afx decisions lint <file>`.*posts only when the lint reports nothing to fix\. 2\. \*\*Post\.\*\*/);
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
    expect(rulingNotice(request)).toBe(`QUESTION web-4:\n${question}`);
    expect(doc).toContain('`QUESTION <id>:`');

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

describe('decision-protocol.md — reaches both trees and is linked where adopters look', () => {
  it('the instance copy is byte-identical to the skeleton', () => {
    expect(read('codev/resources/decision-protocol.md')).toBe(doc);
  });

  for (const tree of ['codev', 'codev-skeleton']) {
    it(`${tree}: the Decisions tab section of agent-farm.md links the doc, and the link resolves`, () => {
      const rel = `${tree}/resources/commands/agent-farm.md`;
      const section = read(rel).match(/^### Decisions tab\n[\s\S]*?(?=^### )/m)?.[0] ?? '';
      expect(section).toContain('](../decision-protocol.md)');
      expect(section.split('\n\n')[1]).toMatch(/^Turn the tab on with `afx decisions init`\./);
      expect(existsSync(resolve(REPO, dirname(rel), '../decision-protocol.md'))).toBe(true);
    });

    it(`${tree}: the architect role points at the doc`, () => {
      expect(read(`${tree}/roles/architect.md`)).toContain('`codev/resources/decision-protocol.md`');
      expect(read(`${tree}/roles/architect.md`)).toContain('run `afx decisions init` and follow `codev/resources/decision-protocol.md`');
    });

    it(`${tree}: the architect role leads a decision with its impact, not the old fixed labels (#2070)`, () => {
      const role = read(`${tree}/roles/architect.md`);
      expect(role).not.toContain('Problem · Root Cause · Fix · Testing');
      expect(role).toMatch(/lead with its \*\*Impact\*\*/);
    });
  }

  it("the doc's own link to agent-farm.md resolves", () => {
    expect(doc).toContain('](commands/agent-farm.md)');
    expect(existsSync(resolve(REPO, 'codev-skeleton/resources/commands/agent-farm.md'))).toBe(true);
  });
});
