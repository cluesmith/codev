/**
 * Spec 2296: the Tower page's address for an item, `./?workspace=<encoded path>&item=<id>`, the path encoded as
 * workspace links encode it. Pure.
 */

import { decodeWorkspacePath, encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import type { ItemAddress } from '../../machine/openItem.js';

function decoded(encoded: string): string | null {
  try {
    const path = decodeWorkspacePath(encoded);
    // The decoder lets through what no encoder writes.
    return path !== '' && encodeWorkspacePath(path) === encoded ? path : null;
  } catch {
    return null;
  }
}

/**
 * The item `href` names, and `href` without it; null when it names none. One that is malformed is taken out
 * all the same, with no item.
 */
export function readItemAddress(href: string): { href: string; item: ItemAddress | null } | null {
  const url = new URL(href);
  const workspaces = url.searchParams.getAll('workspace');
  const items = url.searchParams.getAll('item');
  if (workspaces.length === 0 && items.length === 0) return null;
  url.searchParams.delete('workspace');
  url.searchParams.delete('item');
  const workspace = workspaces.length === 1 ? decoded(workspaces[0]) : null;
  const item = items.length === 1 && items[0] !== '' ? items[0] : null;
  return { href: url.href, item: workspace === null || item === null ? null : { workspace, item } };
}
