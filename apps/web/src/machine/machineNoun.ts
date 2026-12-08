/**
 * Issue #2060, Spec 2093 R2: the noun the Machine view shows for a workspace, in one place. The
 * owner's ruling (Spec 2093): the Tower page says "workspace", as its routes, types and error text
 * do. Its twin is `MACHINE_NOUN` in `packages/codev/templates/tower.html` (the tab's label, the Machine
 * tab and the escape hatch's list, which the page draws without this bundle);
 * `spec-2045-tower-page.test.ts` fails when the two disagree, and `machineNoun.test.ts` when either
 * says "team".
 */
export const MACHINE_NOUN = { one: 'workspace', many: 'workspaces' } as const;

/** `word` with its first letter in capitals: a heading or a label. */
export function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
