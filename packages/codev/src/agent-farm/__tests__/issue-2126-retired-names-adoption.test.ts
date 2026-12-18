/**
 * Issue #2126: what a Machine Manager started by Codev 4.0.0 (the Site Manager) still carries once
 * this version's Tower has reconnected it, and what an older Tower may still send.
 *
 * - Its terminal has `CODEV_SITE_MANAGER=1`, not `CODEV_MACHINE_MANAGER=1`. That is never read as an
 *   identity: `afx whoami`, `afx send` and `afx inbox` refuse it, saying to run `afx manager restart`;
 *   with the new variable beside it, the new one is read. Neither name passes on to what Tower spawns.
 * - Its shellper carries the old variable in the same home: it is still ours, so a later launch
 *   reclaims it instead of leaving it running beside a second Machine Manager.
 * - A message between Towers addressed by the 4.0.0 kind, `site-manager`, is refused as
 *   not-addressable, saying the sending Tower is older (the current kind, `machine-manager`, is a
 *   recipient since Issue #2105).
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import {
  MACHINE_MANAGER_ENV,
  RETIRED_MACHINE_MANAGER_ENV,
  RETIRED_MACHINE_MANAGER_ENV_MESSAGE,
  readMachineManagerFlag,
} from '../utils/machine-manager-identity.js';
import { sanitizeAgentEnv } from '../../lib/agent-env.js';
import { isOwnMachineManagerShellper } from '../servers/architect-session-holder.js';
import type { PeerStatement } from '@cluesmith/codev-types';
import { readMessagePayload, RETIRED_MACHINE_MANAGER_KIND_DETAIL } from '../peer/contract.js';
import { createReceiver, type ReceiverDeps } from '../peer/receiver.js';
import { setSwitch } from '../peer/switch.js';
import type { VerifiedPeerRequest } from '../lib/tunnel-client.js';
import { messagePayload } from './helpers/stand-in-relay.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';
import { posixProcess } from '../../terminal/__tests__/census-fixtures.js';
import { useHostPlatform } from '../../__tests__/helpers/host-platform.js';

// POSIX fixtures (`ps` lines and their programs): the shellper identity reads them as POSIX on every host (#2201).
useHostPlatform('linux');

const T0 = Date.UTC(2026, 11, 8, 6, 0, 0, 0);
const OLD = { [RETIRED_MACHINE_MANAGER_ENV]: '1' };

// Outside any worktree, as the Machine Manager's home is: identity is read from the variables alone.
const origCwd = process.cwd();
let outside: string;

beforeEach(() => {
  outside = mkdtempSync(join(tmpdir(), 'issue-2126-adoption-'));
  process.chdir(outside);
});

afterEach(() => {
  process.chdir(origCwd);
  rmSync(outside, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the 4.0.0 identity variable in a reconnected Machine Manager's terminal", () => {
  it('is its own state, never "set" or "absent"; the new variable beside it is read', () => {
    expect(RETIRED_MACHINE_MANAGER_ENV).toBe('CODEV_SITE_MANAGER');
    expect(readMachineManagerFlag(OLD)).toEqual({ state: 'retired' });
    expect(readMachineManagerFlag({ ...OLD, [MACHINE_MANAGER_ENV]: '1' })).toEqual({ state: 'set' });
    expect(readMachineManagerFlag({ [RETIRED_MACHINE_MANAGER_ENV]: ' ' })).toEqual({ state: 'absent' });
  });

  it('the refusal names both variables and says how to start it again', () => {
    expect(RETIRED_MACHINE_MANAGER_ENV_MESSAGE).toBe(
      'this terminal is the Machine Manager as Codev 4.0.0 started it (CODEV_SITE_MANAGER is set, and this version reads ' +
        'CODEV_MACHINE_MANAGER). Ask the person to run `afx manager restart`: it starts again under this version and resumes its conversation',
    );
  });

  it('afx whoami refuses it as an invalid identity', async () => {
    const { resolveIdentity } = await import('../commands/whoami.js');
    expect(() => resolveIdentity({ ...OLD })).toThrow(expect.objectContaining({ kind: 'invalid' }));
    expect(() => resolveIdentity({ ...OLD })).toThrow(`Cannot determine agent identity: ${RETIRED_MACHINE_MANAGER_ENV_MESSAGE}.`);
    expect(() => resolveIdentity({ ...OLD, CODEV_ARCHITECT_NAME: 'main' })).toThrow(RETIRED_MACHINE_MANAGER_ENV_MESSAGE);
    expect(resolveIdentity({ ...OLD, [MACHINE_MANAGER_ENV]: '1' })).toMatchObject({ type: 'machine-manager', address: 'manager' });
  });

  it('afx send refuses to send under it', async () => {
    const { detectSender } = await import('../commands/send.js');
    expect(() => detectSender({ ...OLD })).toThrow(`Refusing to send: ${RETIRED_MACHINE_MANAGER_ENV_MESSAGE}.`);
  });

  it('afx inbox refuses to list under it, and asks Tower nothing', async () => {
    vi.stubEnv(MACHINE_MANAGER_ENV, '');
    vi.stubEnv(RETIRED_MACHINE_MANAGER_ENV, '1');
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args.join(' ')); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { inboxList } = await import('../commands/inbox.js');
    await expect(inboxList({ port: 1 })).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain(`Refusing to list the inbox: ${RETIRED_MACHINE_MANAGER_ENV_MESSAGE}`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('neither name passes on to what Tower spawns', () => {
    const out = sanitizeAgentEnv({ ...OLD, [MACHINE_MANAGER_ENV]: '1', PATH: '/usr/bin' });
    expect(out).toEqual({ PATH: '/usr/bin' });
  });
});

describe('the shellper of a Machine Manager that 4.0.0 started', () => {
  const HOME = '/Users/x/.agent-farm/site-manager';
  const shellper = (env: Record<string, string>, cwd = HOME): string =>
    `/usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify({ command: 'claude', args: ['--session-id', 's'], cwd, env, socketPath: '/run/s.sock' })}`;

  it('is ours in the same home, with the 4.0.0 variable as with the new one', () => {
    expect(isOwnMachineManagerShellper(posixProcess(shellper(OLD)), { machineManagerHome: HOME })).toBe(true);
    expect(isOwnMachineManagerShellper(posixProcess(shellper({ [MACHINE_MANAGER_ENV]: '1' })), { machineManagerHome: HOME })).toBe(true);
  });

  it('is not ours in another directory, or with a value Tower never wrote', () => {
    expect(isOwnMachineManagerShellper(posixProcess(shellper(OLD, '/Users/x/workspace')), { machineManagerHome: HOME })).toBe(false);
    expect(isOwnMachineManagerShellper(posixProcess(shellper({ [RETIRED_MACHINE_MANAGER_ENV]: 'yes' })), { machineManagerHome: HOME })).toBe(false);
  });
});

describe("a message from another Tower addressed by 4.0.0's kind", () => {
  it('the payload is refused not-addressable, saying the sending Tower is older; the current kind is read (Issue #2105)', () => {
    expect(readMessagePayload(messagePayload({ sentAt: T0, to: { kind: 'site-manager' }, body: 'hi' }), T0))
      .toEqual({ ok: false, reason: 'not-addressable', detail: RETIRED_MACHINE_MANAGER_KIND_DETAIL });
    expect(readMessagePayload(messagePayload({ sentAt: T0, to: { kind: 'machine-manager' }, body: 'hi' }), T0))
      .toMatchObject({ ok: true, payload: { to: { kind: 'machine-manager' } } });
    expect(readMessagePayload(messagePayload({ sentAt: T0, to: { kind: 'site-manager', workspace: 'codev' }, body: 'hi' }), T0))
      .toEqual({ ok: false, reason: 'malformed' });
    expect(RETIRED_MACHINE_MANAGER_KIND_DETAIL).toMatch(/^the sending Tower is older: .* Update the sending Tower$/);
  });

  it('the receiver answers with that detail, looks for no recipient, and stores nothing', async () => {
    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    setSwitch(db, 'on', T0 - 1000);
    const lookups: unknown[] = [];
    const deps: ReceiverDeps = {
      db: () => db,
      now: () => T0,
      world: () => ({ registered: [], running: [], architectsOf: () => [] }),
      registration: () => null,
      limits: () => ({ acceptedPerPeerPerMinute: 30, undeliveredPerPeer: 50 }),
      resolveRecipient: (address) => {
        lookups.push(address);
        return { found: false, reason: 'no-such-agent' };
      },
      reads: NO_READS,
      discoverable: () => [],
      deliverWithin: async () => ({ started: false }),
      onHeldChanged: () => {},
      log: () => {},
    };
    const payload = messagePayload({ sentAt: T0, to: { kind: 'site-manager' }, from: { workspace: 'codev', kind: 'architect', name: 'main' }, body: 'hi' });
    const statement: PeerStatement = {
      v: 1,
      kind: 'message',
      toTowerId: '01JMBP000000000000000000AA',
      fromTowerId: '01JDEVVM0000000000000000AA',
      fromTowerSlug: 'devvm',
      fromOwnerId: 'acct-ana',
      fromOwnerHandle: null,
      fromOwnerEmail: 'ana@example.com',
      sameOwner: true,
      requestId: randomUUID(),
      issuedAt: T0,
      statementId: randomBytes(16).toString('base64url'),
      payloadSha256: createHash('sha256').update(payload).digest('hex'),
    };
    const request: VerifiedPeerRequest = { sessionId: 'tunnel-session-1', receivedAt: T0, answerBy: T0 + 5_000, statement, payload };

    const encoded = await createReceiver(deps)(request);
    expect(encoded.status).toBe(200);
    expect(JSON.parse(Buffer.from(encoded.body).toString('utf8'))).toMatchObject({
      outcome: 'refused',
      reason: 'not-addressable',
      detail: RETIRED_MACHINE_MANAGER_KIND_DETAIL,
    });
    expect(lookups).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mailbox').get()).toEqual({ n: 0 });
    db.close();
  });
});
