/**
 * Spec 1229: the forge settings a concept command porch PRINTS for a person to paste may carry
 * (the merge task's `pr-merge` line, `porch repair`'s `pr-create` line).
 *
 * When porch runs a concept itself, every non-concept key of the forge configuration becomes a
 * CODEV_* variable (`buildForgeEnv`). A printed line is different: it reaches the terminal,
 * Tower's state and logs, and an adopter's key may hold a secret. So a printed line carries only
 * the configured variables the command reads, found by a static scan, conservative by design:
 *
 * - A read is a shell expansion, `$CODEV_X`, `${CODEV_X…}` or `${#CODEV_X}`, outside single
 *   quotes, backslash escapes and comments (`shellReads`). A bare name is not a read.
 * - The text scanned is the command line, the script it runs (a program word that is a path, the
 *   script a shell such as `sh` is handed, or a shell's `-c` string), and the files that script
 *   sources or runs, transitively. An argument that is a data file is never read.
 * - A variable read any other way (a node or python script's own environment API) is not found,
 *   so its value is not printed.
 * - A source line naming a file porch cannot find is reported, never passed over in silence.
 */

import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { buildForgeEnv, type ForgeConfig } from './forge.js';

/** A file is read for its references only up to this size. */
const SCAN_MAX_BYTES = 1024 * 1024;
/** At most this many files are scanned for one command. */
const SCAN_MAX_FILES = 16;
/** At most this many paths are looked at for one command (a stat each). */
const SCAN_MAX_PROBES = 256;
/** Program names that run their first non-option argument as a script. */
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash']);

/**
 * The CODEV_* variables shell text reads: `$NAME`, `${NAME…}`, `${#NAME}`, with NAME the whole
 * identifier, outside single quotes, backslash escapes and comments (a `#` that starts a word).
 * A small lexer, not a shell: a single-quoted string inside `$(…)` within double quotes, or a
 * quoted heredoc's body, is read as if expanded, which can only add a name, never hide one.
 */
export function shellReads(text: string): Set<string> {
  const names = new Set<string>();
  let quote: '' | "'" | '"' = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = '';
      continue;
    }
    if (c === '\\') {
      i++; // the escaped character is literal: `\$CODEV_X` is no read
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = '';
    } else if (c === "'" || c === '"') {
      quote = c;
      continue;
    } else if (c === '#' && (i === 0 || /[\s;&|()]/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      if (end === -1) break;
      i = end;
      continue;
    }
    if (c === '$') {
      const read = /^(?:\{#?)?([A-Za-z_][A-Za-z0-9_]*)/.exec(text.slice(i + 1, i + 257));
      if (read && read[1].startsWith('CODEV_')) names.add(read[1]);
    }
  }
  return names;
}

/**
 * Shell words, quoting kept (`2>&1` is one word); `;`, `|`, `&`, `&&` and `||` are words of their
 * own. A word that starts with an unquoted `#` begins a comment: it and the rest are dropped.
 */
function shellWords(line: string): string[] {
  const words = line.match(/(?:[<>]&?|[^\s'";|&<>]+|'[^']*'|"(?:[^"\\]|\\.)*")+|&&|\|\||[;|&]/g) ?? [];
  const comment = words.findIndex((word) => word.startsWith('#'));
  return comment === -1 ? words : words.slice(0, comment);
}

const CONTROL = new Set([';', '|', '&', '&&', '||']);
/** Words that may open a command without being its program. */
const LEADERS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '(', '!', 'time']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Words that run the command after them (and any NAME=value or option before it). */
const WRAPPERS = new Set(['exec', 'command', 'env', 'nohup', 'builtin']);

/**
 * Each simple command on one line: its program word (past any NAME=value, and past a wrapper
 * such as `exec` or `env` with its options and assignments) and its arguments.
 */
function eachCommand(line: string, visit: (program: string, args: string[]) => void): void {
  let current: string[] = [];
  const flush = () => {
    let start = 0;
    while (start < current.length) {
      const word = current[start];
      if (ASSIGNMENT.test(word) || WRAPPERS.has(word) || (start > 0 && WRAPPERS.has(current[start - 1]) && word.startsWith('-'))) start++;
      else break;
    }
    if (start < current.length) visit(current[start], current.slice(start + 1));
    current = [];
  };
  for (const word of shellWords(line)) {
    if (CONTROL.has(word)) flush();
    else if (current.length > 0 || !LEADERS.has(word)) current.push(word);
  }
  flush();
}

function unquote(word: string): string {
  return word.replace(/'([^']*)'/g, '$1').replace(/"((?:[^"\\]|\\.)*)"/g, '$1');
}

/**
 * The files a word may name. With no expansion, the path as written, against `cwd` as the shell
 * would. With one, the usual idiom names a file beside the script (`"$(dirname "$0")/_lib.sh"`,
 * `"$DIR/lib.sh"`): the word's final literal segment, in the script's own directory. A word with
 * no literal final segment (`"$LIB"`) names nothing porch can know.
 */
function candidates(word: string, scriptDir: string | null, cwd: string): string[] {
  if (!/[$`]/.test(word)) return [resolve(cwd, unquote(word))];
  const last = /\/([^/$`'"()\s]+)["']*$/.exec(word);
  return last && scriptDir !== null ? [join(scriptDir, last[1])] : [];
}

/**
 * What one command hands its environment to that porch can scan. A sourced file reads it in the
 * same shell; a script the command runs inherits it: a shell's script argument (`sh x.sh`) or its
 * `-c` string (`inline`, read as shell text), or a program word that is a path (`./x.sh`,
 * `"$(dirname "$0")/x.sh"`). A bare program name is found on PATH (`gh`, `tea`) and is not
 * followed. `sourced` marks a word porch must report if it finds no file for it.
 */
function handedTo(program: string, args: string[]): { word: string; sourced: boolean } | { inline: string } | null {
  if (program === '.' || program === 'source') return args.length > 0 ? { word: args[0], sourced: true } : null;
  if (SHELLS.has(basename(unquote(program)))) {
    const inline = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    if (inline !== -1) return args[inline + 1] !== undefined ? { inline: unquote(args[inline + 1]) } : null;
    const script = args.find((arg) => !arg.startsWith('-'));
    return script ? { word: script, sourced: false } : null;
  }
  return unquote(program).includes('/') ? { word: program, sourced: false } : null;
}

/**
 * The text of `file` when it is a regular file within the cap, or null. A stat comes first, so no
 * device is opened; the file is then opened once (`O_NONBLOCK`: a FIFO swapped in meanwhile cannot
 * block the open), checked on that descriptor, and read only to the size checked, so a file that
 * changes while read is skipped. A NUL byte marks a binary, also skipped.
 */
function readScannable(file: string): string | null {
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

/** What a command reads, the sourced words porch could not follow to a file, and whether a cap cut the scan short. */
export interface ForgeReads {
  names: Set<string>;
  unfound: string[];
  truncated: boolean;
}

/** The scan described at the top of this module. */
export function scanForgeReads(command: string, cwd: string): ForgeReads {
  const names = shellReads(command);
  const unfound: string[] = [];
  const queue: string[] = [];
  let probes = 0;
  let truncated = false;
  const scannable = (file: string): boolean => {
    if (++probes > SCAN_MAX_PROBES) {
      truncated = true;
      return false;
    }
    return readScannable(file) !== null;
  };
  const follow = (line: string, scriptDir: string | null, depth = 0) => {
    eachCommand(line, (program, args) => {
      const handed = handedTo(program, args);
      if (handed === null) return;
      if ('inline' in handed) {
        if (depth >= 4) return;
        for (const name of shellReads(handed.inline)) names.add(name);
        for (const inner of handed.inline.split(/\r?\n/)) follow(inner, scriptDir, depth + 1);
        return;
      }
      const files = candidates(handed.word, scriptDir, cwd).filter(scannable);
      if (files.length === 0 && handed.sourced && !truncated) unfound.push(handed.word);
      queue.push(...files);
    });
  };
  follow(command, null);
  const scanned = new Set<string>();
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (scanned.has(file)) continue;
    if (scanned.size >= SCAN_MAX_FILES) {
      truncated = true;
      break;
    }
    const text = readScannable(file);
    if (text === null) continue;
    scanned.add(file);
    for (const name of shellReads(text)) names.add(name);
    for (const line of text.split(/\r?\n/)) {
      if (!/^\s*#/.test(line)) follow(line, dirname(file));
    }
  }
  return { names, unfound: [...new Set(unfound)], truncated };
}

/** The settings to print beside a command, what it reads that nothing sets, and what porch could not follow. */
export interface PrintedForgeEnv {
  env: Record<string, string>;
  unset: string[];
  unfound: string[];
  truncated: boolean;
}

/**
 * The forge settings to print beside `command`, and only those (the module comment says how they
 * are chosen). `given` are the inputs the caller sets itself, left to it. A name the command
 * reads that neither the configuration nor the caller sets is returned in `unset`, for the caller
 * to say so rather than print an empty value.
 */
export function forgeEnvForPrintedCommand(
  command: string,
  forgeConfig: ForgeConfig | null,
  cwd: string,
  given: Iterable<string>,
): PrintedForgeEnv {
  const configured = buildForgeEnv(forgeConfig);
  const supplied = new Set(given);
  const { names, unfound, truncated } = scanForgeReads(command, cwd);
  const env: Record<string, string> = {};
  const unset: string[] = [];
  for (const name of [...names].sort()) {
    if (supplied.has(name)) continue;
    if (Object.hasOwn(configured, name)) env[name] = configured[name];
    else unset.push(name);
  }
  return { env, unset, unfound, truncated };
}

/** The sentences a printed command's reader needs about what the line leaves out. */
export function printedForgeEnvNotes(printed: Pick<PrintedForgeEnv, 'unset' | 'unfound' | 'truncated'>): string[] {
  const notes: string[] = [];
  if (printed.unset.length > 0) {
    notes.push(
      `The command reads ${printed.unset.join(', ')}, which this workspace's forge configuration does not set: ` +
        `the line above leaves ${printed.unset.length === 1 ? 'it' : 'them'} unset.`,
    );
  }
  if (printed.unfound.length > 0) {
    notes.push(
      `The command's script sources ${printed.unfound.join(', ')}, which porch could not find to read: ` +
        'a forge setting read only there is not on the line above.',
    );
  }
  if (printed.truncated) {
    notes.push(
      `porch stopped reading the command's scripts at ${SCAN_MAX_FILES} files or ${SCAN_MAX_PROBES} paths: ` +
        'a forge setting read past that point is not on the line above.',
    );
  }
  return notes;
}
