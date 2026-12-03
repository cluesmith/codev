/**
 * Issue #2060: the noun the Site view shows for a workspace, in one place, so a rename is one line
 * here. The owner's ruling: on the Tower page a workspace's architects and builders are a team; the
 * thing itself, its routes, types and error text keep "workspace". Its twin is `SITE_NOUN` in
 * `packages/codev/templates/tower.html` (the tab's label, the Machine tab and the escape hatch's
 * list, which the page draws without this bundle); `siteNoun.test.ts` fails when the two disagree.
 */
export const SITE_NOUN = { one: 'team', many: 'teams' } as const;

/** `word` with its first letter in capitals: a heading or a label. */
export function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
