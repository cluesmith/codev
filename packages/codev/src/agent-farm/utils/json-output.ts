/**
 * How a command prints under `--json` (Issue #2263): exactly one JSON object on stdout, on one line,
 * and nothing else there. Words for a person go to stderr.
 *
 * The exit is set on `process.exitCode`, never by `process.exit()`: on macOS a pipe is written
 * asynchronously, and exiting at once can lose the object a caller is waiting to parse.
 */

/** Print the command's one object. */
export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** A command that cannot answer: its words on stderr, `{ "error": …, ...more }` on stdout, and exit 1. */
export function printJsonError(message: string, more: Record<string, unknown> = {}): void {
  process.stderr.write(`${message}\n`);
  printJson({ error: message, ...more });
  process.exitCode = 1;
}
