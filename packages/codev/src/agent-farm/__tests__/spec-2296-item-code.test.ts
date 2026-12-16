/**
 * Spec 2296: the code that names an Attention item in a message to the Machine Manager and in
 * `afx notify --item`: one plain word whatever the item's id holds, the same for one workspace however its
 * path is spelled. And the one-line form its title is told in.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { oneLine } from '../utils/one-line.js';
import { normalizeWorkspacePathWith } from '../utils/workspace-path.js';

describe('Spec 2296 — an Attention item\'s code', () => {
  const asWritten = (p: string) => p;

  it('is the first 8 hex digits of a SHA-256 over the canonical path, a NUL and the id', () => {
    const expected = createHash('sha256').update('/work/shop\0main-120').digest('hex').slice(0, 8);
    expect(attentionItemCode('/work/shop', 'main-120', asWritten)).toBe(expected);
  });

  it.each(['main:120', 'main 120', "it's", '"quoted"', '$(touch x)', '`x`', '--file', '', 'request.0a1b2c3d', 'prix-é-1'])(
    'is one plain word for the id %j',
    (id) => {
      expect(attentionItemCode('/work/shop', id, asWritten)).toMatch(/^[0-9a-f]{8}$/);
    },
  );

  it('differs by item and by workspace, and a path and an id never run together', () => {
    const codes = [['/w/a', 'b-1'], ['/w/a', 'b-2'], ['/w/b', 'b-1'], ['/w/ab', '-1'], ['/w/a', 'b-11']]
      .map(([workspace, id]) => attentionItemCode(workspace, id, asWritten));
    expect(new Set(codes).size).toBe(codes.length);
  });

  describe('one directory, spelled two ways', () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-code-')));
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it.skipIf(process.platform === 'win32')('a symlink to it gives the same code', () => {
      fs.mkdirSync(path.join(dir, 'shop'));
      fs.symlinkSync(path.join(dir, 'shop'), path.join(dir, 'link'));
      expect(attentionItemCode(path.join(dir, 'link'), 'main-1')).toBe(attentionItemCode(path.join(dir, 'shop'), 'main-1'));
    });

    it('on Windows, a drive letter in either case gives the same code', () => {
      forceHostPlatform('win32');
      const missing = (): string => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
      const canonicalize = (p: string) => normalizeWorkspacePathWith(p, { realpathNative: missing, realpath: missing });
      expect(attentionItemCode('c:\\work\\shop', 'main-1', canonicalize)).toBe(attentionItemCode('C:\\work\\shop', 'main-1', canonicalize));
    });
  });
});

describe('Spec 2296 — text on one line', () => {
  it('joins lines and runs of white space, and removes control and invisible characters', () => {
    expect(oneLine('  Which\r\ncover\t to \u2028print?\u0007\u001b[31m\u202e ', 120)).toBe('Which cover to print?[31m');
  });

  it('cuts past the limit, ending in an ellipsis, and never inside a character', () => {
    expect(oneLine('abcdef', 6)).toBe('abcdef');
    expect(oneLine('abcdefg', 6)).toBe('abcde…');
    const cut = oneLine('😀'.repeat(10), 4);
    expect(cut).toBe('😀😀😀…');
    expect(Buffer.from(cut, 'utf8').toString('utf8')).toBe(cut);
  });
});
