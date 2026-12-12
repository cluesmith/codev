/**
 * What the box never keeps on the device, as history or as draft (Spec 2136 R8.4): text that starts with
 * a space, and text shaped like a credential anywhere in it. Each shape is a named row, as the spec's
 * table has it. A guard against common shapes, not a guarantee (the view's menu says so).
 *
 * A shape's prefix counts only at the start of the text or after a character that is not a letter, a
 * digit, `_` or `-`: `task-…` is not an `sk-` key, and `db_password=…` is not an assigned password.
 */

/** Where a shape's prefix may start: the text's start, or after anything but `[A-Za-z0-9_-]`. */
const AT_START = '(?:^|[^A-Za-z0-9_-])';

export interface NeverKeptShape {
  name: string;
  pattern: RegExp;
}

function shape(name: string, body: string, flags = ''): NeverKeptShape {
  return { name, pattern: new RegExp(`${AT_START}${body}`, `u${flags}`) };
}

/** R8.4's table, row by row. */
export const NEVER_KEPT_SHAPES: readonly NeverKeptShape[] = [
  shape('OpenAI / Anthropic-style key', 'sk-[A-Za-z0-9_-]{20,}'),
  shape('GitHub token', '(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})'),
  shape('GitLab token', 'glpat-[A-Za-z0-9_-]{20,}'),
  shape('AWS access key id', '(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])'),
  shape('Google API key', 'AIza[A-Za-z0-9_-]{35}'),
  shape('Slack token', 'xox[abprs]-[A-Za-z0-9-]{10,}'),
  shape('Private key', '-----BEGIN [^\\n]*PRIVATE KEY-----'),
  shape('JSON Web Token', 'eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.'),
  shape('Bearer header', 'bearer [A-Za-z0-9._~+/=-]{20,}', 'i'),
  shape('Assigned secret', '(?:password|passwd|pwd|token|secret|api_key|api-key|apikey) *[=:] *(?=\\S*\\d)\\S{8,}', 'i'),
];

/** Why this text is never kept: `leading space` or the shape it has; null when it may be kept. */
export function neverKept(text: string): string | null {
  if (text.startsWith(' ')) return 'leading space';
  return NEVER_KEPT_SHAPES.find(({ pattern }) => pattern.test(text))?.name ?? null;
}
