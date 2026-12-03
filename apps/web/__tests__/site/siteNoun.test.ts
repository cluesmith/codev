/**
 * Issue #2060: the noun the Tower page shows for a workspace ("team", the owner's ruling) is one
 * constant in the Site view (`siteNoun.ts`) and its twin in the page (`SITE_NOUN` in tower.html,
 * for the tab's label, the Machine tab and the escape hatch). This holds them together.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { capitalized, SITE_NOUN } from '../../src/site/siteNoun.js';

const TOWER_HTML = path.resolve(import.meta.dirname, '../../../../packages/codev/templates/tower.html');

describe('Issue #2060: one noun for the Tower page', () => {
  it('is "team" in the view, and the page says the same', () => {
    expect(SITE_NOUN).toEqual({ one: 'team', many: 'teams' });
    const page = /const SITE_NOUN = \{ one: '([^']+)', many: '([^']+)' \};/.exec(readFileSync(TOWER_HTML, 'utf8'));
    expect(page, "tower.html's SITE_NOUN").not.toBeNull();
    expect({ one: page![1], many: page![2] }).toEqual(SITE_NOUN);
  });

  it('capitalizes a label', () => {
    expect(capitalized(SITE_NOUN.many)).toBe('Teams');
    expect(capitalized('')).toBe('');
  });
});
