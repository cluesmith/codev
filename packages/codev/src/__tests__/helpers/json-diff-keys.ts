/**
 * The property names whose values differ between two JSON values, at any depth (Issue #2036):
 * used to assert that two overview responses differ only in the known volatile fields.
 */
export function differingKeys(a: unknown, b: unknown, key = '', out = new Set<string>()): Set<string> {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { out.add(key || '(root)'); return out; }
    a.forEach((item, i) => differingKeys(item, b[i], key, out));
    return out;
  }
  if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    for (const k of keys) {
      differingKeys((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], k, out);
    }
    return out;
  }
  if (a !== b) { out.add(key || '(root)'); }
  return out;
}
