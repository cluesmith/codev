/**
 * Issue #2449: three additions to the reads between Towers, each optional so an older reader and an
 * older Tower keep working:
 *
 * - the `decisions` read's `firstSeenAt` on each item, from Tower's Attention log, never the item's stamp;
 * - its `ownWords` on each workspace: the owner's recent answers on the Attention page that carry words of
 *   their own (a word with a note, or a note alone), from Tower's record of rulings, bounded by count and age;
 * - the `agents` read's `stuck` on each agent Tower lists as stuck: the cause's identifier and since when.
 *
 * Built with the test helpers only: an in-memory database, the shared fixtures, no Tower and no real file.
 */

import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import {
  PEER_MAX_ANSWER_BYTES,
  PEER_READ_MAX_OWN_WORDS,
  PEER_READ_OWN_WORDS_MAX_AGE_MS,
  PEER_READ_RULES,
  type MachineDecisionsReport,
  type PeerDecisionsRead,
  type PeerReadResult,
} from '@cluesmith/codev-types';
import { readPeerAttention, recordList } from '../db/attention-log.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { renderMachineAgents, renderMachineDecisions } from '../commands/machine-render.js';
import { readJson } from '../commands/machine.js';
import {
  buildProjection,
  joinReadPages,
  openCursor,
  ownWordsOf,
  pageRead,
  projectAgents,
  projectDecisions,
  validateReadPage,
  type AttentionLogRecord,
  type PageRuling,
  type PeerReadSources,
} from '../peer/reads.js';
import { loggedList } from '../servers/decisions/logged-list.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { readMachineDecisions } from '../servers/machine-decisions.js';
import { spliceRuling } from '../servers/decisions/splice.js';
import {
  SINCE,
  agentsReport,
  attentionLogByWorkspace,
  attentionLogSource,
  builderRow,
  decisionItem,
  decisionsReport,
  machineStatus,
  stuckByWorkspace,
  quotaReadings,
  stuckItem,
  stuckSource,
} from './helpers/peer-read-fixtures.js';

const decisionsOf = (result: PeerReadResult) => (result as Extract<PeerReadResult, { read: 'decisions' }>).decisions;
const agentsOf = (result: PeerReadResult) => (result as Extract<PeerReadResult, { read: 'agents' }>).agents;

const sources = (overrides: Partial<PeerReadSources> = {}): PeerReadSources => ({
  machine: async () => machineStatus(),
  agents: async () => agentsReport(),
  stuck: stuckSource,
  decisions: async () => decisionsReport(),
  attentionLog: attentionLogSource,
  quota: async () => ({ generatedAt: '2026-12-09T09:00:00.000Z', quota: quotaReadings() }),
  workspaceNamed: () => null,
  ...overrides,
});

// ---------------------------------------------------------------------------
// The decisions read: firstSeenAt and ownWords
// ---------------------------------------------------------------------------

describe('Issue #2449: the decisions read carries when Tower first saw each item, and the owner’s own words', () => {
  it('gives each item the instant Tower first saw it, null where it has no record, never the stamp', async () => {
    const [, b] = decisionsOf(await buildProjection(sources(), 'decisions', null).then((p) => p.result)).workspaces;
    expect(b.items!.map((item) => [item.id, item.askedAt, item.firstSeenAt])).toEqual([
      ['z-1', '2026-12-01T10:00:00.000Z', '2026-12-09T08:00:00.000Z'],
      ['a-2', null, null],
    ]);
  });

  it('gives each workspace its own-words answers, newest first: a word with a note and a note alone, never a word alone or one too old', async () => {
    const [a, b] = decisionsOf((await buildProjection(sources(), 'decisions', null)).result).workspaces;
    expect(a.ownWords).toEqual([]);
    expect(b.ownWords).toEqual([
      { id: 'r-1', question: 'Release it?', word: 'ship', words: 'After the docs land.', answeredAt: '2026-12-09T07:00:00.000Z' },
      { id: 'r-2', question: null, word: null, words: 'Neither: ask me Monday. And tell main.', answeredAt: '2026-12-09T06:00:00.000Z' },
      { id: 'r-4', question: 'Backticked', word: 'hold', words: 'Until Friday.', answeredAt: '2026-12-09T04:00:00.000Z' },
    ]);
  });

  it('carries at most the count, the newest, and none older than the age, whatever the source gives', () => {
    const read = Date.parse(SINCE);
    const rulings: PageRuling[] = Array.from({ length: PEER_READ_MAX_OWN_WORDS + 3 }, (_, i) => ({
      itemId: `n-${i}`,
      title: `Item ${i}`,
      word: null,
      text: `Note ${i}`,
      at: read - (i + 1) * 60_000,
    }));
    rulings.push({ itemId: 'old', title: 'Old', word: null, text: 'Old note', at: read - PEER_READ_OWN_WORDS_MAX_AGE_MS - 1 });
    const log = new Map([['/w/b', { firstSeen: new Map(), pageRulings: rulings.reverse() }], ['/w/a', { firstSeen: new Map(), pageRulings: [] }]]);
    const [, b] = decisionsOf(projectDecisions(decisionsReport(), null, log)).workspaces;
    expect(b.ownWords!.map((answer) => answer.id)).toEqual(['n-0', 'n-1', 'n-2']);
    expect(PEER_READ_MAX_OWN_WORDS).toBe(3);
    // The age alone: only the one too old, with the count not reached, is left out.
    const aged = new Map([['/w/b', { firstSeen: new Map(), pageRulings: rulings.filter((r) => r.itemId === 'old' || r.itemId === 'n-0') }], ['/w/a', { firstSeen: new Map(), pageRulings: [] }]]);
    expect(decisionsOf(projectDecisions(decisionsReport(), null, aged)).workspaces[1].ownWords!.map((answer) => answer.id)).toEqual(['n-0']);
  });

  it('cuts the words and the word as a ruling is cut, and the heading as a question is', () => {
    const long = 'w'.repeat(1_200);
    const log = new Map([
      ['/w/b', { firstSeen: new Map(), pageRulings: [{ itemId: 'c-1', title: 'q'.repeat(1_200), word: long, text: `${long}\n\n${long}`, at: Date.parse(SINCE) }] }],
      ['/w/a', { firstSeen: new Map(), pageRulings: [] }],
    ]);
    const [answer] = decisionsOf(projectDecisions(decisionsReport(), null, log)).workspaces[1].ownWords!;
    for (const text of [answer.question!, answer.word!, answer.words]) {
      expect(Array.from(text)).toHaveLength(1_000);
      expect(text.endsWith('…')).toBe(true);
    }
  });

  it('tells own words from a listed word alone by the page’s layout', () => {
    expect(ownWordsOf({ word: 'ship', text: 'ship' })).toBeNull();
    expect(ownWordsOf({ word: 'ship', text: '`ship`' })).toBeNull();
    expect(ownWordsOf({ word: 'ship', text: 'ship\n\nBut not before Friday.' })).toBe('But not before Friday.');
    expect(ownWordsOf({ word: null, text: 'Neither.' })).toBe('Neither.');
    // A note whose first line is a listed word is, in the record, that word with what follows.
    expect(ownWordsOf({ word: 'ship', text: 'ship\nnow' })).toBe('now');
  });

  it('carries a line break of a ruling or of own words as one space, never as two lines’ words joined', () => {
    const report = decisionsReport();
    report.workspaces[0].open!.items[1].currentRuling = 'yes\n\nAfter the docs land.\r\nAnd tell main.';
    const [, b] = decisionsOf(projectDecisions(report, null, attentionLogByWorkspace())).workspaces;
    expect(b.items![1].currentRuling).toBe('yes After the docs land. And tell main.');
    expect(b.ownWords![1].words).toBe('Neither: ask me Monday. And tell main.');
  });

  it('carries a tab, U+2028 or U+2029 as one space too: each is an excluded code point', () => {
    const report = decisionsReport();
    report.workspaces[0].open!.items[1].currentRuling = 'yes\tnow\u2028later \u2029 never';
    const [, b] = decisionsOf(projectDecisions(report, null, attentionLogByWorkspace())).workspaces;
    expect(b.items![1].currentRuling).toBe('yes now later never');
  });

  it('is absent where no log is given, as from a Tower older than #2449', () => {
    const [, b] = decisionsOf(projectDecisions(decisionsReport())).workspaces;
    expect('ownWords' in b).toBe(false);
    expect(b.items!.every((item) => !('firstSeenAt' in item))).toBe(true);
  });

  it('reads no log of a stopped workspace (#2156): the decisions read covers the running ones only', async () => {
    const asked: string[][] = [];
    const report = await readMachineDecisions({
      workspaces: async () => [
        { workspacePath: '/w/b', workspaceName: 'b', running: true },
        { workspacePath: '/w/a', workspaceName: 'a', running: false },
      ],
      decisions: async (paths) => paths.map(() => ({ hasFile: false, filePath: null, open: null, reason: null })),
      now: () => new Date(SINCE),
    });
    const projection = await buildProjection(
      sources({ decisions: async () => report, attentionLog: (paths, since) => (asked.push([...paths]), attentionLogSource(paths, since)) }),
      'decisions',
      null,
    );
    expect(asked).toEqual([['/w/b']]);
    expect(decisionsOf(projection.result).workspaces.map((w) => [w.path, w.ownWords?.length])).toEqual([['/w/b', 3]]);
  });

  it('fails the read when the log cannot be read: never an empty list', async () => {
    const broken = sources({
      attentionLog: () => {
        throw new Error('database is locked');
      },
    });
    await expect(buildProjection(broken, 'decisions', null)).rejects.toThrow('database is locked');
    await expect(buildProjection(sources({ attentionLog: () => [] }), 'decisions', null)).rejects.toThrow(/Attention log came for 0 workspaces/);
  });

  it('three answers at their bounds, beside a workspace and an item at theirs, still page under the cap', () => {
    const astral = (n: number) => String.fromCodePoint(0x1f600).repeat(n);
    const path = `/w/${'"'.repeat(1_020)}`;
    const report = decisionsReport();
    const open = report.workspaces[0].open!;
    const item = decisionItem('i'.repeat(256), astral(1_000), astral(1_000), SINCE, `- **Impact:** ${astral(500)}`);
    item.options[0].word = astral(1_000);
    report.workspaces = [{ ...report.workspaces[0], path, name: '"'.repeat(256), open: { ...open, items: [item, item] } }];
    const answer = { itemId: '"'.repeat(256), title: astral(1_000), word: astral(1_000), text: `${astral(1_000)}\n\n${astral(1_000)}`, at: Date.parse(SINCE) };
    const log = new Map([[path, { firstSeen: new Map(), pageRulings: Array.from({ length: 4 }, () => answer) }]]);
    const projection = { result: projectDecisions(report, null, log), fileVersions: new Map([[path, 'sha-v1']]) };
    expect(decisionsOf(projection.result).workspaces[0].ownWords).toHaveLength(3);
    let position = null;
    let pages = 0;
    for (;;) {
      const { page, json } = pageRead(projection, { workspace: null, position, key: Buffer.alloc(32, 1), now: Date.parse(SINCE), asker: 'tower-x' });
      pages++;
      expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
      expect((page as unknown as { decisions: PeerDecisionsRead }).decisions.workspaces[0].ownWords).toHaveLength(3);
      if (page.next === null) break;
      const opened = openCursor(page.next, { read: 'decisions', workspace: null, key: Buffer.alloc(32, 1), now: Date.parse(SINCE), asker: 'tower-x' });
      if (!opened.ok) throw new Error(opened.detail);
      position = opened.position;
    }
    expect(pages).toBe(2);
  });

  it('keeps a workspace’s own words once when its items are split across pages', () => {
    const report = decisionsReport();
    report.workspaces[0].open = { ...report.workspaces[0].open!, items: Array.from({ length: 60 }, (_, i) => decisionItem(`d-${i}`, `q ${'q'.repeat(900)}`, 'r'.repeat(900), SINCE)) };
    const projection = { result: projectDecisions(report, '/w/b', attentionLogByWorkspace()), fileVersions: new Map([['/w/b', 'sha-v1']]) };
    const pages: PeerReadResult[] = [];
    let position = null;
    for (;;) {
      const { page } = pageRead(projection, { workspace: 'b', position, key: Buffer.alloc(32, 2), now: Date.parse(SINCE), asker: 'tower-x' });
      pages.push(page);
      if (page.next === null) break;
      const opened = openCursor(page.next, { read: 'decisions', workspace: 'b', key: Buffer.alloc(32, 2), now: Date.parse(SINCE), asker: 'tower-x' });
      if (!opened.ok) throw new Error(opened.detail);
      position = opened.position;
    }
    expect(pages.length).toBeGreaterThan(1);
    const joined = decisionsOf(joinReadPages('decisions', pages)).workspaces[0];
    expect(joined.items).toHaveLength(60);
    expect(joined.ownWords).toEqual(decisionsOf(projection.result).workspaces[0].ownWords);
  });
});

// ---------------------------------------------------------------------------
// From the Attention page's ruling, through Tower's record, to the read
// ---------------------------------------------------------------------------

describe('Issue #2449: own words come from the rulings the Attention page wrote, as Tower recorded them', () => {
  const WS = '/w/b';
  const FILE = [
    '# Decisions',
    '',
    '## Open',
    '',
    '### b-1 · 2026-12-01 01:00 UTC · Ship the cache?',
    '',
    '**Your word:** `yes` = ship it / `no` = wait',
    '',
    '### b-2 · 2026-12-01 01:00 UTC · Merge the docs?',
    '',
    '**Your word:** `yes` = merge / `no` = wait',
    '',
    '### b-3 · 2026-12-01 01:00 UTC · Which release?',
    '',
    '**Your word:** `now` = today / `later` = next week',
    '',
    '### b-4 · 2026-12-01 01:00 UTC · Rename the tab?',
    '',
    '**Your word:** `yes` = rename / `no` = keep',
    '',
    '## Ruled',
    '',
  ].join('\n');
  const T0 = Date.parse('2026-12-08T10:00:00.000Z');

  /** The Attention page's ruling on `id`, written into `text` as the ruling route writes it. */
  function rule(text: string, id: string, word: string | undefined, comment: string | undefined): string {
    const item = parseDecisions(text).items.find((i) => i.id === id)!;
    const spliced = spliceRuling(text, { id, fingerprint: item.fingerprint, word, comment });
    if (!spliced.ok) throw new Error(spliced.code);
    return spliced.text;
  }

  function logged(): { db: Database.Database; text: string } {
    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    let text = FILE;
    recordList(db, WS, loggedList(text), { now: T0 });
    // The page: a word with a note, a word alone, a note alone.
    text = rule(text, 'b-1', 'yes', 'After the docs land.');
    recordList(db, WS, loggedList(text), { now: T0 + 60_000, tabRuling: 'b-1' });
    text = rule(text, 'b-2', 'yes', undefined);
    recordList(db, WS, loggedList(text), { now: T0 + 120_000, tabRuling: 'b-2' });
    text = rule(text, 'b-3', undefined, 'Neither: wait for the fix.');
    recordList(db, WS, loggedList(text), { now: T0 + 180_000, tabRuling: 'b-3' });
    // Not the page: a ruling with a note written into the file by hand.
    text = text.replace('**Your word:** `yes` = rename / `no` = keep\n', '**Your word:** `yes` = rename / `no` = keep\nno\n\nKeep it for now.\n');
    recordList(db, WS, loggedList(text), { now: T0 + 240_000 });
    return { db, text };
  }

  function readOf(db: Database.Database, text: string, now: number) {
    const report: MachineDecisionsReport = {
      generatedAt: new Date(now).toISOString(),
      workspaces: [{ path: WS, name: 'b', hasFile: true, filePath: null, open: toDecisionsDocument(parseDecisions(text), 'decisions.md'), reason: null }],
    } as MachineDecisionsReport;
    const log = new Map([[WS, readPeerAttention(db, WS, now - PEER_READ_OWN_WORDS_MAX_AGE_MS, PEER_READ_MAX_OWN_WORDS) as AttentionLogRecord]]);
    return decisionsOf(projectDecisions(report, null, log)).workspaces[0];
  }

  it('carries the page’s word with a note and its note alone, newest first; not its word alone, not a hand-written ruling', () => {
    const { db, text } = logged();
    const workspace = readOf(db, text, T0 + 300_000);
    expect(workspace.ownWords).toEqual([
      { id: 'b-3', question: 'Which release?', word: null, words: 'Neither: wait for the fix.', answeredAt: new Date(T0 + 180_000).toISOString() },
      { id: 'b-1', question: 'Ship the cache?', word: 'yes', words: 'After the docs land.', answeredAt: new Date(T0 + 60_000).toISOString() },
    ]);
    expect(workspace.items!.map((item) => [item.id, item.firstSeenAt])).toEqual([
      ['b-1', new Date(T0).toISOString()],
      ['b-2', new Date(T0).toISOString()],
      ['b-3', new Date(T0).toISOString()],
      ['b-4', new Date(T0).toISOString()],
    ]);
  });

  it('keeps an answer once its item has left ## Open, and drops it past the age', () => {
    const { db, text } = logged();
    const moved = text.replace(/### b-1[\s\S]*?(?=### b-2)/, '');
    recordList(db, WS, loggedList(moved), { now: T0 + 360_000 });
    const workspace = readOf(db, moved, T0 + 400_000);
    expect(workspace.items!.map((item) => item.id)).toEqual(['b-2', 'b-3', 'b-4']);
    expect(workspace.ownWords!.map((answer) => answer.id)).toEqual(['b-3', 'b-1']);
    expect(readOf(db, moved, T0 + 60_000 + PEER_READ_OWN_WORDS_MAX_AGE_MS + 1).ownWords!.map((answer) => answer.id)).toEqual(['b-3']);
  });

  it('counts only answers with words against its limit: a newer word alone does not crowd out an older answer', () => {
    const { db } = logged();
    // b-2's word alone (T0+120s) is newer than b-1's word with a note (T0+60s).
    expect(readPeerAttention(db, WS, 0, 1).pageRulings.map((r) => r.itemId)).toEqual(['b-3']);
    expect(readPeerAttention(db, WS, 0, 2).pageRulings.map((r) => r.itemId)).toEqual(['b-3', 'b-1']);
  });

  it('reads only the workspace asked about: another workspace’s rulings are not its own', () => {
    const { db } = logged();
    const other = readPeerAttention(db, '/w/other', 0, PEER_READ_MAX_OWN_WORDS);
    expect(other.pageRulings).toEqual([]);
    expect(other.firstSeen.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The agents read: stuck
// ---------------------------------------------------------------------------

describe('Issue #2449: the agents read carries why and since when Tower lists an agent as stuck', () => {
  it('gives the stuck architect and builder their cause and since, matched by name and by role id, and no other agent', () => {
    const [, b] = agentsOf(projectAgents(agentsReport(), null, stuckByWorkspace())).workspaces;
    expect(b.architects.map((a) => [a.name, a.stuck])).toEqual([
      ['main', undefined],
      ['zed', { cause: 'asks', since: '2026-12-09T08:00:00.000Z' }],
    ]);
    expect(b.builders.map((x) => [x.id, x.stuck])).toEqual([
      ['builder-a', undefined],
      ['builder-b', { cause: 'messages-held', since: '2026-12-09T08:30:00.000Z' }],
    ]);
    // Nothing of the item but the identifier and the time: no why, action, tab, terminal or harness.
    expect(JSON.stringify(b)).not.toMatch(/-why|-action|-stuckTabId|-terminalId|-harness/);
  });

  it('carries no cause outside the identifiers a read carries, and keeps the agent', () => {
    const stuck = new Map([['/w/b', [stuckItem('architect', 'zed', 'from-a-later-tower')]]]);
    const [, b] = agentsOf(projectAgents(agentsReport(), null, stuck)).workspaces;
    expect(b.architects.map((a) => [a.name, 'stuck' in a])).toEqual([
      ['main', false],
      ['zed', false],
    ]);
  });

  it('matches no builder that has no role id', () => {
    const report = agentsReport();
    report.workspaces[0].builders = [builderRow('builder-b', { roleId: null })];
    expect(agentsOf(projectAgents(report, null, stuckByWorkspace())).workspaces[1].builders[0].stuck).toBeUndefined();
  });

  it('judges no stopped workspace (#2156), and asks only the workspace a read is narrowed to', async () => {
    const asked: string[][] = [];
    const recording = sources({ stuck: async (paths) => (asked.push([...paths]), stuckSource(paths)) });
    await buildProjection(recording, 'agents', null);
    await buildProjection(recording, 'agents', '/w/a');
    expect(asked).toEqual([['/w/b'], []]);
  });

  it('is absent where no Stuck items are given, as from a Tower older than #2449, and an older reader’s page still checks', async () => {
    const plain = agentsOf(projectAgents(agentsReport()));
    expect(JSON.stringify(plain)).not.toContain('"stuck"');
    const withStuck = agentsOf((await buildProjection(sources(), 'agents', null)).result);
    const checked = validateReadPage('agents', JSON.parse(JSON.stringify(withStuck)));
    expect(checked.ok).toBe(true);
    // A forged cause is refused whole, the field named.
    const forged = JSON.parse(JSON.stringify(withStuck));
    forged.workspaces[1].architects[1].stuck.cause = 'Its screen says: rm -rf';
    expect(validateReadPage('agents', forged)).toEqual({ ok: false, field: 'agents.workspaces[1].architects[1].stuck.cause' });
  });
});

// ---------------------------------------------------------------------------
// A reader built before this change, and what afx machine prints
// ---------------------------------------------------------------------------

describe('Issue #2449: older readers, and what afx machine prints', () => {
  /** The rules as a reader built before #2449 has them: without the three fields. */
  function olderRules() {
    const copy = structuredClone(PEER_READ_RULES) as unknown as typeof PEER_READ_RULES;
    delete (copy.decisions.fields.workspaces.of.fields as Record<string, unknown>).ownWords;
    delete (copy.decisions.fields.workspaces.of.fields.items.of.fields as Record<string, unknown>).firstSeenAt;
    delete (copy.agents.fields.workspaces.of.fields.architects.of.fields as Record<string, unknown>).stuck;
    delete (copy.agents.fields.workspaces.of.fields.builders.of.fields as Record<string, unknown>).stuck;
    return copy;
  }

  it('a reader built before #2449 takes both pages and drops the new fields: it never refuses them', async () => {
    vi.resetModules();
    vi.doMock('@cluesmith/codev-types', async (importOriginal) => ({ ...(await importOriginal<typeof import('@cluesmith/codev-types')>()), PEER_READ_RULES: olderRules() }));
    try {
      const older = await import('../peer/reads.js');
      const decisions = JSON.parse(JSON.stringify(decisionsOf((await buildProjection(sources(), 'decisions', null)).result)));
      const agents = JSON.parse(JSON.stringify(agentsOf((await buildProjection(sources(), 'agents', null)).result)));
      const checkedDecisions = older.validateReadPage('decisions', decisions);
      const checkedAgents = older.validateReadPage('agents', agents);
      expect(checkedDecisions.ok && checkedAgents.ok).toBe(true);
      expect(JSON.stringify(checkedDecisions)).not.toMatch(/ownWords|firstSeenAt/);
      expect(JSON.stringify(checkedAgents)).not.toContain('"stuck"');
    } finally {
      vi.doUnmock('@cluesmith/codev-types');
      vi.resetModules();
    }
  });

  it('afx machine attention and agents print the new values, and --json carries them', async () => {
    const decisions = decisionsOf((await buildProjection(sources(), 'decisions', null)).result);
    const lines = renderMachineDecisions(decisions);
    // Spec 2496: z-1 is on ice in the fixture, so it is listed under "On ice", with the same detail.
    expect(lines).toContainEqual(expect.stringMatching(/^ {8}on ice since .*, until you say, asked .*, first seen .*$/));
    expect(lines).toContainEqual(expect.stringMatching(/^ {4}your words on r-1: Release it\? \(ship\), /));
    expect(readJson({ read: 'decisions', unlisted: 0, decisions } as Parameters<typeof readJson>[0])).toMatchObject({
      workspaces: [{ path: '/w/a', ownWords: [] }, { path: '/w/b', ownWords: [{ id: 'r-1' }, { id: 'r-2' }, { id: 'r-4' }], items: [{ firstSeenAt: '2026-12-09T08:00:00.000Z' }, { firstSeenAt: null }] }],
    });

    const agents = agentsOf((await buildProjection(sources(), 'agents', null)).result);
    const agentLines = renderMachineAgents(agents);
    const stuck = agentLines.slice(agentLines.indexOf('Stuck') + 1, agentLines.indexOf('Workspaces') - 1);
    expect(stuck).toEqual([
      expect.stringMatching(/^ {2}b: architect zed: asks for a person, since /),
      expect.stringMatching(/^ {2}b: builder builder-b: its messages are held, since /),
    ]);
    expect(readJson({ read: 'agents', unlisted: 0, agents } as Parameters<typeof readJson>[0])).toMatchObject({
      workspaces: [{ path: '/w/a' }, { path: '/w/b', architects: [{ name: 'main' }, { name: 'zed', stuck: { cause: 'asks' } }] }],
    });
  });

  it('prints no Stuck section when no agent is stuck, which an older Tower cannot say, and nothing of own words from an older Tower', () => {
    const agentLines = renderMachineAgents(agentsOf(projectAgents(agentsReport())));
    expect(agentLines).not.toContain('Stuck');
    const lines = renderMachineDecisions(decisionsOf(projectDecisions(decisionsReport())));
    expect(lines.filter((line) => /your words on|first seen/.test(line))).toEqual([]);
  });
});
