/**
 * Whether a command looks like it holds a credential (Spec 2289, R5.2). Such a command is never sent.
 *
 * The table the conversation view's box also uses (`CREDENTIAL_SHAPES`), and three shapes for commands:
 * the table misses the commonest form in a shell, `OPENAI_API_KEY=…`, because its names may not be part
 * of a longer one. A guard against common shapes, not a guarantee.
 *
 * These run on Tower's one thread over up to 16 KB of text that may be made to be slow. So no shape has
 * an unbounded run before a secret name, a value is looked at only near its start, and an option's name
 * is read backwards from the secret name that ends it.
 */

import { CREDENTIAL_SHAPES, type CredentialShape } from '@cluesmith/codev-types';

/** The end of a secret name: whatever stands before it is part of the name (`OPENAI_API_KEY`, `PGPASSWORD`). */
const SECRET_NAME = '(?:password|passwd|pwd|passphrase|secret|token|(?:api|access|private)[_-]?key)';

/** What starts a reference (`$VAR`, a backtick), a path or a placeholder (`<key>`), not a literal value. */
const NOT_LITERAL = '$`/~.<';

/**
 * A quoted literal value: 8 characters or more up to its own closing quote. One that starts with the
 * other quote is a string closed around a reference, as in `'{"token":"'$TOKEN'"}'`.
 */
const QUOTED = `(?:"[^"'${NOT_LITERAL}][^"]{7}|'[^"'${NOT_LITERAL}][^']{7})`;

/** A literal value, quoted or up to the next white space. */
const LITERAL = `(?:${QUOTED}|[^\\s"'${NOT_LITERAL}]\\S{7})`;

/**
 * After a colon, as in a header (`X-Api-Key: …`): a literal value with a digit near its start. Prose has
 * the colon too (`git commit -m "auth token: rotation"`), and seldom the digit.
 */
const AFTER_COLON = `["']?(?=[^\\s"']{0,63}\\d)[^\\s"'${NOT_LITERAL}][^\\s"']{7}`;

/** Between an option and its value: white space on the line, or the line continued with a backslash. */
const OPTION_GAP = '(?:[ \\t]|\\\\\\r?\\n)+';

/** Tower's own three, for commands only. */
const COMMAND_SHAPES: readonly CredentialShape[] = [
  {
    name: 'Assigned credential',
    pattern: new RegExp(`${SECRET_NAME}(?: *= *${LITERAL}|\\\\?["']\\s*:\\s*\\\\?${QUOTED}| *: *${AFTER_COLON})`, 'iu'),
  },
  {
    name: 'Credential option',
    pattern: new RegExp(`${SECRET_NAME}(?=[\\s\\\\])(?<=(?:^|\\s)--?[A-Za-z0-9_-]*)${OPTION_GAP}(?!-)${LITERAL}`, 'iu'),
  },
  { name: 'Credential in a URL', pattern: /:\/\/[^\s/:@]*:(?!\$)[^\s/@]+@/u },
];

/** Every shape a command is checked for, in order. */
export const EXPLAIN_SECRET_SHAPES: readonly CredentialShape[] = [...CREDENTIAL_SHAPES, ...COMMAND_SHAPES];

/** The name of the first shape `command` has, safe to log; null when it has none. */
export function looksSecret(command: string): string | null {
  return EXPLAIN_SECRET_SHAPES.find(({ pattern }) => pattern.test(command))?.name ?? null;
}
