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
 * options and ruled section, and the builder's project title and plan phase titles in its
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
 * devvm answers 10 queries a minute from one peer (the limit is proven on an injected clock in
 * `peer-discovery.test.ts`). Each half of this file asks fewer than that, and devvm restarts between
 * them, which starts a fresh minute: so no answer here depends on where a minute begins.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/peer-reads.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PeerReadName } from '@cluesmith/codev-types';
import { encodeQueryPayload, type ReadQuery } from '../peer/contract.js';
import { READ_BUSY_RETRY_AFTER_SEC } from '../peer/discovery.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { INERT_SCRIPT, makeWorkspace, startTwoTowers, writeInertAgent, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { SECTION_6_KEYS, SENTINEL, expectKeys, s } from './helpers/peer-read-fixtures.js';

const BUILDER = 'builder-spir-1940';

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
  /**
   * devvm's own temp directory. The machine reads leave out workspaces in a temp directory (test
   * artifacts), and this test's workspaces are in the system's; with its own, devvm lists them as a
   * real machine lists its workspaces.
   */
  let towerTmp: string;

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

  /** Restart devvm, as it is: its query limit starts a fresh minute. */
  const restartB = async () => {
    await b.restart();
    await b.waitForTunnel();
  };

  const records = (): RecordRow[] =>
    b.readDb((db) => db.prepare("SELECT * FROM peer_records WHERE direction = 'inbound' AND kind = 'query' ORDER BY id").all() as RecordRow[]);

  beforeAll(async () => {
    towerTmp = realpathSync(mkdtempSync(join(tmpdir(), 'codev-peer-reads-tmp-')));
    towers = await startTwoTowers({
      env: { b: { TMPDIR: towerTmp } },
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
    wsB = makeWorkspace(join(towers.root, 'b', 'codev'), inert);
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
        `### main-1 · 2026-12-09 9:45 am UTC · Merge the reads?\n\n- **Context:** ${PLANTED.decisionBody}.\n\n` +
        `**Your word:** \`approve\` = ${PLANTED.decisionOption} / \`hold\`\n\n` +
        `## Ruled\n\n- **old-1** · ruled \`approve\` · ${PLANTED.ruled}\n`,
    );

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
    await towers?.stop();
    if (towerTmp) rmSync(towerTmp, { recursive: true, force: true });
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

    // What the answers do carry: devvm's agents, its builder's porch state, its open item.
    const agents = answers.agents?.agents as { workspaces: Array<Record<string, unknown>> };
    const codev = agents.workspaces.find((w) => w.path === wsB) as { architects: Array<{ name: string }>; builders: Array<Record<string, unknown>> };
    expect(codev.architects.map((x) => x.name)).toEqual(['main', 'local']);
    expect(codev.builders).toEqual([
      expect.objectContaining({ id: 'spir-1940', issueId: '1940', protocol: 'spir', phase: 'reads_receiver', protocolPhase: 'implement', spawnedByArchitect: 'main' }),
      expect.objectContaining({ id: 'task-tidy', issueId: null, protocol: null, phase: null, protocolPhase: null, spawnedByArchitect: 'main' }),
    ]);
    const decisions = answers.decisions?.decisions as { workspaces: Array<{ path: string; hasFile: boolean; items: unknown[] }> };
    expect(decisions.workspaces.find((w) => w.path === wsB)).toEqual({
      path: wsB,
      name: 'codev',
      hasFile: true,
      items: [{ id: 'main-1', question: 'Merge the reads?', currentRuling: '', askedAt: '2026-12-09T09:45:00.000Z' }],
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
});
