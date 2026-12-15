/**
 * Finding a reply in the mirror's rows (Spec 2136, R6.3), and the screen facts it rests on
 * (`contract.ts`), over hand-built rows: each kind of row that ends a reply, labels skipped, the
 * status line's two facts, and the swap's normalising.
 */

import { describe, expect, it } from 'vitest';
import { isLabel, isReplyBullet, isWholeFrame, readStatus } from '../contract.js';
import { replyAt, replyBullets, replyFromTop } from '../extract.js';
import { matchesCard, normalizeForSwap, swapKey } from '../normalize.js';

const REPLY = ['⏺ The first row of the reply,', '  and its second row.', '', '  A second paragraph.'];

describe('the reply\'s bullet', () => {
  it('a bullet with text is a reply\'s; a label or a bullet alone is not', () => {
    expect(isReplyBullet('⏺ The reply starts here.')).toBe(true);
    expect(isReplyBullet('● The reply starts here.')).toBe(true);
    expect(isReplyBullet('⏺')).toBe(false);
    expect(isReplyBullet('⏺ Bash(echo hello)')).toBe(false);
    expect(isReplyBullet('⏺ Update(src/a.ts)')).toBe(false);
    expect(isReplyBullet('⏺ notion - search (MCP)(query: "x")')).toBe(false);
    expect(isReplyBullet('⏺ Reading 1 file… (ctrl+o to expand)')).toBe(false);
    expect(isReplyBullet('⏺ Read 2 files (ctrl+o to expand)')).toBe(false);
    expect(isReplyBullet('⏺ Searched for 3 patterns, read 2 files (ctrl+o to expand)')).toBe(false);
    expect(isReplyBullet('⏺ User answered Claude\'s questions:')).toBe(false);
    expect(isReplyBullet('  The reply')).toBe(false);
  });

  it('labels drawn with the bullet off (two spaces) are labels too', () => {
    expect(isLabel('  Bash(echo hello)')).toBe(true);
    expect(isLabel('  Reading 1 file… (ctrl+o to expand)')).toBe(true);
    expect(isLabel('  Read 1 file (ctrl+o to expand)')).toBe(true);
    expect(isLabel('  The reply goes on (as replies do).')).toBe(false);
  });

  it('any tool\'s name before `(` is a label, a tool Tower has never seen included; it fails closed', () => {
    for (const label of ['my_lookup_tool(q: "x")', 'lookup.v2(q)', 'tool-with-dashes(x)', 'Ünïcode_tool(x)', 'claude-in-chrome - navigate (MCP)(url: "x")', 'a server name - do (MCP)(x)']) {
      expect(isReplyBullet(`⏺ ${label}`)).toBe(false);
      expect(isLabel(`⏺ ${label}`)).toBe(true);
      expect(isLabel(`  ${label}`)).toBe(true);
    }
    // A reply whose first word runs into `(` is taken for a label: the fallback, never a leak.
    expect(isReplyBullet('⏺ f(x) is a function of x.')).toBe(false);
    // A reply that mentions a call later on is a reply.
    expect(isReplyBullet('⏺ I will call my_lookup_tool(q) next.')).toBe(true);
    expect(isReplyBullet('⏺ (An aside.) The reply.')).toBe(true);
  });

  it('a bold name running into `(` is a label, spaces in the name or not (issue #2340); bold words of a reply are not', () => {
    for (const [name, input] of [['Web Search', '("how deep is the sea")'], ['Bash', '(ls)'], ['A Tool Nobody Has Seen', '(x)']]) {
      expect(isReplyBullet(`⏺ ${name}${input}`, name)).toBe(false);
      expect(isLabel(`  ${name}${input}`, name)).toBe(true);
    }
    expect(isReplyBullet('⏺ Note (a short one): the sea is calm.', 'Note')).toBe(true);
    expect(isReplyBullet('⏺ Web search (the plain words) is slow.')).toBe(true);
  });

  it('a bold row standing alone is held back until more is drawn under it: a tool with no input shown, or a heading', () => {
    const bold = (names: Record<number, string>) => (line: number) => names[line] ?? '';
    expect(replyBullets(['⏺ Stop Task', '  ⎿  sh slow.sh'], 0, bold({ 0: 'Stop Task' }))).toEqual([]);
    expect(replyBullets(['⏺ Summary', '', '  The lamp is lit.'], 0, bold({ 0: 'Summary' }))).toEqual([0]);
    const rows = ['⏺ The first part.', '', '  Next'];
    expect(replyAt(rows, 0, bold({ 2: 'Next' })).rows).toEqual(['The first part.']);
    expect(replyAt([...rows, '  and its text.'], 0, bold({ 2: 'Next' })).rows).toEqual(['The first part.', '', 'Next', 'and its text.']);
  });

  it('the reply bullets of the turn\'s rows, from the mark down', () => {
    const rows = ['⏺ An earlier reply.', '❯ the prompt', '', ...REPLY, '', '⏺ Bash(ls)', '', '⏺ A later reply.'];
    expect(replyBullets(rows, 1)).toEqual([3, 10]);
    expect(replyBullets(rows, 0)).toEqual([0, 3, 10]);
  });
});

describe('the reply\'s rows', () => {
  it('the bullet and the indent are removed; trailing empty rows dropped', () => {
    expect(replyAt([...REPLY, '', ''], 0)).toEqual({
      bulletLine: 0,
      rows: ['The first row of the reply,', 'and its second row.', '', 'A second paragraph.'],
    });
  });

  it('control characters are removed', () => {
    expect(replyAt(['⏺ Bell\u0007 and escape\u001b here.'], 0).rows).toEqual(['Bell and escape here.']);
  });

  const enders: Array<[string, string]> = [
    ['the spinner line', '✻ Pondering… (3s · ↓ 120 tokens)'],
    ['the composer\'s rule', '─'.repeat(40)],
    ['the finished turn\'s line', '✻ Worked for 15s · done 12:00 AM'],
    ['a queued line', '❯ a line queued at the terminal'],
    ['a delivered message', '❯ [ARCHITECT INSTRUCTION → main | 2026-12-09T08:05:47.596Z]'],
    ['a dialog row', ' Do you want to proceed?'],
    ['a tool result', '  ⎿  (No output)'],
    ['a notice under the spinner', '  ⎿  Tip: Use /config to change your default permission mode'],
    ['a tool label', '⏺ Bash(echo hello)'],
    ['a tool label with its bullet off', '  Bash(echo hello)'],
    ['an own label with its bullet off', '  Read 1 file (ctrl+o to expand)'],
    ['a bullet alone', '⏺'],
    ['the mode line', '  ⏸ manual mode on · esc to interrupt'],
  ];
  for (const [kind, row] of enders) {
    it(`ends at ${kind}`, () => {
      const rows = [...REPLY, '', row, '  SHOULD NOT APPEAR'];
      expect(replyAt(rows, 0).rows).toEqual(['The first row of the reply,', 'and its second row.', '', 'A second paragraph.']);
    });
  }

  it('an indented row that only looks like a label goes on, when not after an empty row', () => {
    const rows = ['⏺ The call is', '  Bash(echo hello) in the shell.'];
    expect(replyAt(rows, 0).rows).toEqual(['The call is', 'Bash(echo hello) in the shell.']);
  });

  it('from the top of the turn\'s rows, for a reply whose bullet has left the mirror', () => {
    expect(replyFromTop(['  rows of a reply', '  that began above', '', '─'.repeat(20)], 0)).toEqual({
      bulletLine: null,
      rows: ['rows of a reply', 'that began above'],
    });
    expect(replyFromTop(['✻ Worked for 3s', '  rows'], 0).rows).toEqual([]);
  });
});

describe('the status line', () => {
  it('thinking, and the token count in each of its forms', () => {
    expect(readStatus(['✻ Bunning… (3s · ↓ 268 tokens · thinking)'])).toEqual({ thinking: true, tokens: 268 });
    expect(readStatus(['· Bunning… (3s · ↓ 1.9k tokens · thought for 2s)'])).toEqual({ thinking: false, tokens: 1900 });
    expect(readStatus(['✢ Leavening… (12s · ↓ 2,410 tokens)'])).toEqual({ thinking: false, tokens: 2410 });
    expect(readStatus(['✶ Bunning… (running UserPromptSubmit hook · 0s)'])).toEqual({ thinking: false });
    expect(readStatus(['✶ Bunning…'])).toEqual({ thinking: false });
  });

  it('the last spinner line counts; a reply row or a finished turn\'s line is not one', () => {
    expect(readStatus(['✻ Old… (1s · ↓ 5 tokens)', '  reply', '✻ New… (2s · ↓ 9 tokens)'])).toEqual({ thinking: false, tokens: 9 });
    expect(readStatus(['⏺ Wait…', '  more…', '✻ Worked for 15s · done 12:00 AM'])).toBeNull();
    expect(readStatus(['✻ Bunning… (3s · ↓ many tokens)'])).toEqual({ thinking: false });
  });

  it('a whole frame is one drawn with the cursor shown', () => {
    expect(isWholeFrame(false)).toBe(true);
    expect(isWholeFrame(true)).toBe(false);
    expect(isWholeFrame(undefined)).toBe(false);
  });
});

describe('normalising for the swap', () => {
  it('markdown markers, fences, tables and box drawing are compared away', () => {
    const recorded = '## Notes\n\nThe **sea** is `deep`:\n\n| Name | Depth |\n|---|---|\n| Pacific | 10 km |\n\n```ts\nconst x = 1;\n```';
    const drawn = 'Notes\n\nThe sea is deep:\n\n┌─────────┬───────┐\n│ Name    │ Depth │\n├─────────┼───────┤\n│ Pacific │ 10 km │\n└─────────┴───────┘\n\nconst x = 1;';
    expect(normalizeForSwap(recorded)).toBe(normalizeForSwap(drawn));
  });

  it('the key is the card\'s first 200 normalised characters; a recorded text matches when it starts with it', () => {
    const long = 'word '.repeat(100);
    expect([...swapKey(long)].length).toBe(200);
    expect(matchesCard(`${long} and more`, swapKey(long))).toBe(true);
    expect(matchesCard('another reply', swapKey(long))).toBe(false);
    expect(matchesCard('anything', '')).toBe(false);
  });
});
