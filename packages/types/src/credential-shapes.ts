/**
 * Text shaped like a credential (Spec 2136 R8.4's table), shared by the conversation view's box, which
 * never keeps such text on the device, and Tower, which never sends a command holding one to be
 * explained (Spec 2289 R5.2). Each shape is a named row, as the spec's table has it. A guard against
 * common shapes, not a guarantee.
 *
 * A shape's prefix counts only at the start of the text or after a character that is not a letter, a
 * digit, `_` or `-`: `task-…` is not an `sk-` key, and `db_password=…` is not an assigned password.
 */

/** Where a shape's prefix may start: the text's start, or after anything but `[A-Za-z0-9_-]`. */
const AT_START = '(?:^|[^A-Za-z0-9_-])';

export interface CredentialShape {
  /** The shape's name, safe to show or log: it says nothing of the text that had it. */
  name: string;
  pattern: RegExp;
}

function shape(name: string, body: string, flags = ''): CredentialShape {
  return { name, pattern: new RegExp(`${AT_START}${body}`, `u${flags}`) };
}

/** R8.4's table, row by row. */
export const CREDENTIAL_SHAPES: readonly CredentialShape[] = [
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

/** The name of the first shape this text has, anywhere in it; null when it has none. */
export function credentialShapeIn(text: string): string | null {
  return CREDENTIAL_SHAPES.find(({ pattern }) => pattern.test(text))?.name ?? null;
}
