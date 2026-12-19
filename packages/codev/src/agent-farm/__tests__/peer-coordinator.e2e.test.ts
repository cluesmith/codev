/**
 * The account's coordinator at a real receiving Tower (Spec 2125, plan phase 3).
 *
 * Two built Towers on the stand-in relay over loopback, the stand-in's designation on (a cloud
 * that states `fromTowerRoles` in statements and `roles` in listings). Tower b (`devvm`) receives
 * what the stand-in forwards; Tower a (`mbp`) holds the role first. A third Tower, `studio`,
 * exists only as a record in the stand-in: it never runs, but the stand-in can state it as the
 * sender, which is all a move of the role needs to be seen at b.
 *
 * - b grants the role (`afx peer grant --coordinator --architects`). Under Spec 2402 the role
 *   already has every architect by connecting, so the grant stores that bundle first and adds
 *   nothing; mail stated as from the coordinator is accepted for an architect, with the role kept
 *   on its row;
 * - the same mail stated with `[]`, with no roles, or from another owner is refused `no-grant`,
 *   storing nothing; the one from the Tower b last saw holding the role says why;
 * - the role moves to studio: mail from mbp is refused, mail from studio admitted, and
 *   `afx peer log` and `afx peer grants` show the move;
 * - a Tower grant that holds beside the role's that delivers: held for release;
 * - mail admitted under the role stays covered across a restart of b, though the role has moved
 *   since, and is withdrawn when the role's grants are revoked.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/peer-coordinator.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { join } from 'node:path';
import { makeWorkspace, runCli, startTwoTowers, writeInertAgent, type CliAgent, type CliRun, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { messagePayload, type ForwardOptions, type StandInTower } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';

vi.mock('../lib/tower-client.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).towerClientModuleFor(await importOriginal()),
);
vi.mock('../db/index.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()),
);

const { runAgentFarm } = await import('../cli.js');

const HUMAN = '--a-human-explicitly-approved-this';

interface Answer {
  v: number;
  outcome: string;
  reason?: string;
  detail?: string;
}

interface MailRow {
  id: string;
  to_agent: string;
  status: string;
  reason: string | null;
  release_hold: number;
  remote_tower_id: string | null;
  remote_message_id: string | null;
  remote_sender: string | null;
}

describe("Spec 2125 phase 3: the account's coordinator at a real receiving Tower", () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let studio: StandInTower;
  let ws: string;

  const onDevvm = (): CliAgent => ({ cwd: ws, architect: 'main' });
  const afx = async (...args: string[]): Promise<CliRun> => {
    const run = await runCli(b, onDevvm(), () => runAgentFarm(args));
    if (run.exitCode !== null && run.stderr.at(-1) === `[error] exit ${run.exitCode}`) run.stderr.pop();
    return run;
  };

  /** A message to `codev`'s front door, forwarded to b as from `options.fromTowerId` (default mbp). */
  const forward = async (options: ForwardOptions = {}) => {
    const payload = messagePayload({
      sentAt: Date.now(),
      to: { workspace: 'codev', kind: 'architect' },
      from: { workspace: 'codev', kind: 'architect', name: 'main' },
      body: 'the nightly run is green',
    });
    const result = await towers.relay.forward(b.towerId, { payload, ...options });
    expect(result.status).toBe(200);
    const statement = JSON.parse(result.statementBytes.toString('utf8')) as { requestId: string };
    return { answer: result.json as Answer, requestId: statement.requestId };
  };

  const mail = (): MailRow[] =>
    b.readDb((db) => db.prepare('SELECT * FROM mailbox WHERE remote_tower_id IS NOT NULL ORDER BY created_at, id').all() as MailRow[]);
  const mailFor = (requestId: string) => mail().filter((row) => row.remote_message_id === requestId);
  const rolesOn = (row: MailRow) => (JSON.parse(row.remote_sender ?? '{}') as { roles?: string[] }).roles;

  beforeAll(async () => {
    // Named before the Towers start: b's first listing, after its tunnel's auth_ok, names mbp.
    towers = await startTwoTowers({ relay: { designation: true }, coordinator: 'a' });
    ({ a, b } = towers);
    ws = makeWorkspace(join(towers.root, 'b', 'codev'), writeInertAgent(towers.root));
    await b.activate(ws);

    // b's peer list from the stand-in names mbp as the account's coordinator.
    const listed = await b.json<{ towers: Array<{ towerId: string; roles?: string[] }> }>('GET', '/api/peer/towers');
    expect(listed.status).toBe(200);
    expect(listed.body.towers).toEqual([expect.objectContaining({ towerId: a.towerId })]);

    expect((await b.json('PUT', '/api/peer/switch', { state: 'on', humanApproved: true })).status).toBe(200);
    const granted = await afx('peer', 'grant', '--coordinator', '--architects', HUMAN);
    expect(granted.exitCode, granted.stderr.join('\n')).toBeNull();
    // b has seen mbp holding the role in that listing, and names it. Spec 2402: the role had every
    // architect by connecting; the grant stored that bundle first, so this names nothing new.
    expect(granted.stdout[0]).toBe("[ok] The account's coordinator (now mbp) already may message every architect on this Tower. Messages are delivered directly.");

    studio = towers.relay.addTower({ account: towers.owner, slug: 'studio' });
  }, 180_000);

  afterAll(async () => {
    await towers?.stop();
  }, 120_000);

  it("accepts mail the cloud states as from the account's coordinator, keeping the role on its row", async () => {
    const sent = await forward();
    // The inert architect has no agent profile: accepted, and held for one.
    expect(sent.answer).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
    const [row] = mailFor(sent.requestId);
    expect(row).toMatchObject({ to_agent: 'main', status: 'held', release_hold: 0, remote_tower_id: a.towerId });
    expect(rolesOn(row)).toEqual(['coordinator']);
  }, 60_000);

  it('refuses the same mail no-grant, storing nothing, when the statement says [], nothing, or another owner', async () => {
    const before = mail().length;
    const why = { detail: "Codev Cloud does not name mbp as the account's coordinator" };
    const cases: Array<[ForwardOptions['statement'], Answer]> = [
      [{ fromTowerRoles: [] }, { v: 1, outcome: 'refused', reason: 'no-grant', ...why }],
      [{ fromTowerRoles: undefined }, { v: 1, outcome: 'refused', reason: 'no-grant', ...why }],
      [{ sameOwner: false }, { v: 1, outcome: 'refused', reason: 'no-grant' }],
    ];
    for (const [statement, expected] of cases) {
      expect((await forward({ statement })).answer, JSON.stringify(statement)).toEqual(expected);
    }
    expect(mail()).toHaveLength(before);
  }, 60_000);

  it('follows the role to studio: mbp is refused, studio admitted, and the log and the grants show the move', async () => {
    towers.relay.setCoordinator(towers.owner, studio.towerId);
    // b has not seen the move yet, and still remembers mbp: the refusal says why (section 9).
    expect((await forward()).answer).toEqual({
      v: 1,
      outcome: 'refused',
      reason: 'no-grant',
      detail: "Codev Cloud does not name mbp as the account's coordinator",
    });

    const fromStudio = await forward({ fromTowerId: studio.towerId });
    expect(fromStudio.answer).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
    expect(rolesOn(mailFor(fromStudio.requestId)[0])).toEqual(['coordinator']);

    const log = await afx('peer', 'log');
    expect(log.exitCode, log.stderr.join('\n')).toBeNull();
    const move = log.stdout.findIndex((line) => line.endsWith("the account's coordinator is now studio, was mbp"));
    expect(move, log.stdout.join('\n')).toBeGreaterThanOrEqual(0);
    expect(log.stdout[move]).toMatch(/^\S+Z {2}\* {4}the account's coordinator is now studio, was mbp$/);
    // Newest first: studio's admitted message is above the move, mbp's first one below it.
    const admitted = log.stdout.map((line, i) => [i, line] as const).filter(([, line]) => line.includes(", as the account's coordinator"));
    expect(admitted.some(([i]) => i < move)).toBe(true);
    expect(admitted.some(([i]) => i > move)).toBe(true);

    const grants = await afx('peer', 'grants');
    // The role's two mail grants, one table (Issue #2105: the bundle names the Machine Manager too).
    const recipientWidth = 'manager (the Machine Manager)'.length;
    expect(grants.stdout).toContain(`the account's coordinator, now studio  ${'every architect'.padEnd(recipientWidth)}  deliver`);
    expect(grants.stdout).toContain("the account's coordinator, now studio  manager (the Machine Manager)  deliver");
  }, 60_000);

  it("holds for release what a Tower grant holds, though the role's grant delivers", async () => {
    // A grant to a Tower names it from b's peer list, which learns of studio on its next fetch.
    const listsStudio = async () =>
      (await b.json<{ towers: Array<{ towerId: string }> }>('GET', '/api/peer/towers')).body.towers.some((t) => t.towerId === studio.towerId);
    expect(await waitFor(listsStudio, 20_000, 1_000)).toBe(true);
    const hold = await afx('peer', 'grant', 'studio', 'codev:architect', '--hold', HUMAN);
    expect(hold.exitCode, hold.stderr.join('\n')).toBeNull();
    const sent = await forward({ fromTowerId: studio.towerId });
    expect(sent.answer).toEqual({ v: 1, outcome: 'held', reason: 'held-for-release' });
    expect(mailFor(sent.requestId)[0]).toMatchObject({ status: 'held', release_hold: 1 });
    expect((await afx('peer', 'revoke', 'studio')).exitCode).toBeNull();
  }, 60_000);

  it("keeps mail admitted under the role covered across a restart, the role moved since, until the role's grants are revoked", async () => {
    const fromMbp = mail().find((row) => row.remote_tower_id === a.towerId && row.release_hold === 0);
    expect(fromMbp).toBeDefined();

    await b.restart();
    await b.waitForTunnel();
    await b.activate(ws);
    // Still held for its agent, not for release: the role's grant covers it on the roles it came with.
    const afterRestart = mail().find((row) => row.id === fromMbp!.id);
    expect(afterRestart).toMatchObject({ status: 'held', release_hold: 0 });

    const revoked = await afx('peer', 'revoke', '--coordinator');
    expect(revoked.exitCode, revoked.stderr.join('\n')).toBeNull();
    // mbp's, studio's for its agent, and studio's already held for release: every one held for release now.
    const fromCoordinator = mail().filter((row) => rolesOn(row)?.includes('coordinator'));
    expect(fromCoordinator.map((row) => [row.remote_tower_id, row.status, row.release_hold])).toEqual([
      [a.towerId, 'held', 1],
      [studio.towerId, 'held', 1],
      [studio.towerId, 'held', 1],
    ]);
  }, 180_000);
});
