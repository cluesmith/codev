/**
 * The architect an Attention item's id names: `<architect>-<n>` (`web-4` is web's), null for an id
 * that does not follow it. The rule Tower uses to choose who a question goes to (Spec 2209); one copy
 * for the card and the Tower page's list.
 */
export function architectOfItemId(id: string): string | null {
  const match = /^(.+)-\d+$/.exec(id);
  return match ? match[1] : null;
}
