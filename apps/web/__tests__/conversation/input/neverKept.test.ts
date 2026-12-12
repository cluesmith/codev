/**
 * Spec 2141 plan phase 8: what the box never keeps (Spec 2136 R8.4), each shape with a match and a near
 * miss. The shapes' prefixes are joined at run time, so no line of this file looks like a credential to
 * a secret scanner.
 */

import { describe, expect, it } from 'vitest';
import { NEVER_KEPT_SHAPES, neverKept } from '../../../src/conversation/input/neverKept.js';

/** `n` characters of `[A-Za-z0-9]`, varied. */
function run(n: number, alphabet = 'aB3dE5gH7jK9mN1pQ2'): string {
  let out = '';
  for (let index = 0; index < n; index += 1) out += alphabet[index % alphabet.length];
  return out;
}

const join = (...parts: string[]) => parts.join('');

interface Row {
  shape: string;
  match: string;
  nearMiss: string;
}

const ROWS: Row[] = [
  { shape: 'OpenAI / Anthropic-style key', match: `use ${join('s', 'k-', run(20))} here`, nearMiss: `use ${join('s', 'k-', run(19))} here` },
  { shape: 'OpenAI / Anthropic-style key', match: join('s', 'k-ant-api03-', run(24)), nearMiss: join('ta', 'sk-', run(24)) },
  { shape: 'GitHub token', match: join('gh', 'p_', run(30)), nearMiss: join('gh', 'p_', run(29)) },
  { shape: 'GitHub token', match: join('gh', 's_', run(36)), nearMiss: join('gh', 'x_', run(36)) },
  { shape: 'GitHub token', match: join('github', '_pat_', run(22)), nearMiss: join('github', '_pat_', run(21)) },
  { shape: 'GitLab token', match: join('gl', 'pat-', run(20)), nearMiss: join('gl', 'pat-', run(19)) },
  { shape: 'AWS access key id', match: `key ${join('AK', 'IA', 'ABCDEFGH23456789')}.`, nearMiss: join('AK', 'IA', 'ABCDEFGH234567890') },
  { shape: 'AWS access key id', match: join('AS', 'IA', 'ABCDEFGH23456789'), nearMiss: join('AS', 'IA', 'ABCDEFGH2345678') },
  { shape: 'Google API key', match: join('AI', 'za', run(35)), nearMiss: join('AI', 'za', run(34)) },
  { shape: 'Slack token', match: join('xo', 'xb-', '1234-abcdef'), nearMiss: join('xo', 'xb-', '1234-abcd') },
  { shape: 'Slack token', match: join('xo', 'xp-', run(10)), nearMiss: join('xo', 'xz-', run(10)) },
  {
    shape: 'Private key',
    match: join('-----BEGIN ', 'RSA PRIVATE', ' KEY-----\nMIIE…'),
    nearMiss: join('-----BEGIN ', 'RSA PRIVATE\n', ' KEY-----'),
  },
  { shape: 'Private key', match: join('-----BEGIN ', 'PRIVATE KEY-----'), nearMiss: join('-----BEGIN ', 'PUBLIC KEY-----') },
  { shape: 'JSON Web Token', match: join('ey', 'J', run(10), '.', run(10), '.sig'), nearMiss: join('ey', 'J', run(10), '.', run(9), '.sig') },
  { shape: 'Bearer header', match: `Authorization: Bearer ${run(20)}`, nearMiss: `Authorization: Bearer ${run(19)}` },
  { shape: 'Bearer header', match: `BEARER ${run(16)}+/=-._~`, nearMiss: `bearer: ${run(30)}` },
  { shape: 'Assigned secret', match: 'password=hunter22', nearMiss: 'password=hunterxx' },
  { shape: 'Assigned secret', match: 'my Token :  abcdefg1', nearMiss: 'my token: abcdef1' },
  { shape: 'Assigned secret', match: 'API_KEY: 12345678', nearMiss: 'api_keys: 12345678' },
  { shape: 'Assigned secret', match: 'pwd=a1b2c3d4', nearMiss: 'db_password=hunter22' },
  { shape: 'Assigned secret', match: 'secret:x9x9x9x9', nearMiss: 'secret: 12 345678' },
];

describe('neverKept (R8.4)', () => {
  it('has every shape of the spec\'s table, each a named row', () => {
    expect(NEVER_KEPT_SHAPES.map(shape => shape.name)).toEqual([
      'OpenAI / Anthropic-style key',
      'GitHub token',
      'GitLab token',
      'AWS access key id',
      'Google API key',
      'Slack token',
      'Private key',
      'JSON Web Token',
      'Bearer header',
      'Assigned secret',
    ]);
  });

  for (const row of ROWS) {
    it(`${row.shape}: a match is never kept, its near miss is`, () => {
      expect(neverKept(row.match)).toBe(row.shape);
      expect(neverKept(row.nearMiss)).toBeNull();
    });
  }

  it('every shape in the table has a row here', () => {
    const tested = new Set(ROWS.map(row => row.shape));
    expect(NEVER_KEPT_SHAPES.every(shape => tested.has(shape.name))).toBe(true);
  });

  it('matches anywhere in the text, after anything but a letter, a digit, _ or -', () => {
    const key = join('s', 'k-', run(24));
    expect(neverKept(`first line\nthen ${key}`)).toBe('OpenAI / Anthropic-style key');
    expect(neverKept(`(${key})`)).toBe('OpenAI / Anthropic-style key');
    expect(neverKept(`x${key}`)).toBeNull();
    expect(neverKept(`9${key}`)).toBeNull();
    expect(neverKept(`_${key}`)).toBeNull();
    expect(neverKept(`-${key}`)).toBeNull();
  });

  it('text that starts with a space is never kept; a space later, or a leading newline, is not the rule', () => {
    expect(neverKept(' look at this')).toBe('leading space');
    expect(neverKept('look at this ')).toBeNull();
    expect(neverKept('\nlook at this')).toBeNull();
  });

  it('ordinary prompts are kept', () => {
    for (const text of ['Look at the failing test', '/model haiku', 'fix the token refresh in auth.ts', 'set max_tokens=8192 in the config']) {
      expect(neverKept(text)).toBeNull();
    }
  });
});
