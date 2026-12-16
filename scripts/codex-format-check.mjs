#!/usr/bin/env node
/**
 * Codex's format check (Spec 2410, R9.3). Not shipped: run by hand in the real-session check (R13), never in
 * CI against Codex. It checks Codex records, and what Codev's reporter posted, against every item the
 * conversation view relies on (R9.1), with the functions Tower reads them with, and says pass, fail or not
 * checked for each, with Codex's version. It never runs Codex: Codex's own answers are given as files.
 * It prints kinds, counts, line numbers, session ids and paths, never a record's text.
 *
 * Needs the package built (`pnpm --filter @cluesmith/codev build`): it reads `packages/codev/dist`.
 *
 * Usage (from the repository root):
 *   node scripts/codex-format-check.mjs --record <rollout.jsonl> [--record <rollout.jsonl> ...]
 *       [--codex-home <dir>]          the Codex home the records and reported paths must be in
 *       [--posts <file>]              Tower's log, run with CODEV_DEBUG (its "Lifecycle report received"
 *                                     lines), or one report per line as JSON
 *       [--codex-features <file>]     what `codex features list` printed
 *       [--codex-help <file>]         what `codex --help` printed
 *       [--mark <file>]               Codev's trust mark (codex-trust-mark.json in Codev's hooks folder)
 *       [--json]                      the report as JSON
 *
 * Exits 0 when no item failed, 1 when one did, 2 when it could not run (usage, an unreadable input, no build).
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULE = path.join(repoRoot, 'packages', 'codev', 'dist', 'agent-farm', 'servers', 'conversation', 'harnesses', 'codex', 'format-check.js');

const USAGE = `Usage: node scripts/codex-format-check.mjs --record <file> [--record <file> ...] [--codex-home <dir>]
       [--posts <file>] [--codex-features <file>] [--codex-help <file>] [--mark <file>] [--json]`;

function stop(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

let parsed;
try {
  parsed = parseArgs({
    options: {
      record: { type: 'string', multiple: true },
      'codex-home': { type: 'string' },
      posts: { type: 'string' },
      'codex-features': { type: 'string' },
      'codex-help': { type: 'string' },
      mark: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
    allowPositionals: false,
  });
} catch (err) {
  stop(`${err.message}\n${USAGE}`);
}
const options = parsed.values;
if (options.help) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}
const records = options.record ?? [];
if (records.length === 0 && options.posts === undefined && options['codex-features'] === undefined && options['codex-help'] === undefined) {
  stop(`Nothing to check: give at least one input.\n${USAGE}`);
}

function read(file, what) {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    return stop(`Cannot read ${what} ${file}: ${err.message}`);
  }
}

if (!existsSync(MODULE)) stop(`No build of the format check at ${MODULE}: run \`pnpm --filter @cluesmith/codev build\` first.`);
const { checkCodexFormat } = await import(pathToFileURL(MODULE).href);

const optional = (key, what) => (options[key] === undefined ? undefined : read(options[key], what));
const report = checkCodexFormat({
  records: records.map(file => ({ path: path.resolve(file), text: read(file, 'the record') })),
  codexHome: options['codex-home'] === undefined ? undefined : path.resolve(options['codex-home']),
  posts: optional('posts', "the reporter's posts"),
  features: optional('codex-features', "Codex's features list"),
  help: optional('codex-help', "Codex's help"),
  mark: optional('mark', 'the trust mark'),
});

if (options.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  const versions = report.versions.length === 0 ? 'no version named' : `Codex ${report.versions.join(', ')}`;
  const lines = [`Codex format check (Spec 2410, R9.3): ${versions}`, ''];
  for (const item of report.items) lines.push(`${item.outcome.toUpperCase().padEnd(11)} ${item.relied}`, `            ${item.detail}`);
  const failed = report.items.filter(item => item.outcome === 'fail').length;
  const unchecked = report.items.filter(item => item.outcome === 'not-checked').length;
  lines.push('', report.passed ? `Passed: no item failed (${unchecked} not checked).` : `Failed: ${failed} item(s) failed (${unchecked} not checked).`);
  process.stdout.write(`${lines.join('\n')}\n`);
}
process.exit(report.passed ? 0 : 1);
