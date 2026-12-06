/**
 * Issue #2060, Spec 2093 R2: the noun the Tower page shows for a workspace is one constant in the
 * Site view (`siteNoun.ts`) and its twin in the page (`SITE_NOUN` in tower.html, for the tab's
 * label, the Machine tab and the escape hatch). The owner's ruling (Spec 2093): it is "workspace",
 * never "team". This holds the two together, and fails if either says "team".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { capitalized, SITE_NOUN } from '../../src/site/siteNoun.js';

const TOWER_HTML = path.resolve(import.meta.dirname, '../../../../packages/codev/templates/tower.html');

function pageNoun(): { one: string; many: string } {
  const page = /const SITE_NOUN = \{ one: '([^']+)', many: '([^']+)' \};/.exec(readFileSync(TOWER_HTML, 'utf8'));
  expect(page, "tower.html's SITE_NOUN").not.toBeNull();
  return { one: page![1], many: page![2] };
}

describe('Spec 2093 R2: one noun for the Tower page, "workspace"', () => {
  it('is "workspace" in the view, and the page says the same', () => {
    expect(SITE_NOUN).toEqual({ one: 'workspace', many: 'workspaces' });
    expect(pageNoun()).toEqual(SITE_NOUN);
  });

  it('neither constant says "team"', () => {
    for (const noun of [SITE_NOUN, pageNoun()]) {
      expect(noun.one).not.toMatch(/team/i);
      expect(noun.many).not.toMatch(/team/i);
    }
  });

  it('capitalizes a label', () => {
    expect(capitalized(SITE_NOUN.many)).toBe('Workspaces');
    expect(capitalized('')).toBe('');
  });
});
