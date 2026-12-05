/**
 * Undo git's C-style quoting (`quote_c_style`), as `git worktree list --porcelain` applies it
 * to a lock reason (Spec 1448).
 *
 * Git quotes a value that holds a `"`, a `\`, a control character, DEL or (with the default
 * `core.quotePath`) any byte of 0x80 and above: it wraps the value in `"…"`, writes `\"`, `\\`,
 * `\a \b \t \n \v \f \r`, and every other such byte as a three-digit octal escape. The escapes
 * are bytes, so the result is decoded as UTF-8 once every byte is known. A value git did not
 * quote is returned as it is.
 *
 * Pure: no imports, so the audited-imports rule for `commands/check/` holds trivially.
 */

const SIMPLE_ESCAPES: Record<string, number> = {
  '"': 0x22,
  '\\': 0x5c,
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
};

/**
 * The value `text` stands for. Returns `text` unchanged when it is not wrapped in quotes, and
 * `null` when it is wrapped but is not a well-formed C-quoted string (an unknown escape, an
 * octal escape outside a byte, a bare quote inside, or a trailing backslash): the caller decides
 * what an unreadable value means.
 */
export function unquoteC(text: string): string | null {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const body = text.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '"') return null;
    if (ch !== '\\') {
      // A literal character (non-ASCII arrives literally under core.quotePath=false): its UTF-8 bytes.
      const codePoint = body.codePointAt(i)!;
      const literal = String.fromCodePoint(codePoint);
      bytes.push(...encoder.encode(literal));
      i += literal.length - 1;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) return null;
    if (next in SIMPLE_ESCAPES) {
      bytes.push(SIMPLE_ESCAPES[next]);
      i += 1;
      continue;
    }
    const octal = body.slice(i + 1, i + 4);
    if (!/^[0-7]{3}$/.test(octal)) return null;
    const value = parseInt(octal, 8);
    if (value > 0xff) return null;
    bytes.push(value);
    i += 3;
  }
  return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}
