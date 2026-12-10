/**
 * Spec 1229: the forge settings a concept command porch PRINTS for a person to paste may carry
 * (the merge task's `pr-merge` line, `porch repair`'s `pr-create` line).
 *
 * When porch runs a concept itself, every non-concept key of the forge configuration becomes a
 * CODEV_* variable (`buildForgeEnv`). A printed line reaches the terminal, Tower's state and logs,
 * and an adopter's key may hold a secret, so the line carries a configured variable only when the
 * command NAMES it: the rule is by name, not by what the shell would expand (the architect's
 * ruling on PR #2190, after four review rounds spent on shell cases).
 *
 * - A key's variable is printed if and only if its name occurs as a whole word in the command's
 *   text, whatever the quoting or escaping around it. A name inside single quotes is printed: the
 *   command's author named it, which is harmless. No spelling that names the variable is missed.
 * - The command's text is read one level deep: the command line, each script a word of it names,
 *   and each `*.sh` helper those scripts name outside a comment line, beside them or in the
 *   checkout (how a preset reaches its sourced `_lib.sh`). A helper's own helpers are not read.
 *   At most 16 files of 1 MiB; a binary or a device is never read.
 * - A command that builds a name indirectly (`eval`, `${!x}`), or has a `.`/`source` line naming
 *   no file porch read (a helper's helper among them), gets no value for it; the task says so in
 *   one line.
 */

import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildForgeEnv, type ForgeConfig } from './forge.js';

/** A file is read for the names it holds only up to this size. */
const SCAN_MAX_BYTES = 1024 * 1024;
/** At most this many files are read for one command. */
const SCAN_MAX_FILES = 16;

/**
 * The text of `file` when it is a regular text file within the cap, or null. A stat comes first,
 * so no device is opened; the file is then opened once (`O_NONBLOCK`: a FIFO swapped in meanwhile
 * cannot block the open), checked on that descriptor, and read only to the size checked.
 */
function readText(file: string): string | null {
  try {
    const before = statSync(file);
    if (!before.isFile() || before.size > SCAN_MAX_BYTES) return null;
  } catch {
    return null; // not a file: a program on PATH, a flag
  }
  let fd: number;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > SCAN_MAX_BYTES) return null;
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length !== stat.size) return null; // changed while read
    const content = bytes.subarray(0, length);
    return content.includes(0) ? null : content.toString('utf-8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * The command's text (the module comment says what it holds); its code, the same without comment
 * lines; and whether it hides names from porch.
 */
export interface CommandText {
  text: string;
  code: string;
  hidden: boolean;
}

/** A script's lines outside comment lines. */
function codeLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => !/^\s*#/.test(line));
}

/** The files a code line of `script` may name as `*.sh` helpers: beside the script, or in the checkout. */
function helperCandidates(line: string, script: string, cwd: string): string[] {
  return (line.match(/[A-Za-z0-9_.+-]+\.sh\b/g) ?? []).flatMap((name) => [join(dirname(script), name), resolve(cwd, name)]);
}

/** The text a command names its variables in, one level deep: see the module comment. */
export function commandText(command: string, cwd: string): CommandText {
  const files: Array<{ file: string; text: string }> = [];
  const read = new Set<string>();
  const take = (file: string): boolean => {
    if (read.has(file) || read.size >= SCAN_MAX_FILES) return false;
    const text = readText(file);
    if (text === null) return false;
    read.add(file);
    files.push({ file, text });
    return true;
  };
  // The scripts the line names.
  for (const word of command.match(/'[^']*'|"[^"]*"|\S+/g) ?? []) take(resolve(cwd, word.replace(/^(['"])(.*)\1$/s, '$2')));
  // The helpers those scripts name; a helper's own helpers are not read.
  for (const { file, text } of [...files]) {
    for (const line of codeLines(text)) for (const candidate of helperCandidates(line, file, cwd)) take(candidate);
  }
  // A `.`/`source` line naming no file porch read: what it reads is out of sight.
  const unseenSource = files.some(({ file, text }) => codeLines(text).some((line) =>
    /^\s*(?:\.|source)\s/.test(line) && !helperCandidates(line, file, cwd).some((candidate) => read.has(candidate))));
  const code = [command, ...files.flatMap(({ text }) => codeLines(text))].join('\n');
  return {
    text: [command, ...files.map(({ text }) => text)].join('\n'),
    code,
    hidden: unseenSource || /\beval\b|\$\{!/.test(code),
  };
}

/** Whether `text` holds `name` as a whole word. */
function namesVariable(text: string, name: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text);
}

/** The settings to print beside a command, the names it uses that nothing sets, and whether it hides some. */
export interface PrintedForgeEnv {
  env: Record<string, string>;
  unset: string[];
  hidden: boolean;
}

/**
 * The forge settings to print beside `command`: each configured variable its text names, and no
 * other. `given` are the inputs the caller sets itself, left to it. A CODEV_* name its code (the
 * text outside comment lines) holds that neither the configuration nor the caller sets is returned
 * in `unset`, for the caller to say so rather than print an empty value.
 */
export function forgeEnvForPrintedCommand(
  command: string,
  forgeConfig: ForgeConfig | null,
  cwd: string,
  given: Iterable<string>,
): PrintedForgeEnv {
  const { text, code, hidden } = commandText(command, cwd);
  const supplied = new Set(given);
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(buildForgeEnv(forgeConfig)).sort(([a], [b]) => a.localeCompare(b))) {
    if (!supplied.has(name) && namesVariable(text, name)) env[name] = value;
  }
  // Unset names are counted outside comment lines: a comment documenting a variable is no use of it.
  const named = new Set(code.match(/(?<![A-Za-z0-9_])CODEV_[A-Z0-9_]+(?![A-Za-z0-9_])/g) ?? []);
  const unset = [...named].filter((name) => !supplied.has(name) && !Object.hasOwn(env, name)).sort();
  return { env, unset, hidden };
}

/** The sentences a printed command's reader needs about what the line leaves out. */
export function printedForgeEnvNotes(printed: Pick<PrintedForgeEnv, 'unset' | 'hidden'>, concept: string): string[] {
  const notes: string[] = [];
  if (printed.unset.length > 0) {
    notes.push(
      `The command names ${printed.unset.join(', ')}, which this workspace's forge configuration does not set: ` +
        `the line above leaves ${printed.unset.length === 1 ? 'it' : 'them'} unset.`,
    );
  }
  if (printed.hidden) {
    notes.push(`This ${concept} command reads forge settings the task cannot see: export them yourself.`);
  }
  return notes;
}
