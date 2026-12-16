import { createHash } from 'node:crypto';
import { normalizeWorkspacePath } from './workspace-path.js';

/**
 * Spec 2296: the code that names an Attention item, request or Stuck item in a message to the Machine
 * Manager and in `afx notify --item`: the first 8 hex digits of a SHA-256 over the workspace's canonical
 * path, a NUL, and the item's id. It is one plain word to any shell, whatever the id holds, and the same
 * after a restart and after the workspace is renamed. Two items can share one, which its reader must refuse.
 */
export function attentionItemCode(
  workspacePath: string,
  id: string,
  canonicalize: (workspacePath: string) => string = normalizeWorkspacePath,
): string {
  return createHash('sha256').update(`${canonicalize(workspacePath)}\0${id}`, 'utf8').digest('hex').slice(0, 8);
}
