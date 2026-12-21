/**
 * `afx attention history` (Spec 2303): what was decided, asked and ended, from the log Tower keeps, in
 * every workspace it has a record of; `--json` writes the whole log out as one file. And what `afx
 * attention show` prints from the log: a closed item, or with `--workspace` anything logged there.
 *
 * Everything printed for a person goes through {@link printable}: an item's text is an agent's, and may
 * hold characters that move a terminal's cursor.
 */

import type { AttentionHistoryEntry, AttentionHistoryExport, AttentionHistoryRuling, DecisionFollowup, DecisionQaEntry, IceEndedBy, IcePeriod } from '@cluesmith/codev-types';
import { shellWord } from '../../lib/shell-quote.js';
import { getTowerClient } from '../lib/tower-client.js';
import { normalizeRemoteBody } from '../peer/contract.js';
import { parseDayOrInstant } from '../utils/instant.js';
import { accepted, answered, renderQa, renderThread, requireTower } from './attention.js';

/** How many entries are printed when no `--since` says how far back to go. */
export const HISTORY_LIMIT = 50;

/** Finishes "The running Tower is older than this CLI: it …". */
const OLDER_TOWER_LACKS = 'keeps no Attention history';

export interface AttentionHistoryOptions {
  workspace?: string;
  /** `2026-12-01`, or a full time with its zone. */
  since?: string;
  json?: boolean;
}

/** `text` without the control characters a terminal would act on; its line breaks and tabs stay. */
function printable(text: string): string {
  return normalizeRemoteBody(text);
}

/** {@link printable}, on one line. */
function oneLine(text: string): string {
  return printable(text).replace(/\s*\n\s*/g, ' ');
}

/** An ISO 8601 time as these commands print it. */
export function stamp(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** How a time on ice ended, in words (Spec 2496). */
const ICE_ENDED_WORDS: Readonly<Record<IceEndedBy, string>> = {
  owner: 'brought back by the owner',
  date: 'at its date',
  answered: 'answered',
  closed: 'closed',
};

/**
 * An item's times on ice (Spec 2496), oldest first, as `show` and `history` print them: the one not ended
 * as `On ice since …`, each ended one as `Was on ice <since> – <end> (<how>)`. One not ended whose date has
 * come is back already, though Tower has not yet claimed it: it ended at its date.
 */
export function iceLines(periods: readonly IcePeriod[], now = Date.now()): string[] {
  return periods.map((period) => {
    if (period.endedAt === null || period.endedBy === null) {
      if (period.until !== null && Date.parse(period.until) <= now) {
        return `Was on ice ${stamp(period.since)} – ${stamp(period.until)} (${ICE_ENDED_WORDS.date})`;
      }
      return `On ice since ${stamp(period.since)}, ${period.until === null ? 'until the owner says' : `until ${stamp(period.until)}`}`;
    }
    return `Was on ice ${stamp(period.since)} – ${stamp(period.endedAt)} (${ICE_ENDED_WORDS[period.endedBy]})`;
  });
}

function sinceInstant(written: string): string {
  const ms = parseDayOrInstant(written);
  if (ms === null) {
    throw new Error(`--since takes a day (2026-12-01) or a time with its zone (2026-12-01T09:00:00Z), not '${written}'.`);
  }
  return new Date(ms).toISOString();
}

export async function attentionHistory(options: AttentionHistoryOptions): Promise<void> {
  const since = options.since === undefined ? undefined : sinceInstant(options.since);
  const client = getTowerClient();
  await requireTower(client);
  const limited = !options.json && since === undefined;
  const { entries, more } = accepted(answered(
    await client.getAttentionHistory({
      ...(options.workspace !== undefined && { workspace: options.workspace }),
      ...(since !== undefined && { since }),
      ...(limited && { limit: HISTORY_LIMIT }),
      ...(options.json && { open: true }),
    }),
    OLDER_TOWER_LACKS,
  ));
  if (options.json) {
    process.stdout.write(exportText({ format: 'codev-attention-history', version: 1, exportedAt: new Date().toISOString(), entries }));
    return;
  }
  for (const line of renderHistory(entries, more)) console.log(line);
}

/**
 * The export as JSON text. JSON leaves DEL and the C1 controls as they are, and a terminal may act on
 * them; as escapes they read back as the same characters.
 */
export function exportText(file: AttentionHistoryExport): string {
  const json = JSON.stringify(file, null, 2).replace(/[\u007f-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `${json}\n`;
}

/** How an entry ended, as the list prints it. */
function ending(entry: AttentionHistoryEntry): string {
  switch (entry.outcome) {
    case 'ruled': return entry.word!;
    case 'closed': return 'closed';
    case 'ended': return 'ended';
    case 'workspace-removed': return 'workspace removed';
    case 'open': throw new Error(`${entry.id} is still open, and the list does not ask for open entries.`);
  }
}

/** The list: one line an entry, newest first, as Tower ordered them. */
export function renderHistory(entries: readonly AttentionHistoryEntry[], more: boolean): string[] {
  if (entries.length === 0) return ['Nothing yet.'];
  const lines = entries.flatMap((entry) => {
    const { name, removedAt } = entry.workspace;
    const line = [stamp(entry.at), removedAt === null ? name : `${name} (removed)`, entry.id, ending(entry), entry.title].map(oneLine).join(' · ');
    return [line, ...iceLines(entry.ice ?? []).map((ice) => `  ${ice}`)];
  });
  if (more) lines.push('', `These are the latest ${entries.length}. For all since a day: --since <date>. For everything, as one file: --json.`);
  return lines;
}

/**
 * The closed entries of item `id` in the workspace at this path, newest first. None from a Tower that
 * keeps no log, where the caller has the item's questions as before. None either when the log knows no
 * workspace by this spelling of the path (one registered under a symlink's), for the same reason. A
 * removed workspace that was at the same path is not this one.
 */
export async function closedEntries(client: ReturnType<typeof getTowerClient>, workspacePath: string, id: string): Promise<AttentionHistoryEntry[]> {
  const result = await client.getAttentionHistory({ workspace: workspacePath, id });
  if (result.kind === 'unreadable' && result.status === 404) return [];
  const verdict = answered(result, OLDER_TOWER_LACKS);
  if (!verdict.ok && verdict.code === 'workspace-unknown') return [];
  const { entries } = accepted(verdict);
  return entries.filter((entry) => entry.type === 'item' && entry.workspace.removedAt === null);
}

/**
 * What `afx attention show <id> --workspace <name>` prints: every entry of the id in that workspace,
 * open ones too, newest first, from the log alone, so also for a stopped or a removed workspace.
 */
export async function loggedItem(client: ReturnType<typeof getTowerClient>, workspace: string, id: string): Promise<string[]> {
  const { entries } = accepted(answered(await client.getAttentionHistory({ workspace, id, open: true }), OLDER_TOWER_LACKS));
  if (entries.length === 0) throw new Error(`Nothing is logged of ${id} in ${workspace}.`);
  return renderEntries(entries);
}

/** Entries one after another, two blank lines between them. A request is its thread, as `show` prints one. */
export function renderEntries(entries: readonly AttentionHistoryEntry[]): string[] {
  return entries.flatMap((entry, i) => [
    ...(i === 0 ? [] : ['', '']),
    ...(entry.followup !== undefined ? renderFollowup(entry.followup, entry.outcome === 'open') :
      entry.type === 'item' ? renderEntry(entry) : renderThread({ id: entry.id, open: entry.outcome === 'open', qa: printableQa(entry.qa) })),
  ]);
}

/** A follow-up as the local CLI displays it, including history, not as an item or request. */
export function renderFollowup(followup: DecisionFollowup, open = followup.endedAt === null): string[] {
  const lines = [
    `${oneLine(followup.id)} (${open ? 'tracking' : 'ended'}): ${oneLine(followup.title)}`,
    `  ${oneLine(followup.architect)} follows up · Owes: ${oneLine(followup.owes)}`,
  ];
  if (followup.dueAt !== null) lines.push(`  Due: ${stamp(followup.dueAt)}`);
  if (followup.latestNewsAt !== null) lines.push(`  Latest news: ${stamp(followup.latestNewsAt)}`);
  for (const post of followup.posts) {
    const author = post.kind === 'news' ? oneLine(followup.architect) : 'Owner';
    lines.push('', `${author} · ${stamp(post.at)}`, ...indented(post.markdown));
  }
  return lines;
}

const printableQa = (qa: readonly DecisionQaEntry[]): DecisionQaEntry[] => qa.map((entry) => ({ ...entry, markdown: printable(entry.markdown) }));

const indented = (text: string): string[] => printable(text).split('\n').map((line) => `  ${line}`.trimEnd());

/** Text with no word in it is a comment, which may be a question the owner typed there. */
function rulingHeading(ruling: AttentionHistoryRuling): string {
  const what = ruling.word === null ? 'Comment' : 'Ruling';
  const where = ruling.route === 'tab' ? 'on the Attention page' : 'in the file';
  const taken = ruling.liftedAt === null ? '' : `, taken out ${stamp(ruling.liftedAt)}`;
  return `${what} ${where}, ${stamp(ruling.at)}${taken}:`;
}

/** When an item left, or why it never did. */
function leaving(entry: AttentionHistoryEntry): string {
  const { removedAt } = entry.workspace;
  if (entry.endedAt === null) return 'Still open.';
  return entry.endedAt === removedAt
    ? `Open until its workspace was removed ${stamp(removedAt)}.`
    : `Left the open list ${stamp(entry.endedAt)}.`;
}

/** An item as `afx attention show` prints it from the log: all that was kept of it. */
export function renderEntry(entry: AttentionHistoryEntry): string[] {
  const lines = [`${oneLine(entry.id)} (${entry.outcome === 'open' ? 'open' : 'closed'})`];
  if (entry.title !== '') lines.push(oneLine(entry.title));
  lines.push(`Kind: ${entry.kind}. First seen ${stamp(entry.startedAt)}. ${leaving(entry)}`);
  lines.push(...iceLines(entry.ice ?? []));
  for (const ruling of entry.rulings) lines.push('', rulingHeading(ruling), ...indented(ruling.text));
  if (entry.rulings.length === 0) lines.push('', 'No ruling that Tower saw.');
  const text = entry.texts.at(-1)!;
  const earlier = entry.texts.length - 1;
  lines.push('', earlier === 0 ? 'Text:' : `Text, as last changed ${stamp(text.at)} (${earlier} earlier in ${exportCommand(entry)}):`, ...indented(text.text));
  if (entry.closingLine !== null) lines.push('', 'Closing line:', ...indented(entry.closingLine));
  lines.push(...renderQa(printableQa(entry.qa)));
  return lines;
}

function exportCommand(entry: AttentionHistoryEntry): string {
  return `afx attention history --workspace ${shellWord(oneLine(entry.workspace.name))} --json`;
}
