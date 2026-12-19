/**
 * Spec 2496: the Machine Manager and items on ice. Putting an item on ice is a change that rides (`ALSO`);
 * its return wakes as `WAITING` when the item waits as last compared. Pure: the comparison, the weighing and
 * the message, with fixed clocks, as the Spec 2296 tests drive them; and the role's one sentence.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DecisionItem, ItemOnIce } from '@cluesmith/codev-types';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { compareAttention, entryWaits, type AttentionChange, type SeenEntry } from '../servers/attention/compare.js';
import { itemEntries, type AttentionFile, type AttentionSnapshot } from '../servers/attention/snapshot.js';
import { MACHINE_MANAGER_WAKING, weighChanges, type UntoldRow } from '../servers/attention/wake.js';
import { attentionMessage, type UntoldChange } from '../servers/attention/message.js';
import type { NotificationRules } from '../servers/attention/rules.js';

const SINCE = '2026-12-20T09:00:00.000Z';
const UNTIL = '2026-12-24T17:30:00.000Z';

const block = (id: string, word = ''): string =>
  `### ${id} · 2026-12-14 9:45 am PT · Ship ${id}?\n\n- **Context:** it is ready.\n\n**Your word:** \`yes\` / \`no\`\n${word === '' ? '' : `\n${word}\n`}`;

/** The items of a Decisions file holding `blocks`, with what is on ice laid over them as the page is served. */
function items(blocks: string[], ice: Record<string, ItemOnIce> = {}): DecisionItem[] {
  const parsed = toDecisionsDocument(parseDecisions(`# Decisions\n\n_Zone: PT_\n\n## Open\n\n${blocks.join('\n')}\n\n## Ruled\n`), 'd.md').items;
  return parsed.map((item) => ({ ...item, onIce: item.currentRuling === '' ? ice[item.id] ?? null : null }));
}

function file(blocks: string[], ice: Record<string, ItemOnIce> = {}): AttentionFile {
  const list = items(blocks, ice);
  return { state: 'read', items: { entries: itemEntries(list), open: list.length, waiting: list.filter((i) => i.currentRuling === '' && !i.onIce).length } };
}

/** One workspace, compared again and again. Its first comparison holds nothing, so every item after it is filed. */
function list() {
  let seen: SeenEntry[] = [];
  const requests: AttentionSnapshot['requests'] = { entries: [], open: 0, waiting: 0 };
  const compare = (now: AttentionFile): AttentionChange[] => {
    const found = compareAttention(seen, { file: now, requests });
    const key = (row: SeenEntry) => `${row.kind}\0${row.item_id}`;
    const gone = new Set([...found.remove, ...found.put].map(key));
    seen = [...seen.filter((row) => !gone.has(key(row))), ...found.put];
    return found.changes;
  };
  compare({ state: 'read', items: { entries: [], open: 0, waiting: 0 } });
  /** The kept state of an item, as a change's row carries it; null once it is gone. */
  const state = (id: string): string | null => seen.find((row) => row.kind === 'item' && row.item_id === id)?.state ?? null;
  return { compare, state };
}

const brief = (changes: AttentionChange[]) => changes.map((c) => [c.itemId, c.what, ...(c.detail === null ? [] : [c.detail])]);

/** Changes as Tower records them, then weighed for the Machine Manager with the items as last compared. */
function weighed(changes: AttentionChange[], state: (id: string) => string | null) {
  const rows: UntoldRow[] = changes.map((c, i) => ({
    id: i + 1, at: 1000, workspace_path: '/w/shop', kind: c.kind, item_id: c.itemId, item_kind: c.itemKind, what: c.what,
    detail: c.detail, title: c.title, message_id: null, told_at: null, state: state(c.itemId),
  }));
  return weighChanges(rows, MACHINE_MANAGER_WAKING, 2000).map((row) => [row.item_id, row.what, row.wakes]);
}

describe('Spec 2496 — the comparison of an item on ice', () => {
  it('an item on ice waits on nobody, and its state says since when', () => {
    const [entry] = itemEntries(items([block('main-1')], { 'main-1': { since: SINCE, until: UNTIL } }));
    expect(entry.state.waits).toBe(false);
    expect(entry.state.iced).toBe(Date.parse(SINCE));
    expect(entry.now.iceUntil).toBe(UNTIL);
    const [plain] = itemEntries(items([block('main-1')]));
    expect(plain.state.waits).toBe(true);
    expect('iced' in plain.state).toBe(false);
  });

  it('iced: told with its date, or with none until the owner says', () => {
    const one = list();
    one.compare(file([block('main-1'), block('main-2')]));
    expect(brief(one.compare(file([block('main-1'), block('main-2')], {
      'main-1': { since: SINCE, until: UNTIL },
      'main-2': { since: SINCE, until: null },
    })))).toEqual([['main-1', 'iced', UNTIL], ['main-2', 'iced']]);
    // Compared again, unchanged: nothing.
    expect(one.compare(file([block('main-1'), block('main-2')], {
      'main-1': { since: SINCE, until: UNTIL },
      'main-2': { since: SINCE, until: null },
    }))).toEqual([]);
  });

  it('thawed: back from ice while still open', () => {
    const one = list();
    one.compare(file([block('main-1')], { 'main-1': { since: SINCE, until: null } }));
    expect(brief(one.compare(file([block('main-1')])))).toEqual([['main-1', 'thawed']]);
  });

  it('put on ice again since: told as iced, not as back', () => {
    const one = list();
    one.compare(file([block('main-1')], { 'main-1': { since: SINCE, until: null } }));
    const later = '2026-12-21T09:00:00.000Z';
    expect(brief(one.compare(file([block('main-1')], { 'main-1': { since: later, until: null } })))).toEqual([['main-1', 'iced']]);
  });

  it('closed while on ice: closed only', () => {
    const one = list();
    one.compare(file([block('main-1'), block('main-2')], { 'main-1': { since: SINCE, until: null } }));
    expect(brief(one.compare(file([block('main-2')])))).toEqual([['main-1', 'closed']]);
  });

  it('answered from the On ice list: ruled or worded only, never back from ice', () => {
    const one = list();
    one.compare(file([block('main-1'), block('main-2')], { 'main-1': { since: SINCE, until: null }, 'main-2': { since: SINCE, until: null } }));
    expect(brief(one.compare(file([block('main-1', '`yes`'), block('main-2', 'Not before the demo.')])))).toEqual([
      ['main-1', 'ruled', 'yes'],
      ['main-2', 'worded', 'Not before the demo.'],
    ]);
  });

  it('a start or an end that is not a time fails the comparison, rather than be found changed on every tick', () => {
    expect(() => itemEntries(items([block('main-1')], { 'main-1': { since: 'soon', until: null } }))).toThrow(/main-1 is on ice with a start that is not a time: soon/);
    expect(() => itemEntries(items([block('main-1')], { 'main-1': { since: SINCE, until: 'later' } }))).toThrow(/main-1 is on ice with an end that is not a time: later/);
  });
});

describe('Spec 2496 — what wakes the Machine Manager', () => {
  it('putting an item on ice rides along', () => {
    const one = list();
    one.compare(file([block('main-1')]));
    const changes = one.compare(file([block('main-1')], { 'main-1': { since: SINCE, until: null } }));
    expect(entryWaits(one.state('main-1'))).toBe(false);
    expect(weighed(changes, one.state)).toEqual([['main-1', 'iced', null]]);
  });

  it('its return wakes as WAITING', () => {
    const one = list();
    one.compare(file([block('main-1')], { 'main-1': { since: SINCE, until: null } }));
    const changes = one.compare(file([block('main-1')]));
    expect(weighed(changes, one.state)).toEqual([['main-1', 'thawed', 'waiting']]);
  });

  it('an item filed, then put on ice before the Machine Manager was told, wakes nobody', () => {
    const one = list();
    const filed = one.compare(file([block('main-1')]));
    const iced = one.compare(file([block('main-1')], { 'main-1': { since: SINCE, until: null } }));
    // Both untold, weighed with the item as it is now: on ice.
    expect(weighed([...filed, ...iced], one.state)).toEqual([['main-1', 'filed', null], ['main-1', 'iced', null]]);
  });

  it('back from ice and ruled before it was told wakes nobody: the item no longer waits as last compared', () => {
    const one = list();
    one.compare(file([block('main-1')], { 'main-1': { since: SINCE, until: null } }));
    const thawed = one.compare(file([block('main-1')]));
    const ruled = one.compare(file([block('main-1', '`yes`')]));
    expect(weighed([...thawed, ...ruled], one.state)).toEqual([['main-1', 'thawed', null], ['main-1', 'ruled', null]]);
  });

  it('back from ice and closed before it was told wakes nobody', () => {
    const one = list();
    one.compare(file([block('main-1'), block('main-2')], { 'main-1': { since: SINCE, until: null } }));
    const thawed = one.compare(file([block('main-1'), block('main-2')]));
    const closed = one.compare(file([block('main-2')]));
    expect(weighed([...thawed, ...closed], one.state)).toEqual([['main-1', 'thawed', null], ['main-1', 'closed', null]]);
  });
});

describe('Spec 2496 — the words of each', () => {
  const RULES: NotificationRules = { state: 'none' };
  const change = (id: number, over: Partial<UntoldChange>): UntoldChange => ({
    id, at: id * 1000, workspace_path: '/w/shop', kind: 'item', item_id: 'main-1', item_kind: 'decision', what: 'iced',
    detail: null, title: 'Ship it?', message_id: null, told_at: null, waits: false, tracked: false, wakes: null, ...over,
  });
  const lines = (changes: UntoldChange[]): string[] =>
    attentionMessage({ changes, waiting: { count: 0, unreadable: [] }, rules: RULES, nameOf: (p) => path.posix.basename(p) })
      .body.split('\n').filter((line) => /^\d+\. /.test(line));
  /** A date as the line writes it: in this computer's time. */
  const local = (iso: string): string => {
    const at = new Date(iso);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${at.getDate()} ${months[at.getMonth()]} ${at.getFullYear()} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  };

  it('on ice until the owner says, or until a date, riding as ALSO', () => {
    expect(lines([change(1, {})])[0]).toMatch(/^1\. ALSO \[.+\] shop · decision main-1 · the person put it on ice until they say: "Ship it\?"$/);
    expect(lines([change(1, { detail: UNTIL })])[0]).toContain(`the person put it on ice until ${local(UNTIL)}: "Ship it?"`);
  });

  it('back from ice, waking as WAITING, waits on the person', () => {
    expect(lines([change(1, { what: 'thawed', waits: true, wakes: 'waiting' })])[0])
      .toMatch(/^1\. WAITING \[.+\] shop · decision main-1 · back from ice, waits on the person: "Ship it\?"$/);
  });
});

describe("Spec 2496 — the Machine Manager's role", () => {
  const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
  const onDisk = fs.readFileSync(path.join(REPO_ROOT, 'codev-skeleton', 'roles', 'machine-manager.md'), 'utf-8');
  const crlf = onDisk.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');

  it.each([['as checked out', onDisk], ['checked out with CRLF', crlf]])('%s: says an item on ice is not raised until it is back', (_how, role) => {
    const notifying = role.split(/^(?=## )/m).find((part) => part.startsWith('## Notifying the person')) ?? '';
    const bullet = notifying.replace(/\s+/g, ' ').split(' - **').find((part) => part.startsWith('An item on ice')) ?? '';
    expect(bullet).toMatch(/set aside by the person, not answered/);
    expect(bullet).toMatch(/do not raise it, or count it as waiting, until it is back from ice/);
    expect(bullet).toContain('`WAITING`');
    expect(bullet).not.toMatch(/\bnever\b/i);
    expect(bullet).not.toMatch(/\d/);
  });
});
