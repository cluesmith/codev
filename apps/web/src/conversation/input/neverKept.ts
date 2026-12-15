/**
 * What the box never keeps on the device, as history or as draft (Spec 2136 R8.4): text that starts with
 * a space, and text shaped like a credential anywhere in it. The shapes are the table the page shares
 * with Tower (codev-types' `credential-shapes.ts`). A guard against common shapes, not a guarantee (the
 * view's menu says so).
 */

import { CREDENTIAL_SHAPES, credentialShapeIn, type CredentialShape } from '@cluesmith/codev-types';

/** R8.4's table, row by row. */
export const NEVER_KEPT_SHAPES: readonly CredentialShape[] = CREDENTIAL_SHAPES;

/** Why this text is never kept: `leading space` or the shape it has; null when it may be kept. */
export function neverKept(text: string): string | null {
  if (text.startsWith(' ')) return 'leading space';
  return credentialShapeIn(text);
}
