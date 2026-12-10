/**
 * Spec 1229: the forge settings a concept command porch PRINTS for a person to paste may carry
 * (the merge task's `pr-merge` line, `porch repair`'s `pr-create` line).
 *
 * When porch runs a concept itself, every non-concept key of the forge configuration becomes a
 * CODEV_* variable (`buildForgeEnv`). A printed line is different: it reaches the terminal,
 * Tower's state and logs, and an adopter's key may hold a secret. So a printed line carries only
 * the configured variables the command reads, found by a static scan, conservative by design:
 *
 * - A read is a shell expansion, `$CODEV_X`, `${CODEV_X…}` or `${#CODEV_X}`, found by a small
 *   lexer (`lexShell`): not inside single quotes, a backslash escape, a comment or a quoted
 *   heredoc's body. A bare name is not a read.
 * - The text scanned is the command line, the script it runs (a program word that is a path, the
 *   script a shell such as `sh` is handed, or a shell's `-c` string), and the files that script
 *   sources or runs, transitively. An argument that is a data file, and a program found on PATH,
 *   are never read.
 * - A file is located only when its path is written out, or built by the idioms that name a file
 *   beside a script (`"$(dirname "$0")/_lib.sh"`); porch never guesses where another expansion
 *   points.
 * - Nothing is left out in silence. A script the command sources or runs that porch cannot read
 *   (not located, missing, not a regular file, over 1 MiB) is named in the task, and so is a
 *   scan cut short by its caps. The word is named as the script wrote it, so a path an adopter
 *   wrote there reaches the task text: the price of not dropping it in silence, and no secret,
 *   since porch never expands it.
 * - Documented limits: a variable read any other way (a compiled program, or a node or python
 *   script, through its own environment API; a bare name inside arithmetic; `${!ref}`) is not
 *   found, so its value is not printed. The merge task says so of a hand-written override.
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
/** A shell's `-c` string is followed this many levels deep. */
const SCAN_MAX_INLINE_DEPTH = 4;
/** Program names that run their first operand as a script, or their `-c` string. */
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash']);
/** Shell options that take the next word as their argument. */
const SHELL_OPTION_ARGS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);
/** Windows: a preset's command is a native path (`C:\\…\\pr-merge.sh`), its backslashes separators. */
const WINDOWS = process.platform === 'win32';

/** Shell text, lexed: the CODEV_* variables it expands, and its code with comments and heredoc bodies blanked. */
export interface LexedShell {
  reads: Set<string>;
  code: string;
}

/**
 * A small shell lexer, not a shell. It tracks single and double quotes, backslash escapes,
 * command substitution (`$(…)`, `` `…` ``, each with quotes of its own) and comments (a `#` that
 * starts a word). It skips arithmetic (`$((…))`, `((…))`), and it reads a heredoc's body as
 * expanding only when its delimiter is unquoted. A read is `$NAME`, `${NAME…}` or `${#NAME}`,
 * NAME being the whole identifier.
 */
export function lexShell(text: string): LexedShell {
  const reads = new Set<string>();
  const code = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (code[k] !== '\n') code[k] = ' ';
  };
  const expansion = (at: number) => {
    const read = /^(?:\{#?)?([A-Za-z_][A-Za-z0-9_]*)/.exec(text.slice(at + 1, at + 257));
    if (read && read[1].startsWith('CODEV_')) reads.add(read[1]);
  };
  /** The index just past the `))` closing arithmetic opened at `from` (the first `(` of two). */
  const arithmeticEnd = (from: number) => {
    let depth = 0;
    for (let k = from; k < text.length; k++) {
      if (text[k] === '(') depth++;
      else if (text[k] === ')' && --depth === 0) return k + 1;
      else if (text[k] === '$') expansion(k);
    }
    return text.length;
  };
  type Context = 'top' | 'sub' | 'tick' | '"' | "'";
  const stack: Context[] = ['top'];
  const heredocs: Array<{ word: string; expands: boolean; tabs: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const context = stack[stack.length - 1];
    const c = text[i];
    if (context === "'") {
      if (c === "'") stack.pop();
      i++;
      continue;
    }
    if (c === '\\') {
      i += 2; // the escaped character is literal: `\$CODEV_X` is no read
      continue;
    }
    if (c === '$') {
      if (text[i + 1] === '(' && text[i + 2] === '(') i = arithmeticEnd(i + 1);
      else if (text[i + 1] === '(') {
        stack.push('sub');
        i += 2;
      } else {
        expansion(i);
        i++;
      }
      continue;
    }
    if (c === '`') {
      if (context === 'tick') stack.pop();
      else stack.push('tick');
      i++;
      continue;
    }
    if (context === '"') {
      if (c === '"') stack.pop();
      i++;
      continue;
    }
    // Unquoted: at the top level, or inside $(…) or `…`.
    if (c === "'" || c === '"') {
      stack.push(c);
      i++;
    } else if (c === '(' && text[i + 1] === '(') {
      i = arithmeticEnd(i);
    } else if (c === '(') {
      stack.push('sub');
      i++;
    } else if (c === ')' && context === 'sub') {
      stack.pop();
      i++;
    } else if (c === '#' && (i === 0 || /[\s;&|()]/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      const op = /^<<(-?)[ \t]*((?:[^\s;&|<>()'"\\]|'[^'\n]*'|"[^"\n]*"|\\.)+)/.exec(text.slice(i, i + 512));
      if (op) {
        heredocs.push({ word: op[2].replace(/['"\\]/g, ''), expands: !/['"\\]/.test(op[2]), tabs: op[1] === '-' });
        i += op[0].length;
      } else {
        i += 2;
      }
    } else if (c === '\n' && heredocs.length > 0) {
      i++;
      for (const doc of heredocs) {
        const start = i;
        let stop = text.length;
        while (i < text.length) {
          const end = text.indexOf('\n', i);
          const lineEnd = end === -1 ? text.length : end;
          const line = text.slice(i, lineEnd);
          const next = end === -1 ? text.length : end + 1;
          if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.word) {
            stop = lineEnd;
            i = next;
            break;
          }
          if (doc.expands) {
            for (let k = 0; k < line.length; k++) {
              if (line[k] === '\\') k++;
              else if (line[k] === '$') expansion(i + k);
            }
          }
          i = next;
        }
        blank(start, stop); // a heredoc's body is data, never commands
      }
      heredocs.length = 0;
    } else {
      i++;
    }
  }
  return { reads, code: code.join('') };
}

/** The CODEV_* variables shell text reads (`lexShell`). */
export function shellReads(text: string): Set<string> {
  return lexShell(text).reads;
}

/**
 * Shell words of lexed code, quoting kept: a word runs to unquoted whitespace, and quotes,
 * escapes, `$(…)` and `` `…` `` nest within it (`"$(cd "$(dirname "$0")" && pwd)/x.sh"` is one
 * word; `2>&1` is one word). `;`, `&`, `|`, `&&`, `||`, a newline, and a `(` or `)` that stands
 * alone are words of their own.
 */
function shellWords(code: string): string[] {
  const words: string[] = [];
  const stack: Array<"'" | '"' | 'sub' | 'tick'> = [];
  let word = '';
  const end = () => {
    if (word !== '') words.push(word);
    word = '';
  };
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    const context = stack[stack.length - 1];
    if (context === "'") {
      word += c;
      if (c === "'") stack.pop();
      continue;
    }
    if (c === '\\') {
      word += c + (code[i + 1] ?? '');
      i++;
      continue;
    }
    if (context === undefined) {
      if (c === ' ' || c === '\t' || c === '\r') {
        end();
        continue;
      }
      if (c === '\n' || c === ';' || c === ')' || (c === '(' && word === '')) {
        end();
        words.push(c);
        continue;
      }
      if ((c === '&' && !/[<>]$/.test(word)) || c === '|') {
        end();
        if (code[i + 1] === c) {
          words.push(c + c);
          i++;
        } else {
          words.push(c);
        }
        continue;
      }
    }
    word += c;
    if (c === '$' && code[i + 1] === '(') {
      word += '(';
      i++;
      stack.push('sub');
    } else if (context === '"') {
      if (c === '"') stack.pop();
      else if (c === '`') stack.push('tick');
    } else if (c === "'" || c === '"') {
      stack.push(c);
    } else if (c === '`') {
      if (context === 'tick') stack.pop();
      else stack.push('tick');
    } else if (c === '(') {
      stack.push('sub');
    } else if (c === ')' && context === 'sub') {
      stack.pop();
    }
  }
  end();
  return words;
}

const CONTROL = new Set([';', '|', '&', '&&', '||', '\n', ')']);
/** Words that may open a command without being its program. */
const LEADERS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{', '(', '!', 'time']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Programs that run the command after them (past any NAME=value or option). */
const WRAPPERS = new Set(['exec', 'command', 'env', 'nohup', 'builtin']);

/** A word as the shell passes it: quotes removed, backslash escapes resolved. */
function unquote(word: string): string {
  let out = '';
  let quote = '';
  for (let k = 0; k < word.length; k++) {
    const c = word[k];
    if (quote === "'") {
      if (c === "'") quote = '';
      else out += c;
    } else if (c === '\\' && k + 1 < word.length && (quote === '' || '$`"\\\n'.includes(word[k + 1]))) {
      out += word[++k];
    } else if (quote === '"') {
      if (c === '"') quote = '';
      else out += c;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else {
      out += c;
    }
  }
  return out;
}

/**
 * A word naming a file, as a path. On POSIX, the word as the shell passes it. On Windows, its
 * quotes removed but its backslashes kept: they separate a native path's parts.
 */
function pathWord(word: string): string {
  return WINDOWS ? word.replace(/'([^']*)'|"([^"]*)"/g, (_, single?: string, double?: string) => single ?? double ?? '') : unquote(word);
}

/** Whether a program word is a path rather than a name found on PATH. */
function isPath(plain: string): boolean {
  return WINDOWS ? /[\\/]/.test(plain) : plain.includes('/');
}

/** A program word's name: its base name, without Windows' `.exe`. */
function programName(word: string): string {
  const name = basename(pathWord(word));
  return WINDOWS ? name.replace(/\.exe$/i, '') : name;
}

/** Each simple command of lexed code: its program word (past NAME=value and wrappers) and its arguments. */
function eachCommand(code: string, visit: (program: string, args: string[]) => void): void {
  let current: string[] = [];
  const flush = () => {
    let start = 0;
    while (start < current.length) {
      const word = current[start];
      const wrapped = start > 0 && WRAPPERS.has(programName(current[start - 1]));
      if (ASSIGNMENT.test(word) || WRAPPERS.has(programName(word)) || (wrapped && word.startsWith('-'))) start++;
      else break;
    }
    if (start < current.length) visit(current[start], current.slice(start + 1));
    current = [];
  };
  for (const word of shellWords(code.replace(/\\\r?\n/g, '  '))) {
    if (CONTROL.has(word)) flush();
    else if (current.length > 0 || !LEADERS.has(word)) current.push(word);
  }
  flush();
}

/** Where `$0` and `${BASH_SOURCE[0]}` point while a script runs: null where porch cannot know. */
interface Where {
  zeroDir: string | null;
  selfDir: string | null;
}

/** `$(dirname V)`, `${V%/*}`, or `$(cd …those… && pwd)`, for the variable V named by `variable`/`strip`. */
function dirIdiom(variable: string, strip: string): RegExp {
  const one = String.raw`\$\(\s*dirname\s+(?:--\s+)?${variable}\s*\)|${strip}`;
  return new RegExp(String.raw`^(?:${one}|\$\(\s*cd\s+(?:--\s+)?(?:${one})\s*&&\s*pwd(?:\s+-P)?\s*\))/([^$\x60]+)$`);
}
const ZERO_DIR = dirIdiom(String.raw`\$(?:0|\{0\})`, String.raw`\$\{0%/\*\}`);
const SELF_DIR = dirIdiom(String.raw`\$(?:BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})`, String.raw`\$\{BASH_SOURCE(?:\[0\])?%/\*\}`);

/**
 * The file a word names, or null when porch cannot know it. With no expansion, the path as
 * written, against `cwd` as the shell would. With one, only the idioms that name a file beside a
 * script: `"$(dirname "$0")/x.sh"`, `"${0%/*}/x.sh"`, `"$(cd "$(dirname "$0")" && pwd)/x.sh"`,
 * and their `BASH_SOURCE` forms. Any other expansion (`"$HOME/lib.sh"`, `"$LIB"`) is not guessed.
 */
function locate(word: string, where: Where, cwd: string): string | null {
  const plain = pathWord(word);
  if (!/[$`]/.test(plain)) return resolve(cwd, plain);
  const zero = ZERO_DIR.exec(plain);
  if (zero && where.zeroDir !== null) return join(where.zeroDir, zero[1]);
  const self = SELF_DIR.exec(plain);
  if (self && where.selfDir !== null) return join(where.selfDir, self[1]);
  return null;
}

/**
 * What one command hands its environment to that porch can scan. A sourced file reads it in the
 * same shell; a script the command runs inherits it: a shell's script argument (`sh x.sh`) or its
 * `-c` string (`inline`, read as shell text), or a program word that is a path (`./x.sh`,
 * `"$(dirname "$0")/x.sh"`). A bare program name is found on PATH (`gh`, `tea`) and is not
 * followed.
 */
function handedTo(program: string, args: string[]): { word: string; sourced: boolean } | { inline: string } | null {
  if (program === '.' || program === 'source') return args.length > 0 ? { word: args[0], sourced: true } : null;
  if (SHELLS.has(programName(program))) {
    // Options first (`-e`, `-o errexit`, `--`); `c` among them makes the first operand a command string.
    let inline = false;
    let k = 0;
    while (k < args.length) {
      const arg = args[k];
      if (arg === '--') {
        k++;
        break;
      }
      if (SHELL_OPTION_ARGS.has(arg)) k += 2;
      else if (/^[-+][A-Za-z]+$/.test(arg) || /^--[a-z-]+$/.test(arg)) {
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) inline = true;
        k++;
      } else break;
    }
    const operand = args[k];
    if (operand === undefined) return null;
    return inline ? { inline: unquote(operand) } : { word: operand, sourced: false };
  }
  return isPath(pathWord(program)) ? { word: program, sourced: false } : null;
}

/** A path's kind, by stat alone: a regular file within the cap, or why porch cannot read it. */
function classify(file: string): 'file' | 'unreadable' {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size <= SCAN_MAX_BYTES ? 'file' : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/**
 * The text of `file`, `binary` for a file holding a NUL byte (a compiled program: it reads its
 * environment some other way), or null when it is not a regular file within the cap. A stat comes
 * first, so no device is opened; the file is then opened once (`O_NONBLOCK`: a FIFO swapped in
 * meanwhile cannot block the open), checked on that descriptor, and read only to the size
 * checked, so a file that changes while read is not read at all.
 */
function readScannable(file: string): string | 'binary' | null {
  if (classify(file) !== 'file') return null;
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
    return content.includes(0) ? 'binary' : content.toString('utf-8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** What a command reads, the words naming scripts porch could not read, and whether a cap cut the scan short. */
export interface ForgeReads {
  names: Set<string>;
  unfound: string[];
  truncated: boolean;
}

/** The scan described at the top of this module. */
export function scanForgeReads(command: string, cwd: string): ForgeReads {
  const names = new Set<string>();
  const unfound: string[] = [];
  let truncated = false;
  let probes = 0;
  const queue: Array<{ file: string; word: string; zeroDir: string | null }> = [];
  const queued = new Set<string>();

  const follow = (text: string, where: Where, depth: number) => {
    const { reads, code } = lexShell(text);
    for (const name of reads) names.add(name);
    eachCommand(code, (program, args) => {
      const handed = handedTo(program, args);
      if (handed === null) return;
      if ('inline' in handed) {
        if (depth >= SCAN_MAX_INLINE_DEPTH) truncated = true;
        else follow(handed.inline, { zeroDir: null, selfDir: null }, depth + 1);
        return;
      }
      const file = locate(handed.word, where, cwd);
      if (file === null) {
        unfound.push(handed.word);
        return;
      }
      if (queued.has(file)) return;
      if (++probes > SCAN_MAX_PROBES) {
        truncated = true;
        return;
      }
      if (classify(file) !== 'file') {
        unfound.push(handed.word);
        return;
      }
      queued.add(file);
      queue.push({ file, word: handed.word, zeroDir: handed.sourced ? where.zeroDir : dirname(file) });
    });
  };

  follow(command, { zeroDir: null, selfDir: null }, 0);
  let scanned = 0;
  while (queue.length > 0) {
    const next = queue.shift() as (typeof queue)[number];
    if (scanned >= SCAN_MAX_FILES) {
      truncated = true;
      break;
    }
    scanned++;
    const text = readScannable(next.file);
    if (text === null) unfound.push(next.word);
    else if (text !== 'binary') follow(text, { zeroDir: next.zeroDir, selfDir: dirname(next.file) }, 0);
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
      `The command hands its environment to ${printed.unfound.join(', ')}, which porch could not read: ` +
        'a forge setting read only there is not on the line above.',
    );
  }
  if (printed.truncated) {
    notes.push(
      `porch stopped reading the command's scripts at ${SCAN_MAX_FILES} files, ${SCAN_MAX_PROBES} paths or ${SCAN_MAX_INLINE_DEPTH} nested \`sh -c\` strings: ` +
        'a forge setting read past that point is not on the line above.',
    );
  }
  return notes;
}
