/**
 * Issue #2290: when the contract check may send a panel a second Esc. The two screens are the release
 * check's own run on Claude Code 2.1.346 (2026-12-14), replayed from its terminal log: `/config` as it
 * opened, and as it stood after one Esc, where the check had stopped.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MENU_FOOTER, secondEscCloses } from '../panel-close.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const screen = (name: string) => readFileSync(join(FIXTURES, name), 'utf8').split('\n');

const OPENED = screen('claude-2.1.346-config-open.txt');
const AFTER_ONE_ESC = screen('claude-2.1.346-config-after-one-esc.txt');

describe('a second Esc into a panel', () => {
  it('/config opens in its search field, where Esc goes back; after one Esc its footer says the next closes it', () => {
    expect(OPENED.some(row => MENU_FOOTER.test(row))).toBe(true);
    expect(secondEscCloses(OPENED, AFTER_ONE_ESC)).toBe(true);
  });

  it('is refused when the first Esc changed nothing, even under an "esc to close"', () => {
    expect(secondEscCloses(OPENED, OPENED)).toBe(false);
    expect(secondEscCloses(AFTER_ONE_ESC, AFTER_ONE_ESC)).toBe(false);
  });

  it('is refused when the footer offers anything but closing, or there is none', () => {
    const footer = AFTER_ONE_ESC.findLastIndex(row => MENU_FOOTER.test(row));
    const reading = (words: string) => AFTER_ONE_ESC.map((row, i) => (i === footer ? words : row));
    expect(secondEscCloses(OPENED, reading('  enter to confirm · esc to exit'))).toBe(false);
    expect(secondEscCloses(OPENED, reading('  ↑/↓ to navigate · enter to select · esc to cancel'))).toBe(false);
    expect(secondEscCloses(OPENED, reading(''))).toBe(false);
  });
});
