/**
 * Spec 2303: what the Attention log keeps of a decisions file, as a function of the file's text.
 */

import { describe, it, expect } from 'vitest';
import { loggedList, NO_FILE_LIST } from '../servers/decisions/logged-list.js';

function file(open: string, ruled = ''): string {
  return `# Decisions\n\n_Zone: UTC_\n\n## Open\n\n${open}\n\n## Ruled\n\n${ruled}`;
}

const only = (text: string) => {
  const { items } = loggedList(text);
  expect(items).toHaveLength(1);
  return items[0];
};

describe('Spec 2303 — an item as the log keeps it', () => {
  it('is the file\'s own characters from the heading to the end of the word line', () => {
    const item = [
      '### web-2 · 2026-12-14 14:02 UTC · Keep the page when a session expires?',
      '',
      '- **Impact:** the owner signs in again   ',
      '',
      '  > a quoted line, « ünïcode », 🧭, عربي',
      '',
      '**Your word:** `retry` = keep it / `fix`',
    ].join('\n');
    expect(only(file(`${item}\n\n\n`))).toEqual({
      id: 'web-2',
      kind: 'decision',
      title: 'Keep the page when a session expires?',
      text: item,
      ruling: '',
      word: null,
    });
  });

  it('keeps Windows line endings inside the text and drops the last one', () => {
    const item = '### web-2 · Keep it?\r\n\r\nBody.\r\n\r\n**Your word:** `yes` / `no`';
    const { text, ruling, word } = only(`# D\r\n\r\n## Open\r\n\r\n${item}\r\nyes\r\n\r\nand a comment\r\n`);
    expect(text).toBe(item);
    expect(ruling).toBe('yes\n\nand a comment');
    expect(word).toBe('yes');
  });

  it.each([
    ['task', 'task'],
    ['Information', 'information'],
    ['operational', 'operational'],
    ['puzzle', 'unknown'],
  ])('reads the kind %s as %s, and keeps its line in the text', (written, kind) => {
    const item = only(file(`### ops-1 · Look\n\n**Kind:** ${written}\n\nBody.\n\n**Your word:** \`done\``));
    expect(item.kind).toBe(kind);
    expect(item.text).toContain(`**Kind:** ${written}`);
  });

  it('takes the whole item, up to its last line with words, when it has no word line', () => {
    const item = only(file('### web-3 · No word line\n\nBody.\n\nLast line.\n\n\n'));
    expect(item).toMatchObject({ text: '### web-3 · No word line\n\nBody.\n\nLast line.', ruling: '', word: null });
  });

  it('takes the whole item, and no ruling, when it has two word lines', () => {
    const text = '### web-4 · Two\n\n**Your word:** `a`\na\n\n**Your word:** `b`';
    expect(only(file(text))).toMatchObject({ text, ruling: '', word: null });
  });

  it('does not end an item at a heading inside a fence', () => {
    const text = '### web-5 · Fence\n\n```\n### not a heading\n**Your word:** `x`\n```\n\n**Your word:** `yes`';
    expect(only(file(text)).text).toBe(text);
  });

  it('keeps a heading that is the id alone, with no title', () => {
    expect(only(file('### web-6\n\n**Your word:** `yes`'))).toMatchObject({ id: 'web-6', title: '' });
  });

  it('leaves out an item with no id, and keeps both items of one id', () => {
    const items = loggedList(file('###\n\nNobody.\n\n### web-7 · One\n\n**Your word:** `a`\n\n### web-7 · Two\n\n**Your word:** `a`')).items;
    expect(items.map((i) => [i.id, i.title])).toEqual([['web-7', 'One'], ['web-7', 'Two']]);
  });

  it('a file with no ## Open lists nothing, as one that is not there does', () => {
    expect(loggedList('# Decisions\n\n### web-1 · Under nothing\n\n**Your word:** `a`\n').items).toEqual([]);
    expect(NO_FILE_LIST.items).toEqual([]);
  });
});

describe('Spec 2303 — the word of a ruling', () => {
  const ruled = (under: string) => only(file(`### web-2 · Keep it?\n\n**Your word:** \`retry\` = again / \`fix it\`\n${under}`));

  it.each([
    ['the word alone', 'retry', 'retry'],
    ['the word, then a comment', 'retry\n\nbut not on Fridays', 'retry'],
    ['an option of two words', 'fix it', 'fix it'],
    ['the word typed in backticks', '`retry`', 'retry'],
  ])('%s', (_name, under, word) => {
    expect(ruled(under)).toMatchObject({ ruling: under, word });
  });

  it.each([
    ['a comment with no word', 'What does it cost?'],
    ['a word that is no option', 'later'],
    ['the word inside a sentence', 'retry, I think'],
    ['the word on the second line', 'Hm.\nretry'],
  ])('%s names none', (_name, under) => {
    expect(ruled(under)).toMatchObject({ ruling: under, word: null });
  });
});

describe('Spec 2303 — the closing lines', () => {
  it('gives each id its lines in the file\'s order, with their continuations', () => {
    const lines = loggedList(file('', [
      '- **web-2** · 14:10 UTC · Keep it? → `retry` — "but not on Fridays"',
      '  and a second line',
      '- **ops-7** · The backup failed → CLEARED 02:14 UTC: it ran',
      '',
      'A sentence that is no entry.',
      '- an entry with no id',
      '- **web-2** · 09:00 UTC · An older one → `fix`',
    ].join('\n'))).closingLines;
    expect([...lines]).toEqual([
      ['web-2', [
        '- **web-2** · 14:10 UTC · Keep it? → `retry` — "but not on Fridays"\n  and a second line',
        '- **web-2** · 09:00 UTC · An older one → `fix`',
      ]],
      ['ops-7', ['- **ops-7** · The backup failed → CLEARED 02:14 UTC: it ran']],
    ]);
  });

  it('gives none for a file with no ## Ruled, or an empty one', () => {
    expect(loggedList('## Open\n').closingLines.size).toBe(0);
    expect(loggedList(file('')).closingLines.size).toBe(0);
  });
});
