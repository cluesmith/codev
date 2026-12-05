/**
 * Characters that are never printed raw (Spec 1448, from #1893): C0/C1 control characters (ESC
 * among them) and bidi overrides. Transcript, argv and lock-reason text can carry untrusted
 * content, and printed raw an ANSI/OSC sequence could rewrite the terminal or its clipboard.
 *
 * Non-global, so `.test()` is safe to call repeatedly; a global regex carries `lastIndex` from
 * one call to the next. Build a global copy from `.source` for `replace`.
 *
 * A leaf module (no imports), so anything may share it without a dependency cycle.
 */
// eslint-disable-next-line no-control-regex
export const UNPRINTABLE_CHAR = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
