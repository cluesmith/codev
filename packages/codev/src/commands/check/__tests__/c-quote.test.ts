/**
 * Spec 1448 — undoing git's C-style quoting, as `git worktree list --porcelain` applies it to a
 * lock reason. Every Codev hold is quoted (its JSON holds `"`), so this is on the hold's path.
 */

import { describe, expect, it } from 'vitest';
import { unquoteC } from '../c-quote.js';

describe('Spec 1448 — unquoteC', () => {
  it('passes an unquoted value through', () => {
    expect(unquoteC('kept for bisect')).toBe('kept for bisect');
    expect(unquoteC('')).toBe('');
    expect(unquoteC('"')).toBe('"');
    expect(unquoteC('say "hi"')).toBe('say "hi"');
  });

  it('undoes the named escapes', () => {
    expect(unquoteC('"a\\"b\\\\c"')).toBe('a"b\\c');
    expect(unquoteC('"\\a\\b\\t\\n\\v\\f\\r"')).toBe('\u0007\b\t\n\v\f\r');
  });

  it('reads octal escapes as bytes and decodes them as UTF-8', () => {
    expect(unquoteC('"caf\\303\\251"')).toBe('café');
    expect(unquoteC('"\\033[31m"')).toBe('\u001b[31m');
    expect(unquoteC('"\\177"')).toBe('\u007f');
  });

  it('keeps a literal non-ASCII character (core.quotePath=false)', () => {
    expect(unquoteC('"é \\"x\\""')).toBe('é "x"');
  });

  it('decodes a Codev hold record git quoted', () => {
    const record = '{"codevHold":1,"by":"architect:main","at":"2026-12-04T18:00:00Z","reason":"q\\"b $(x) `y` é"}';
    const quoted = `"${record.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace('é', '\\303\\251')}"`;
    expect(unquoteC(quoted)).toBe(record);
  });

  it('refuses a malformed quoted value with null', () => {
    expect(unquoteC('"a\\qb"')).toBeNull(); // unknown escape
    expect(unquoteC('"a"b"')).toBeNull(); // bare quote inside
    expect(unquoteC('"abc\\"')).toBeNull(); // the closing quote is escaped
    expect(unquoteC('"\\400"')).toBeNull(); // octal past a byte
    expect(unquoteC('"\\12"')).toBeNull(); // short octal
  });
});
