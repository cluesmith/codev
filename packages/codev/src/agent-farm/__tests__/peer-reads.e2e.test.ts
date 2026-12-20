/**
 * The three reads at a real receiving Tower, end to end (Spec 2125 section 6, plan phase 5, layer B).
 *
 * Two built Towers on the stand-in relay over loopback. The asking command comes in phase 6, so
 * each read here is a raw query the stand-in originates (`forward()`) as from mbp to devvm, through
 * devvm's real entry point, receiver and projection over its own workspaces, agents and files.
 *
 * devvm has a `codev` workspace with architects `main` and `local` and a builder whose porch state
 * names a project. Sentinels are planted wherever this scratch Tower can hold text a read must not
 * carry: the builder's terminal output, a Claude Code transcript under the scratch HOME, a held
 * message's body in the mailbox, a held remote message's body in the outbox, a decision's body,
 * options and ruled section, a follow-up's news, and the builder's project title and plan phase titles in its
 * `status.yaml`. What is proven:
 *
 * - each read is answered with exactly section 6's keys, and no answer's bytes hold a sentinel;
 * - `read` answers `machine` and `agents` and refuses `decisions`, naming the capability;
 *   `read-decisions` alone does the reverse;
 * - a `workspace` narrows a read, and one no workspace answers to is refused `no-such-agent`;
 * - the Tower's own `GET /api/peer/read` answers the same projection;
 * - a read the Tower cannot build in time is refused `busy` with `retryAfterSec` inside the
 *   5-second deadline, never left to the cloud's 504 (a test-only delay, `AF_TEST_PEER_READ_DELAY_MS`);
 * - each read is recorded with its name, outcome, size and admitting subject, and nothing of its
 *   content.
 *
 * It logs how long each read took to build on this Tower, with its workspace count (the plan's
 * measurement).
 *
 * Then the asking side (section 7, plan phase 6), through the CLI runner as mbp's architect:
 * `afx machine --tower devvm` and its `agents` and `decisions`, which print the object devvm reads
 * locally, apart from `remote`; the same renderer as `afx machine`; answers the stand-in forges
 * (a value out of bounds, an excluded code point: refused whole, naming the field; an unknown
 * field: dropped); a receiver older than reads, which refuses a `what` it does not know
 * (`malformed`); a capability refused, and a workspace devvm does not have. Each read leaves a
 * record at mbp with its name, outcome and size.
 *
 * Then pages (section 6, plan phase 7): devvm is given 400 more workspaces on record, which take the
 * `machine` and `agents` reads past one answer, and a decisions file of 120 long items. Every page is
 * under 65 536 bytes and each query follows the cursor before it; `afx machine --tower` prints the
 * pages joined, equal to devvm's own read; a decisions file edited between two pages restarts its
 * workspace, and the joined read is the new file's; a page refused midway (rate limited) leaves the
 * command incomplete, printing the first page and exiting 1. It logs each read's page count and
 * each page's size and time (the plan's measurement).
 *
 * devvm answers 10 queries a minute from one peer (the limit is proven on an injected clock in
 * `peer-discovery.test.ts`). Each part of this file asks fewer than that, and devvm restarts between
 * them, which starts a fresh minute: so no answer here depends on where a minute begins.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/peer-reads.e2e.test.ts
 *
 * The `[measure]` lines print only with `--disableConsoleIntercept`.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PEER_MAX_ANSWER_BYTES, type DecisionsAnswerResponse, type FollowupSummary, type PeerReadName } from '@cluesmith/codev-types';
import { encodeQueryPayload, type ReadQuery } from '../peer/contract.js';
import { READ_BUSY_RETRY_AFTER_SEC } from '../peer/discovery.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { INERT_SCRIPT, listedWorkspaceDir, makeWorkspace, runCli, startTwoTowers, writeInertAgent, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { RLO, SECTION_6_KEYS, SENTINEL, expectKeys, s } from './helpers/peer-read-fixtures.js';

vi.mock('../lib/tower-client.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).towerClientModuleFor(await importOriginal()),
);
vi.mock('../db/index.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()),
);

const { runAgentFarm } = await import('../cli.js');

const BUILDER = 'builder-spir-1940';

/**
 * A `decisions` read of this Tower as another Tower's read of it shows it: on its own Tower it adds the owner's
 * requests, the stuck terminals and each item's code (Spec 2296), and each file's problems (Issue #2437), and a read
 * of another Tower keeps the documented peer fields (including the same follow-up summaries as the local CLI).
 * The local-only fields are left out by name, so that any other difference still fails.
 */
function asReadFromAnotherTower(read: Record<string, unknown>): Record<string, unknown> {
  const workspaces = read.workspaces as Array<Record<string, unknown> & { items: Array<Record<string, unknown>> | null }>;
  return {
    ...read,
    workspaces: workspaces.map(({ requests: _requests, stuck: _stuck, problems: _problems, outsideOpen: _outsideOpen, ...workspace }) => ({
      ...workspace,
      items: workspace.items?.map(({ code: _code, ...item }) => item) ?? null,
    })),
  };
}

interface ReadAnswer {
  v: number;
  outcome: string;
  reason?: string;
  detail?: string;
  retryAfterSec?: number;
  read?: string;
  next?: string | null;
  unlisted?: number;
  [read: string]: unknown;
}

interface RecordRow {
  kind: string | null;
  peer_tower_id: string | null;
  outcome: string;
  reason: string | null;
  query_what: string | null;
  answer_size: number | null;
  admitted_by: string | null;
}

/** The sentinels planted on devvm, by where each lives. */
const PLANTED = {
  terminal: s('terminal-output'),
  transcript: s('transcript'),
  mailbox: s('mailbox-body'),
  outbox: s('outbox-body'),
  decisionBody: s('decision-body'),
  decisionOption: s('decision-option'),
  ruled: s('ruled-section'),
  followupNews: s('followup-news'),
  issueTitle: s('project-title'),
  planPhaseTitle: s('plan-phase-title'),
};

describe('Spec 2125 phase 5: the reads at a real receiving Tower', () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let wsA: string;
  let wsB: string;
  let worktree: string;
  let followup: FollowupSummary;
  /**
   * Where devvm's workspaces live: not under a temp directory, which the machine reads leave out
   * (on Linux the system's is /tmp), so devvm lists them as a real machine lists its workspaces.
   */
  let devvmDir: string;

  /** A read query from mbp to devvm, as the stand-in originates one. */
  const ask = async (read: ReadQuery): Promise<{ answer: ReadAnswer; bytes: Buffer; elapsedMs: number }> => {
    const payload = encodeQueryPayload(Date.now(), read);
    if (!payload.ok) throw new Error(`a read payload did not encode: ${payload.reason}`);
    const started = Date.now();
    const result = await towers.relay.forward(b.towerId, { kind: 'query', payload: payload.bytes, fromTowerId: a.towerId });
    const elapsedMs = Date.now() - started;
    expect(result.status, result.body.toString('utf8')).toBe(200);
    return { answer: result.json as ReadAnswer, bytes: result.body, elapsedMs };
  };

  const grant = async (body: Record<string, unknown>) => {
    const res = await b.json('POST', '/api/peer/grants', { tower: 'mbp', humanApproved: true, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  /**
   * Restart devvm, as it is: its query limit starts a fresh minute. wsB is deactivated first, so
   * devvm comes back with none of its terminals, which Tower would otherwise reconnect on startup
   * at a time the test does not control; the builder's row and its porch state stay.
   */
  const restartB = async () => {
    if (b.workspaces.includes(wsB)) await b.deactivate(wsB);
    await b.restart();
    await b.waitForTunnel();
  };

  const records = (): RecordRow[] =>
    b.readDb((db) => db.prepare("SELECT * FROM peer_records WHERE direction = 'inbound' AND kind = 'query' ORDER BY id").all() as RecordRow[]);

  /**
   * Restart devvm, which starts a fresh minute of its query limit, and bring its agents back:
   * `restartB` ends wsB's terminals. Activation starts main, and `local` too when its row still
   * counts as live (`launchInstance`'s sibling reconciliation); otherwise it is added here.
   */
  const restoreB = async () => {
    await restartB();
    await b.activate(wsB);
    const state = await b.json<{ architects: Array<{ name: string }> }>('GET', `/workspace/${encodeWorkspacePath(wsB)}/api/state`);
    expect(state.status, JSON.stringify(state.body)).toBe(200);
    if (!state.body.architects.some((architect) => architect.name === 'local')) await b.addArchitect(wsB, 'local');
    const builder = await b.json('POST', '/api/terminals', {
      command: '/bin/sh',
      args: ['-c', INERT_SCRIPT],
      cwd: worktree,
      cols: 80,
      rows: 24,
      workspacePath: wsB,
      type: 'builder',
      roleId: BUILDER,
      persistent: true,
    });
    expect(builder.status, JSON.stringify(builder.body)).toBe(201);
  };

  /** `afx machine …`, as mbp's main architect. */
  const asMbp = (...args: string[]) => runCli(a, { cwd: wsA, architect: 'main' }, () => runAgentFarm(['machine', ...args]));
  /** `afx machine …`, as devvm's main architect: its own reads. */
  const asDevvm = (...args: string[]) => runCli(b, { cwd: wsB, architect: 'main' }, () => runAgentFarm(['machine', ...args]));
  const outbound = (): RecordRow[] =>
    a.readDb((db) => db.prepare("SELECT * FROM peer_records WHERE direction = 'outbound' AND query_what IS NOT NULL ORDER BY id").all() as RecordRow[]);

  beforeAll(async () => {
    devvmDir = listedWorkspaceDir('codev-peer-reads-');
    towers = await startTwoTowers({
      relay: {
        limits: {
          messagesPerTowerPerMinute: 10_000,
          messagesPerPairPerMinute: 10_000,
          queriesPerPairPerMinute: 10_000,
          listingPerTowerPerMinute: 10_000,
          statePerTowerPerMinute: 10_000,
          peerRoutesPerTowerPerMinute: 100_000,
        },
      },
    });
    ({ a, b } = towers);
    const inert = writeInertAgent(towers.root);
    wsA = makeWorkspace(join(towers.root, 'a', 'codev'), inert);
    wsB = makeWorkspace(join(devvmDir, 'codev'), inert);
    await a.activate(wsA);
    await b.activate(wsB);
    await b.addArchitect(wsB, 'local');

    // The builder: its terminal prints a sentinel, and its porch state names a project.
    worktree = await b.addBuilder(wsB, BUILDER, 'spir-1940', 'main', `printf '%s\\n' ${PLANTED.terminal}; ${INERT_SCRIPT}`);
    // A builder porch does not drive (soft mode): no project id in its worktree's name.
    await b.addBuilder(wsB, 'builder-task-tidy', 'task-tidy', 'main');
    const project = join(worktree, 'codev', 'projects', '1940-reads');
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, 'status.yaml'),
      [
        "id: '1940'",
        `title: ${PLANTED.issueTitle}`,
        'protocol: spir',
        'phase: implement',
        'plan_phases:',
        '  - id: reads_receiver',
        `    title: ${PLANTED.planPhaseTitle}`,
        '    status: in_progress',
        'current_plan_phase: reads_receiver',
        'gates:',
        '  plan-approval:',
        '    status: approved',
        '',
      ].join('\n'),
    );

    // A Claude Code transcript under the scratch HOME.
    const transcripts = join(b.home, '.claude', 'projects', encodeClaudeProjectDir(worktree));
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, 'session.jsonl'), `${JSON.stringify({ type: 'user', message: { content: PLANTED.transcript } })}\n`);

    // The decisions file: one open item, its body and options planted, and a ruled section.
    mkdirSync(join(wsB, 'codev', 'state'), { recursive: true });
    writeFileSync(
      join(wsB, 'codev', 'state', 'pending-decisions.md'),
      '# Decisions\n\n_Zone: UTC_\n\n## Open\n\n' +
        `### main-1 · 2026-12-09 9:45 am UTC · Merge the reads?\n\n- **Impact:** the reads **merge** tonight.\n- **Context:** ${PLANTED.decisionBody}.\n\n` +
        `**Your word:** \`approve\` = ${PLANTED.decisionOption} / \`hold\`\n\n` +
        `## Ruled\n\n- **old-1** · ruled \`approve\` · ${PLANTED.ruled}\n`,
    );

    // The receiving Tower stores the post locally; only the seven summary fields should cross.
    const route = `/workspace/${encodeWorkspacePath(wsB)}/api/decisions`;
    const from = 'local';
    const title = 'Check the migration';
    const owes = 'Tell the owner whether the migration completed';
    const due = '2099-01-01T12:00:00.000Z';
    const opened = await b.json<{ ok: boolean; id: string }>('POST', `${route}/followups`, { from, title, owes, due });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body).toEqual({ ok: true, id: expect.stringMatching(/^followup\.[0-9a-f]{8}$/) });
    const { id } = opened.body;
    const news = await b.json<DecisionsAnswerResponse>('POST', `${route}/answer`, { from, id, answer: PLANTED.followupNews });
    expect(news.status, JSON.stringify(news.body)).toBe(200);
    if (!news.body.ok || !('thread' in news.body) || !news.body.thread.followup) {
      throw new Error('The local answer did not return the follow-up thread.');
    }
    const { openedAt, latestNewsAt, posts } = news.body.thread.followup;
    expect(Date.parse(openedAt)).not.toBeNaN();
    expect(posts).toEqual([{ kind: 'news', markdown: PLANTED.followupNews, at: expect.any(String) }]);
    expect(latestNewsAt).toBe(posts[0].at);
    followup = { id, architect: from, title, owes, dueAt: due, openedAt, latestNewsAt };

    for (const tower of [a, b]) {
      const on = await tower.json('PUT', '/api/peer/switch', { state: 'on', humanApproved: true });
      expect(on.status, JSON.stringify(on.body)).toBe(200);
    }

    // A message held in devvm's mailbox (its architects are inert), and one held in its outbox
    // for mbp, which is offline while the reads are made.
    const local = await b.json('POST', '/api/send', { to: 'architect:local', message: PLANTED.mailbox, from: 'main', workspace: wsB, fromWorkspace: wsB });
    expect(local.status, JSON.stringify(local.body)).toBe(200);
    towers.relay.setOffline(a.towerId, true);
    const remote = await b.json('POST', '/api/send', {
      to: 'afx://mbp/codev:architect:main',
      message: PLANTED.outbox,
      from: 'main',
      workspace: wsB,
      fromWorkspace: wsB,
    });
    expect(remote.status, JSON.stringify(remote.body)).toBe(200);

    // Each sentinel is where it was planted, so its absence from an answer means something.
    // The outbox keeps its payload as bytes: read it as the text it is.
    const held = b.readDb((db) =>
      JSON.stringify([db.prepare('SELECT body FROM mailbox').all(), db.prepare('SELECT CAST(payload AS TEXT) AS payload FROM peer_outbox').all()]),
    );
    expect(held).toContain(PLANTED.mailbox);
    expect(held).toContain(PLANTED.outbox);
  }, 240_000);

  afterAll(async () => {
    towers?.relay.setOffline(a.towerId, false);
    try {
      await towers?.stop();
    } finally {
      if (devvmDir) rmSync(devvmDir, { recursive: true, force: true });
    }
  }, 120_000);

  afterEach(async () => {
    await b.json('POST', '/api/peer/grants/revoke', { tower: 'mbp' });
  });

  it('answers each read with exactly section 6 keys, and nothing planted in any answer', async () => {
    await grant({ read: true, readDecisions: true });
    const workspaces = (await b.json<{ workspaces?: unknown[] }>('GET', '/api/machine/agents')).body.workspaces?.length ?? 0;
    const answers: Partial<Record<PeerReadName, ReadAnswer>> = {};
    for (const read of ['machine', 'agents', 'decisions'] as const) {
      const { answer, bytes, elapsedMs } = await ask({ what: read });
      answers[read] = answer;
      expect(answer, JSON.stringify(answer)).toMatchObject({ v: 1, outcome: 'answered', read, next: null, unlisted: 0 });
      expect(Object.keys(answer)).toEqual(['v', 'outcome', 'read', 'next', 'unlisted', read]);
      expectKeys(SECTION_6_KEYS[read], answer[read], read);
      expect(bytes.toString('utf8')).not.toContain(SENTINEL);
      console.log(`[measure] the ${read} read: ${elapsedMs} ms from the stand-in's forward to devvm's answer, ${workspaces} workspace(s), ${bytes.length} bytes`);
    }

    // What the answers do carry: devvm's agents, its builder's porch state, its open item and its follow-up summary.
    const agents = answers.agents?.agents as { workspaces: Array<Record<string, unknown>> };
    const codev = agents.workspaces.find((w) => w.path === wsB) as { architects: Array<{ name: string }>; builders: Array<Record<string, unknown>> };
    expect(codev.architects.map((x) => x.name)).toEqual(['main', 'local']);
    expect(codev.builders).toEqual([
      expect.objectContaining({ id: 'spir-1940', issueId: '1940', protocol: 'spir', phase: 'reads_receiver', protocolPhase: 'implement', spawnedByArchitect: 'main' }),
      expect.objectContaining({ id: 'task-tidy', issueId: null, protocol: null, phase: null, protocolPhase: null, spawnedByArchitect: 'main' }),
    ]);
    const decisions = answers.decisions?.decisions as { workspaces: Array<{ path: string; hasFile: boolean; items: Array<Record<string, unknown>> }> };
    const codevDecisions = decisions.workspaces.find((w) => w.path === wsB)!;
    // Issue #2449: when Tower first saw each item, from its own log (null until the log has stored the file).
    for (const item of codevDecisions.items) expect(item.firstSeenAt === null || typeof item.firstSeenAt === 'string', JSON.stringify(item)).toBe(true);
    expect({ ...codevDecisions, items: codevDecisions.items.map(({ firstSeenAt: _seen, ...item }) => item) }).toEqual({
      path: wsB,
      name: 'codev',
      hasFile: true,
      // Issue #2449: the owner has answered nothing on the Attention page yet.
      ownWords: [],
      followups: [followup],
      // Issue #2435: its kind, recommended word and Impact as plain text; never its Context.
      items: [
        {
          id: 'main-1',
          question: 'Merge the reads?',
          currentRuling: '',
          askedAt: '2026-12-09T09:45:00.000Z',
          kind: 'decision',
          recommended: 'approve',
          impact: 'the reads merge tonight.',
          // Spec 2496: not on ice.
          onIce: null,
        },
      ],
    });
    const machine = answers.machine?.machine as { workspaces: Array<{ path: string; agents: Array<{ kind: string; id: string }> }> };
    expect(machine.workspaces.find((w) => w.path === wsB)?.agents.map((x) => x.kind)).not.toContain('shell');
  });

  it('read answers machine and agents and refuses decisions; read-decisions alone the reverse', async () => {
    await grant({ read: true });
    for (const read of ['machine', 'agents'] as const) expect((await ask({ what: read })).answer.outcome).toBe('answered');
    const refused = (await ask({ what: 'decisions' })).answer;
    expect(refused).toMatchObject({ v: 1, outcome: 'refused', reason: 'no-grant' });
    expect(refused.detail).toContain('read-decisions');

    await b.json('POST', '/api/peer/grants/revoke', { tower: 'mbp' });
    await grant({ readDecisions: true });
    expect((await ask({ what: 'decisions' })).answer.outcome).toBe('answered');
    for (const read of ['machine', 'agents'] as const) expect((await ask({ what: read })).answer).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
  });

  it('narrows a read to the workspace it names, refuses one no workspace answers to, and answers the local read the same', async () => {
    // The second half of the file: a fresh minute of devvm's query limit.
    await restartB();
    await grant({ read: true, readDecisions: true });
    const narrowed = (await ask({ what: 'agents', workspace: 'codev' })).answer.agents as { workspaces: Array<{ path: string }> };
    expect(narrowed.workspaces.map((w) => w.path)).toEqual([wsB]);
    const missing = (await ask({ what: 'agents', workspace: 'nowhere' })).answer;
    expect(missing).toMatchObject({ outcome: 'refused', reason: 'no-such-agent' });
    expect(missing.detail).toContain('nowhere');

    const local = await b.json<Record<string, unknown>>('GET', '/api/peer/read?read=decisions');
    expect(local.status).toBe(200);
    const remote = (await ask({ what: 'decisions' })).answer;
    const withoutTime = (read: unknown) => ({ ...(read as Record<string, unknown>), generatedAt: null });
    expect(withoutTime(local.body.decisions)).toEqual(withoutTime(remote.decisions));
  });

  it('records each read with its name, outcome, size and admitting subject, and nothing of its content', async () => {
    const before = records().length;
    await grant({ read: true });
    const answered = await ask({ what: 'agents' });
    const refused = await ask({ what: 'decisions' });
    const rows = records().slice(before);
    expect(rows.map((row) => [row.query_what, row.outcome, row.reason, row.answer_size, row.admitted_by])).toEqual([
      ['agents', 'answered', null, answered.bytes.length, 'tower'],
      ['decisions', 'refused', 'no-grant', refused.bytes.length, null],
    ]);
    const everything = b.readDb((db) => JSON.stringify(db.prepare('SELECT * FROM peer_records').all()));
    expect(everything).not.toContain(wsB);
    expect(everything).not.toContain(SENTINEL);
  });

  it('Issue #2449: a word with a note given on the Attention page reaches the reader as own words, and each item says when Tower first saw it', async () => {
    // The test before restarted devvm and left wsB stopped, and a stopped workspace is never read (#2156).
    await restoreB();
    await grant({ readDecisions: true });
    const file = join(wsB, 'codev', 'state', 'pending-decisions.md');
    const original = readFileSync(file, 'utf8');
    const route = `/workspace/${encodeWorkspacePath(wsB)}/api/decisions`;
    try {
      // Tower's log stores the open list once its file has read the same for a second.
      await b.json('GET', '/api/machine/decisions');
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      await b.json('GET', '/api/machine/decisions');
      const document = await b.json<{ document: { items: Array<{ id: string; fingerprint: string }> } }>('GET', route);
      expect(document.status, JSON.stringify(document.body)).toBe(200);
      const item = document.body.document.items.find((entry) => entry.id === 'main-1')!;
      const ruled = await b.json('POST', `${route}/rule`, { id: 'main-1', fingerprint: item.fingerprint, word: 'approve', comment: 'After the release notes.' });
      expect(ruled.status, JSON.stringify(ruled.body)).toBe(200);

      const { answer } = await ask({ what: 'decisions' });
      const workspace = (answer.decisions as { workspaces: Array<{ path: string; ownWords: unknown[]; items: Array<{ firstSeenAt: string | null }> }> }).workspaces.find(
        (w) => w.path === wsB,
      )!;
      expect(workspace.ownWords).toEqual([
        { id: 'main-1', question: 'Merge the reads?', word: 'approve', words: 'After the release notes.', answeredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
      ]);
      expect(workspace.items[0].firstSeenAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    } finally {
      writeFileSync(file, original);
    }
  });

  it('refuses busy, with retryAfterSec and inside the deadline, a read it cannot build in time', async () => {
    const usual = b.env;
    b.env = { ...usual, AF_TEST_PEER_READ_DELAY_MS: '6000' };
    await restartB();
    try {
      await grant({ read: true });
      const read: PeerReadName = 'machine';
      const { answer, elapsedMs } = await ask({ what: read });
      expect(answer).toMatchObject({ v: 1, outcome: 'refused', reason: 'busy', retryAfterSec: READ_BUSY_RETRY_AFTER_SEC });
      expect(elapsedMs).toBeLessThan(5_000);
      expect(records().at(-1)).toMatchObject({ query_what: 'machine', outcome: 'refused', reason: 'busy', admitted_by: 'tower' });
    } finally {
      b.env = usual;
      await restartB();
    }
  }, 120_000);

  describe('Spec 2125 phase 6: the asking side, afx machine --tower through the CLI', () => {
    const lines = (run: { stdout: string[] }) => run.stdout.join('\n').split('\n');
    /** What each forge was given, and what went wrong in one: a throw there would leave the stand-in's call unanswered. */
    const forged: Array<{ outcome: unknown; error: string | null }> = [];
    /** The stand-in passes on, once, devvm's answer as `change` leaves it. */
    const forge = (change: (answer: Record<string, unknown>, what: string) => Record<string, unknown>) =>
      towers.relay.injectFault(
        {
          kind: 'rewrite-answer',
          to: b.towerId,
          rewrite: (answer, payload) => {
            const seen = { outcome: answer.outcome, error: null as string | null };
            forged.push(seen);
            try {
              return change(answer, String((JSON.parse(payload.toString('utf8')) as { what: unknown }).what));
            } catch (err) {
              seen.error = `${String(err)} in ${JSON.stringify(answer).slice(0, 2000)}`;
              return answer;
            }
          },
        },
        1,
      );
    /** devvm's own workspace in an agents read, and its first builder. */
    const codevOf = (answer: Record<string, unknown>) =>
      ((answer.agents as { workspaces: Array<Record<string, unknown>> }).workspaces.find((w) => w.path === wsB) as Record<string, unknown> & {
        architects: Array<Record<string, unknown>>;
        builders: Array<Record<string, unknown>>;
      });

    beforeAll(async () => {
      // The third part of the file.
      await restoreB();
    }, 90_000);

    afterEach(() => {
      towers.relay.clearFaults();
      process.exitCode = undefined;
    });

    it("prints devvm's agents and decisions as devvm reads them itself, apart from remote, and records each read at mbp", async () => {
      await grant({ read: true, readDecisions: true });
      const before = outbound().length;
      for (const read of ['agents', 'decisions'] as const) {
        const remote = await asMbp(read, '--tower', 'devvm', '--json');
        expect(remote.exitCode, remote.stderr.join('\n')).toBeNull();
        const local = await asDevvm(read, '--json');
        expect(local.exitCode, local.stderr.join('\n')).toBeNull();
        const { remote: about, ...remoteRead } = JSON.parse(remote.stdout.join('\n')) as Record<string, unknown>;
        expect(about).toEqual({ tower: 'devvm', readAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), pages: 1, complete: true });
        const ownRead = JSON.parse(local.stdout.join('\n')) as Record<string, unknown>;
        const localRead = read === 'decisions' ? asReadFromAnotherTower(ownRead) : ownRead;
        expect({ ...remoteRead, generatedAt: null }, read).toEqual({ ...localRead, generatedAt: null });
        if (read === 'agents') {
          // devvm's agents are there to compare: its architects and its builder.
          const codev = codevOf({ agents: remoteRead });
          expect(codev.running).toBe(true);
          expect(codev.architects.map((x) => x.name)).toEqual(['main', 'local']);
          expect(codev.builders.map((x) => x.id)).toContain('spir-1940');
        }
        expect(remote.stdout.join('\n')).not.toContain(SENTINEL);
      }
      expect(outbound().slice(before).map((row) => [row.query_what, row.outcome, row.reason, (row.answer_size ?? 0) > 0])).toEqual([
        ['agents', 'answered', null, true],
        ['decisions', 'answered', null, true],
      ]);
      // Issue #2435: the owner sees the recommended word and the Impact line under the item.
      const printed = lines(await asMbp('decisions', '--tower', 'devvm'));
      const at = printed.indexOf('    main-1: Merge the reads?');
      expect(printed.slice(at + 2, at + 4)).toEqual(['      recommended: approve', '      impact: the reads merge tonight.']);
    });

    it('prints afx machine --tower with the renderer afx machine uses, under a line naming devvm and when it was read', async () => {
      await grant({ read: true });
      const remote = await asMbp('--tower', 'devvm');
      expect(remote.exitCode, remote.stderr.join('\n')).toBeNull();
      const printed = lines(remote);
      expect(printed[0]).toMatch(/^Read from devvm at \d{4}-\d{2}-\d{2}T/);
      const heads = (all: string[]) => all.filter((line) => /^\S/.test(line)).map((line) => line.replace(/[\s:(].*$/, ''));
      const local = lines(await asDevvm());
      expect(heads(printed.slice(1))).toEqual(heads(local));
      expect(printed.join('\n')).not.toContain(SENTINEL);
    });

    it('refuses whole a forged answer that does not fit, naming the field and not its value, and drops a field it does not know', async () => {
      await restoreB();
      await grant({ read: true });
      const before = outbound().length;
      const misfits: Array<[string, (answer: Record<string, unknown>) => void, RegExp, string]> = [
        ['a value out of bounds', (answer) => (codevOf(answer).builders[0].progress = 101), /agents\.workspaces\[\d+\]\.builders\[0\]\.progress/, '101'],
        ['an excluded code point', (answer) => (codevOf(answer).architects[0].name = `main${RLO}FORGED`), /agents\.workspaces\[\d+\]\.architects\[0\]\.name/, 'FORGED'],
      ];
      for (const [name, change, field, value] of misfits) {
        forge((answer) => {
          change(answer);
          return answer;
        });
        const run = await asMbp('agents', '--tower', 'devvm');
        expect(forged.at(-1), name).toEqual({ outcome: 'answered', error: null });
        expect(run.exitCode, name).toBe(1);
        const said = run.stderr.join('\n');
        expect(said, name).toMatch(new RegExp(`devvm's agents read did not fit its rules at ${field.source}, so none of it is shown`));
        expect(said, name).not.toContain(value);
        expect(run.stdout, name).toEqual([]);
      }

      forge((answer) => {
        (answer.agents as Record<string, unknown>).forged = SENTINEL;
        codevOf(answer).forged = { deep: SENTINEL };
        return answer;
      });
      const dropped = await asMbp('agents', '--tower', 'devvm', '--json');
      expect(dropped.exitCode, dropped.stderr.join('\n')).toBeNull();
      expect(dropped.stdout.join('\n')).not.toContain(SENTINEL);
      expect(dropped.stdout.join('\n')).not.toContain('forged');

      // On the wire devvm answered each one: the record says so, and its size.
      expect(outbound().slice(before).map((row) => [row.query_what, row.outcome, (row.answer_size ?? 0) > 0])).toEqual([
        ['agents', 'answered', true],
        ['agents', 'answered', true],
        ['agents', 'answered', true],
      ]);
    }, 90_000);

    it('a receiver older than reads, which refuses a what it does not know, is "probably older", and exits non-zero', async () => {
      await grant({ read: true, readDecisions: true });
      // What a Tower that knows only discovery answers to anything else.
      forge((answer, what) => (what === 'addresses' ? answer : { v: 1, outcome: 'refused', reason: 'malformed' }));
      const run = await asMbp('decisions', '--tower', 'devvm');
      expect(run.exitCode).toBe(1);
      expect(run.stderr.join('\n')).toContain('devvm could not read this request: its Codev is probably older than remote reads. Upgrade Codev on devvm.');
      expect(outbound().at(-1)).toMatchObject({ query_what: 'decisions', outcome: 'refused', reason: 'malformed' });
    });

    it('a capability devvm has not granted names the grant to give there; a workspace devvm does not have is refused', async () => {
      await grant({ read: true });
      const ungranted = await asMbp('decisions', '--tower', 'devvm');
      expect(ungranted.exitCode).toBe(1);
      const said = ungranted.stderr.join('\n');
      expect(said).toContain(
        'Refused by devvm: mbp may not make the decisions read there (it needs the read-decisions capability). On devvm: afx peer grant mbp --read-decisions',
      );
      expect(said).toMatch(/devvm said: .*read-decisions/);

      const nowhere = await asMbp('agents', '--tower', 'devvm', '--workspace', 'nowhere');
      expect(nowhere.exitCode).toBe(1);
      expect(nowhere.stderr.join('\n')).toContain('Refused by devvm: no workspace there answers to nowhere.');
      expect(outbound().slice(-2).map((row) => [row.query_what, row.outcome, row.reason])).toEqual([
        ['decisions', 'refused', 'no-grant'],
        ['agents', 'refused', 'no-such-agent'],
      ]);
    });
  });

  describe('Spec 2125 phase 7: pages', () => {
    /** Workspaces devvm has on record besides `codev`, none running: enough to take the machine and agents reads past one answer. */
    const MANY = 400;
    /** Long items in devvm's decisions file: enough to take its one workspace past one answer. */
    const ITEMS = 120;
    const decisionsFile = () => join(wsB, 'codev', 'state', 'pending-decisions.md');
    /** A decisions file of `count` open items whose questions run near their 1 000 code points, as `version` words them. */
    const writeDecisions = (count: number, version: string) =>
      writeFileSync(
        decisionsFile(),
        '# Decisions\n\n_Zone: UTC_\n\n## Open\n\n' +
          Array.from(
            { length: count },
            (_, i) =>
              `### main-${i + 1} · 2026-12-09 9:45 am UTC · ${version} question ${i + 1} ${'q'.repeat(900)}\n\n` +
              `- **Context:** ${PLANTED.decisionBody}.\n\n**Your word:** \`approve\` / \`hold\`\n\n`,
          ).join('') +
          '## Ruled\n',
      );
    /** What a page carried, as the stand-in passed it on. */
    const seen: Array<{ what: string; page: boolean; answer: Record<string, unknown> }> = [];
    /** The stand-in passes on every answer as `change` leaves it, noting each. */
    const watch = (change: (answer: Record<string, unknown>, query: { what: string; page?: string }) => Record<string, unknown> = (answer) => answer) =>
      towers.relay.injectFault({
        kind: 'rewrite-answer',
        to: b.towerId,
        rewrite: (answer, payload) => {
          const query = JSON.parse(payload.toString('utf8')) as { what: string; page?: string };
          seen.push({ what: query.what, page: query.page !== undefined, answer });
          return change(answer, query);
        },
      });
    const sizes = (rows: RecordRow[]) => rows.map((row) => row.answer_size ?? 0);

    beforeAll(async () => {
      // devvm learns of MANY more workspaces: directories on record, as `afx workspace add` leaves them.
      const paths = Array.from({ length: MANY }, (_, i) => join(devvmDir, 'many', `workspace-${String(i).padStart(4, '0')}-${'p'.repeat(60)}`));
      for (const path of paths) mkdirSync(path, { recursive: true });
      // Its terminals end first, as in restartB, so none is reconnected when it starts again.
      if (b.workspaces.includes(wsB)) await b.deactivate(wsB);
      await b.stop();
      b.writeDb((db) => {
        const insert = db.prepare('INSERT INTO known_workspaces (workspace_path, name) VALUES (?, ?)');
        db.transaction(() => paths.forEach((path, i) => insert.run(path, `many-${i}`)))();
      });
      writeDecisions(ITEMS, 'v1');
      await restoreB();
    }, 120_000);

    afterEach(() => {
      towers.relay.clearFaults();
      seen.length = 0;
      process.exitCode = undefined;
    });

    it('answers each read past one answer in pages under the cap, following the cursor (the measurement)', async () => {
      await grant({ read: true, readDecisions: true });
      const cases: Array<[PeerReadName, string | undefined]> = [
        ['machine', undefined],
        ['agents', undefined],
        ['decisions', 'codev'],
      ];
      for (const [index, [read, workspace]] of cases.entries()) {
        // A fresh minute of devvm's query limit for each read: their pages together come near it.
        if (index > 0) await restoreB();
        const pages: Array<{ bytes: number; ms: number }> = [];
        let page: string | undefined;
        do {
          const { answer, bytes, elapsedMs } = await ask({ what: read, ...(workspace === undefined ? {} : { workspace }), ...(page === undefined ? {} : { page }) });
          expect(answer, JSON.stringify(answer).slice(0, 500)).toMatchObject({ v: 1, outcome: 'answered', read });
          expect(bytes.length).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
          expect(bytes.toString('utf8')).not.toContain(SENTINEL);
          pages.push({ bytes: bytes.length, ms: elapsedMs });
          page = answer.next ?? undefined;
        } while (page !== undefined);
        expect(pages.length, read).toBeGreaterThan(1);
        console.log(
          `[measure] the ${read} read${workspace === undefined ? '' : ` of one workspace (${ITEMS} items)`}: ${pages.length} pages; ` +
            pages.map((p, i) => `page ${i + 1} ${p.bytes} bytes in ${p.ms} ms`).join(', '),
        );
      }
    }, 120_000);

    it("afx machine agents and afx machine --tower print every page joined, equal to devvm's own read", async () => {
      await restoreB();
      await grant({ read: true });
      const before = outbound().length;
      const remote = await asMbp('agents', '--tower', 'devvm', '--json');
      expect(remote.exitCode, remote.stderr.join('\n')).toBeNull();
      const local = await asDevvm('agents', '--json');
      const { remote: about, ...remoteRead } = JSON.parse(remote.stdout.join('\n')) as Record<string, unknown> & { remote: { pages: number } };
      expect(about).toMatchObject({ tower: 'devvm', complete: true });
      expect(about.pages).toBeGreaterThan(1);
      expect({ ...remoteRead, generatedAt: null }).toEqual({ ...(JSON.parse(local.stdout.join('\n')) as object), generatedAt: null });
      expect((remoteRead.workspaces as unknown[]).length).toBeGreaterThan(MANY);

      const machine = await asMbp('--tower', 'devvm', '--json');
      expect(machine.exitCode, machine.stderr.join('\n')).toBeNull();
      const { remote: machineAbout, ...machineRead } = JSON.parse(machine.stdout.join('\n')) as Record<string, unknown> & { remote: { pages: number } };
      expect(machineAbout.pages).toBeGreaterThan(1);
      const own = await b.json<Record<string, unknown>>('GET', '/api/peer/read?read=machine');
      // The workspaces and what lists them; load and free bytes move between two reads.
      const listed = (read: Record<string, unknown>) => ({
        workspaces: read.workspaces,
        volumes: (read.volumes as Array<{ path: string; workspaces: string[] }>).map((v) => [v.path, v.workspaces]),
      });
      expect(listed(machineRead)).toEqual(listed(own.body.machine as Record<string, unknown>));

      const rows = outbound().slice(before);
      expect(rows).toHaveLength((about.pages as number) + machineAbout.pages);
      expect(rows.every((row) => row.outcome === 'answered')).toBe(true);
      for (const size of sizes(rows)) expect(size).toBeLessThanOrEqual(PEER_MAX_ANSWER_BYTES);
    }, 90_000);

    it("a decisions file edited between pages restarts that workspace; joined, the read is the new file's", async () => {
      await restoreB();
      await grant({ readDecisions: true });
      writeDecisions(ITEMS, 'v1');
      // Once the first page is answered, the file is edited before the next is asked for.
      watch((answer, query) => {
        if (query.page === undefined) writeDecisions(40, 'v2');
        return answer;
      });
      const remote = await asMbp('decisions', '--tower', 'devvm', '--workspace', 'codev', '--json');
      expect(remote.exitCode, remote.stderr.join('\n')).toBeNull();
      const local = await asDevvm('decisions', '--workspace', 'codev', '--json');
      const { remote: about, ...remoteRead } = JSON.parse(remote.stdout.join('\n')) as Record<string, unknown> & { remote: { pages: number } };
      expect({ ...remoteRead, generatedAt: null }).toEqual({ ...asReadFromAnotherTower(JSON.parse(local.stdout.join('\n')) as Record<string, unknown>), generatedAt: null });
      const items = (remoteRead.workspaces as Array<{ items: Array<{ question: string }> }>)[0].items;
      expect(items).toHaveLength(40);
      expect(items.every((item) => item.question.startsWith('v2 '))).toBe(true);
      // The second page started the workspace again, marked so.
      const second = (seen[1].answer.decisions as { workspaces: Array<{ restarted?: boolean; continued?: boolean }> }).workspaces[0];
      expect(second).toMatchObject({ restarted: true });
      expect(second.continued).toBeUndefined();
      expect(about.pages).toBe(seen.length);
    }, 90_000);

    it('a page refused midway (rate limited) prints the first, says the read is incomplete and why, and exits 1', async () => {
      await grant({ read: true });
      watch((answer, query) => (query.page === undefined ? answer : { v: 1, outcome: 'refused', reason: 'rate-limited', retryAfterSec: 30 }));
      const json = await asMbp('agents', '--tower', 'devvm', '--json');
      // It returns, its output flushed, with the exit status set (`process.exitCode`), not by exit().
      expect(json.exitCode).toBeNull();
      expect(process.exitCode).toBe(1);
      const { remote: about, ...partial } = JSON.parse(json.stdout.join('\n')) as Record<string, unknown>;
      expect(about).toMatchObject({ tower: 'devvm', pages: 1, complete: false });
      expect((partial.workspaces as unknown[]).length).toBeGreaterThan(0);
      expect((partial.workspaces as unknown[]).length).toBeLessThan(MANY + 1);
      expect(json.stderr.join('\n')).toContain(
        'The read is incomplete: only 1 page arrived. Refused by devvm: mbp has asked it too often this minute; try again in 30 s.',
      );
      expect(outbound().slice(-2).map((row) => [row.query_what, row.outcome, row.reason])).toEqual([
        ['agents', 'answered', null],
        ['agents', 'refused', 'rate-limited'],
      ]);
    }, 90_000);
  });
});
