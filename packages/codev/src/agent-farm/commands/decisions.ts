/**
 * `afx attention init` (Issue #1840; `afx decisions init` before Spec 2209, which still works) — the
 * one command that turns on the dashboard's Attention tab: it creates the decisions file from its
 * template.
 *
 * The target is `--path`, else `dashboard.decisionsFile`, else the default, relative to
 * the workspace root and held to the tab's own rule: it must resolve, symlinks followed,
 * inside the workspace. An existing file is never replaced — it holds the owner's rulings.
 * Init also writes the starter word list `afx attention lint` reads, when none exists.
 *
 * `afx attention lint` (Issue #2071; also `afx decisions lint`) — checks items before the hub posts them,
 * with the checks of `servers/decisions/lint.ts`.
 */

import { promises as fsp, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  DECISION_WORDS_FILE,
  configuredDecisionsPath,
  isInside,
  resolveDecisionsPath,
} from '../servers/decisions/file.js';
import { WordListError, isDecisionsFileText, lintDecisions, parseWordList, type WordEntry } from '../servers/decisions/lint.js';
import { DECISION_WORDS_TEMPLATE, DECISIONS_FILE_TEMPLATE } from '../servers/decisions/template.js';
import { getConfig } from '../utils/config.js';
import { logger } from '../utils/logger.js';

export const ARCHITECT_INSTRUCTION = 'Route everything that needs my attention through the decisions file: decisions, tasks, things to see and problems.';

export interface DecisionsInitOptions {
  /** The file to create, relative to the workspace root. */
  path?: string;
  /** Defaults to the workspace this CLI runs in. */
  workspaceRoot?: string;
}

export interface DecisionsInitResult {
  /** The created file, relative to the workspace root. */
  displayPath: string;
  /** The file the tab reads, relative to the workspace root. */
  configuredPath: string;
}

/** The decisions file is already there; init never replaces it. */
export class DecisionsFileExistsError extends Error {}

/** Create the decisions file and return where it went. Throws, writing nothing, on any refusal. */
export async function createDecisionsFile(options: DecisionsInitOptions = {}): Promise<DecisionsInitResult> {
  if (options.path !== undefined && (options.path.trim() === '' || path.isAbsolute(options.path))) {
    throw new Error(`--path must be relative to the workspace root, got ${JSON.stringify(options.path)}`);
  }
  const workspaceRoot = options.workspaceRoot ?? getConfig().workspaceRoot;
  const configured = await resolveDecisionsPath(workspaceRoot, configuredDecisionsPath(workspaceRoot, { fresh: true }));
  const target = options.path === undefined ? configured : await resolveDecisionsPath(workspaceRoot, options.path);
  if (!target.inside) {
    throw new Error(`${target.displayPath} resolves outside the workspace (${target.canonicalPath}); the Attention tab refuses it`);
  }
  if (!configured.inside) {
    throw new Error(`dashboard.decisionsFile (${configured.displayPath}) resolves outside the workspace; the Attention tab refuses it`);
  }

  await fsp.mkdir(path.dirname(target.canonicalPath), { recursive: true });
  try {
    await fsp.writeFile(target.canonicalPath, DECISIONS_FILE_TEMPLATE, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    throw new DecisionsFileExistsError(
      `${target.displayPath} already exists; init never replaces it, because a decisions file holds the owner's rulings`,
    );
  }
  return { displayPath: target.displayPath, configuredPath: configured.displayPath };
}

/**
 * Write the starter word list unless one exists. Returns its path relative to the workspace
 * root when written, null when a list was already there (it is never replaced).
 */
export async function createWordList(workspaceRoot: string): Promise<string | null> {
  const target = await resolveDecisionsPath(workspaceRoot, DECISION_WORDS_FILE);
  if (!target.inside) {
    throw new Error(`${target.displayPath} resolves outside the workspace (${target.canonicalPath}); init does not write there`);
  }
  await fsp.mkdir(path.dirname(target.canonicalPath), { recursive: true });
  try {
    await fsp.writeFile(target.canonicalPath, DECISION_WORDS_TEMPLATE, { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw err;
  }
  return target.displayPath;
}

async function initWordList(workspaceRoot: string): Promise<void> {
  const created = await createWordList(workspaceRoot);
  if (created) logger.success(`Created ${created}, the words afx attention lint flags; add a row when the owner flags a word`);
}

export async function decisionsInit(options: DecisionsInitOptions = {}): Promise<void> {
  let result: DecisionsInitResult;
  try {
    result = await createDecisionsFile(options);
  } catch (err) {
    // A workspace that already has its decisions file still gets the word list. The refusal
    // stays the error init ends with; a word-list failure is reported beside it.
    if (err instanceof DecisionsFileExistsError) {
      await initWordList(options.workspaceRoot ?? getConfig().workspaceRoot).catch((listErr: Error) => logger.error(listErr.message));
    }
    throw err;
  }
  const { displayPath, configuredPath } = result;
  logger.success(`Created ${displayPath}`);
  await initWordList(options.workspaceRoot ?? getConfig().workspaceRoot);
  if (displayPath === configuredPath) {
    logger.info('The Attention tab appears in the dashboard within a few seconds.');
  } else {
    const setting = JSON.stringify({ dashboard: { decisionsFile: displayPath } });
    logger.info(
      `The Attention tab reads ${configuredPath}. Set ${setting} in .codev/config.json, ` +
        'and the tab appears within a few seconds.',
    );
  }
  logger.info(`Tell your main architect: "${ARCHITECT_INSTRUCTION}"`);
}

export interface DecisionsLintOptions {
  /** A file of items, relative to `cwd`; without one, the workspace's decisions file. */
  file?: string;
  /** Defaults to the workspace this CLI runs in. */
  workspaceRoot?: string;
  /** Where `file` is read from; defaults to the process's working directory. */
  cwd?: string;
}

export interface DecisionsLintReport {
  /** The lines to print: one per finding, a note when the words check did not run, then `<file>: N to fix`. */
  lines: string[];
  /** How many findings. */
  toFix: number;
}

/**
 * Check a file of items, or the open items of the workspace's decisions file. Throws when
 * the file, the config or the word list cannot be read: the check did not run.
 */
export async function lintDecisionsFile(options: DecisionsLintOptions = {}): Promise<DecisionsLintReport> {
  const workspaceRoot = options.workspaceRoot ?? getConfig().workspaceRoot;
  const root = await fsp.realpath(workspaceRoot);
  const configured = configuredDecisionsPath(workspaceRoot, { fresh: true });

  let display: string;
  let filePath: string;
  if (options.file !== undefined) {
    display = options.file;
    filePath = path.resolve(options.cwd ?? process.cwd(), options.file);
  } else {
    const resolved = await resolveDecisionsPath(workspaceRoot, configured);
    display = resolved.displayPath;
    if (!resolved.inside) throw new Error(`${display} resolves outside the workspace; the Attention tab refuses it`);
    if (!resolved.exists) throw new Error(`${display} does not exist; create it with afx attention init, or name a file of items`);
    filePath = resolved.canonicalPath;
  }
  let text: string;
  try {
    text = await fsp.readFile(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read ${display}: ${(err as Error).message}`);
  }

  const words = await readWordList(root);
  // Where the tab reads an item's links once it is posted: relative to the decisions file's
  // folder, and `/`-rooted from the workspace root.
  const decisionsDir = path.resolve(root, path.dirname(configured));
  const findings = lintDecisions(text, {
    target: options.file === undefined || isDecisionsFileText(text) ? 'decisions-file' : 'items',
    words,
    linkTarget: linkPath => linkTarget(root, linkPath.startsWith('/') ? path.join(root, linkPath) : path.resolve(decisionsDir, linkPath)),
  });

  const lines = findings.map(finding => `${display}:${finding.line}: ${finding.message}`);
  if (!words) lines.push(`${DECISION_WORDS_FILE} does not exist, so the words check did not run; afx attention init writes a starter list`);
  lines.push(`${display}: ${findings.length} to fix`);
  return { lines, toFix: findings.length };
}

/**
 * Where a link leads, held to the tab's rule: inside the canonical workspace `root`, checked
 * before the path touches the disk and again with symlinks followed. Only absence is
 * `missing`: any other failure to look throws.
 */
function linkTarget(root: string, linkPath: string): 'exists' | 'missing' | 'outside' {
  // `path.resolve` drops the trailing separator `path.join` keeps, so `/` is the root itself.
  const target = path.resolve(linkPath);
  const within = (candidate: string) => candidate === root || isInside(root, candidate);
  if (!within(target)) return 'outside';
  let canonical: string;
  try {
    canonical = realpathSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
    throw new Error(`Cannot check the link target ${target}: ${(err as Error).message}`);
  }
  return within(canonical) ? 'exists' : 'outside';
}

/** The workspace's word list; null when it has none. Throws when it cannot be read or used. */
async function readWordList(root: string): Promise<WordEntry[] | null> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(root, DECISION_WORDS_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Cannot read ${DECISION_WORDS_FILE}: ${(err as Error).message}`);
  }
  try {
    return parseWordList(text);
  } catch (err) {
    if (err instanceof WordListError) throw new Error(`${DECISION_WORDS_FILE}:${err.line}: ${err.message}`);
    throw err;
  }
}

/** Print the lint report and return how many findings there are. */
export async function decisionsLint(options: DecisionsLintOptions = {}): Promise<number> {
  const report = await lintDecisionsFile(options);
  for (const line of report.lines) console.log(line);
  return report.toFix;
}
