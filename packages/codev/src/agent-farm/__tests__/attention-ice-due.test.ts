/**
 * Spec 2496 — the dated return: an item put on ice until a date comes back by itself at it, and its architect
 * gets one `OFF ICE <id>: its date came` line, as the owner's from the Attention tab. Against an in-memory
 * database with the Attention log recorded as Tower records it, and an injected clock.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { DECISIONS_TAB_SENDER } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { recordList } from '../db/attention-log.js';
import { iceItems, iceNow, icePeriods, uniceItems } from '../db/attention-ice.js';
import { loggedList } from '../servers/decisions/logged-list.js';
import { startIceDue, sweepIceDue, type IceDuePorts } from '../servers/attention/ice-due.js';

const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database }));
vi.mock('../db/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../db/index.js')>()),
  getGlobalDb: () => holder.db,
  getDb: () => holder.db,
}));

const { saveAttentionTabLine } = await import('../servers/tower-routes.js');

const WS = '/workspace';
const DAY = 86_400_000;

let db: Database.Database;
let running: boolean;
let copy: boolean;
let architects: string[];
let failSave: boolean;
let lines: Array<{ workspacePath: string; architect: string; message: string }>;
let queued: ReturnType<typeof vi.fn>;
let warn: ReturnType<typeof vi.fn>;
let ports: IceDuePorts;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  holder.db = db;
  running = true;
  copy = false;
  architects = ['main', 'web'];
  failSave = false;
  lines = [];
  queued = vi.fn();
  warn = vi.fn();
  ports = {
    running: () => (running ? [WS] : []),
    isCopy: () => copy,
    architects: () => architects,
    save: (workspacePath, architect, message) => {
      if (failSave) throw new Error('disk full');
      lines.push({ workspacePath, architect, message });
    },
    queued,
    warn,
  };
});

afterEach(() => {
  db.close();
  vi.useRealTimers();
});

const item = (id: string) => `### ${id} · About ${id}\n\nBody.\n\n**Your word:** \`yes\` / \`no\`\n`;
const record = (ids: string[], now: number) =>
  recordList(db, WS, loggedList(`## Open\n\n${ids.map(item).join('\n')}\n## Ruled\n\n`), { now });
const ice = (ids: string[], until: number | null, now: number) => {
  const result = iceItems(db, { workspacePath: WS, ids, until, now }, () => {});
  expect(result.ok).toBe(true);
};
const endings = (id: string) => icePeriods(db, WS, id).map((period) => period.endedBy);

describe('Spec 2496 — the dated-return sweep', () => {
  it('brings an item back at its date with one line to its architect, and never twice', () => {
    record(['web-4', 'main-1'], 1_000);
    ice(['web-4'], 1_000 + DAY, 2_000);
    ice(['main-1'], null, 2_000);

    sweepIceDue(db, ports, 1_000 + DAY - 1);
    expect(lines).toEqual([]);

    sweepIceDue(db, ports, 1_000 + DAY);
    expect(lines).toEqual([{ workspacePath: WS, architect: 'web', message: 'OFF ICE web-4: its date came' }]);
    expect(queued).toHaveBeenCalledExactlyOnceWith(WS, 'web');
    expect(endings('web-4')).toEqual(['date']);
    expect([...iceNow(db, WS, 1_000 + DAY).keys()]).toEqual(['main-1']);

    sweepIceDue(db, ports, 1_000 + 2 * DAY);
    expect(lines).toHaveLength(1);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('claims only in a running workspace that is not a copy awaiting cutover, then catches up', () => {
    record(['web-4'], 1_000);
    ice(['web-4'], 5_000, 2_000);
    running = false;
    sweepIceDue(db, ports, 6_000);
    running = true;
    copy = true;
    sweepIceDue(db, ports, 6_000);
    expect(lines).toEqual([]);
    expect(endings('web-4')).toEqual([null]);
    copy = false;
    sweepIceDue(db, ports, 7_000);
    expect(lines.map((line) => line.message)).toEqual(['OFF ICE web-4: its date came']);
    // Ended at its date, not at the sweep that found it.
    expect(icePeriods(db, WS, 'web-4')[0].endedAt).toBe(5_000);
  });

  it('runs at start, on its interval, and again after a restart, without losing a due return', () => {
    vi.useFakeTimers();
    let now = 3_000;
    record(['web-4', 'main-1'], 1_000);
    ice(['web-4'], 4_000, 2_000);
    ice(['main-1'], 10_000, 2_000);
    const stop = startIceDue(db, ports, () => now, 100);
    expect(lines).toEqual([]);
    now = 4_000;
    vi.advanceTimersByTime(100);
    expect(lines.map((line) => line.message)).toEqual(['OFF ICE web-4: its date came']);
    stop();
    now = 11_000;
    vi.advanceTimersByTime(1_000);
    expect(lines).toHaveLength(1);
    // Tower starts again: the start's own run claims what came due while it was down.
    startIceDue(db, ports, () => now, 100)();
    expect(lines.map((line) => line.message)).toEqual(['OFF ICE web-4: its date came', 'OFF ICE main-1: its date came']);
  });

  it('gives one line in a race with the owner bringing the item back', () => {
    record(['web-4', 'web-5'], 1_000);
    ice(['web-4', 'web-5'], 5_000, 2_000);
    const ownerLines: string[] = [];
    const unice = (ids: string[], now: number) =>
      uniceItems(db, { workspacePath: WS, ids, now }, (events) => ownerLines.push(...events.map((e) => `${e.kind} ${e.itemId}`)));

    // Brought back before its date: the sweep finds nothing to claim.
    expect(unice(['web-4'], 4_999)).toEqual(['web-4']);
    // Brought back after its date, before the sweep: it was already back, so the press claims it as its date
    // did, with that one line, and the sweep finds nothing left.
    expect(unice(['web-5'], 5_001)).toEqual([]);
    sweepIceDue(db, ports, 5_002);

    expect(ownerLines).toEqual(['off web-4', 'off web-5']);
    expect(lines).toEqual([]);
    expect(endings('web-4')).toEqual(['owner']);
    expect(endings('web-5')).toEqual(['date']);
  });

  it('never claims a record its item closed before the date', () => {
    record(['web-4', 'web-5'], 1_000);
    ice(['web-4'], 5_000, 2_000);
    record(['web-5'], 3_000);
    sweepIceDue(db, ports, 6_000);
    expect(lines).toEqual([]);
    expect(endings('web-4')).toEqual(['closed']);
  });

  it('brings back an item with no architect to tell, with no line', () => {
    architects = ['ops'];
    record(['web-4'], 1_000);
    ice(['web-4'], 5_000, 2_000);
    sweepIceDue(db, ports, 6_000);
    expect(lines).toEqual([]);
    expect(queued).not.toHaveBeenCalled();
    expect(endings('web-4')).toEqual(['date']);
  });

  it('undoes the claim when its line cannot be saved, says so, and claims it on a later sweep', () => {
    record(['web-4'], 1_000);
    ice(['web-4'], 5_000, 2_000);
    failSave = true;
    sweepIceDue(db, ports, 6_000);
    expect(endings('web-4')).toEqual([null]);
    expect(queued).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith('Could not bring back web-4 from ice at its date: disk full');
    failSave = false;
    sweepIceDue(db, ports, 7_000);
    expect(lines.map((line) => line.message)).toEqual(['OFF ICE web-4: its date came']);
    expect(endings('web-4')).toEqual(['date']);
  });

  it("saves its line through Tower's tab save: the owner's frame, held for the drainer to offer", () => {
    record(['web-4'], 1_000);
    ice(['web-4'], 5_000, 2_000);
    sweepIceDue(db, { ...ports, save: saveAttentionTabLine }, 6_000);
    const rows = db.prepare('SELECT workspace_path, to_agent, from_agent, body, formatted_message, status FROM mailbox').all() as Array<Record<string, string>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      workspace_path: WS,
      to_agent: 'web',
      from_agent: DECISIONS_TAB_SENDER,
      body: 'OFF ICE web-4: its date came',
      status: 'held',
    });
    expect(rows[0].formatted_message).toContain('[USER via Attention tab → web');
    expect(rows[0].formatted_message).toContain('OFF ICE web-4: its date came');
    expect(rows[0].formatted_message).not.toContain('reply:');
  });
});
