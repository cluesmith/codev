/**
 * Spec 2388, phase 3: the account's coordinator question in this Tower's own Attention report.
 *
 * `coordinatorQuestion` is built from `coordinatorView`, the function behind `GET /api/peer/coordinator`
 * and the reminder, on a temporary database seeded with the real schema: it is set exactly while the
 * reminder shows (scenario 7), carries the switch's state, and is laid over a report by
 * `withCoordinatorQuestion`. A peer's `decisions` read never carries it, even from a source that did
 * (scenario 8): the projection keeps only its own fields. The route itself, through Tower's real
 * dispatch, is in `peer-routes-wiring.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import type { MachineDecisionsReport, PeerCoordinatorResponse } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { coordinatorQuestion, coordinatorView } from '../peer/consent.js';
import type { GrantWorld } from '../peer/grants.js';
import { buildRead, type PeerReadSources } from '../peer/reads.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import { withCoordinatorQuestion } from '../servers/machine-decisions.js';

const T0 = Date.UTC(2026, 11, 16, 9, 0, 0, 0);
const SELF = '01JSELF0000000000000000AAA';
const HUB = '01JHUB0000000000000000000A';
const REG = `https://cloud.example ${SELF}`;
const NEW_REG = `https://cloud.example 01JSELFNEW00000000000000AA`;
const LIMITS = { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 };
const WORLD: GrantWorld = { registered: [], running: [], architectsOf: () => [] };

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
});

afterEach(() => {
  db.close();
});

/** The listing as Codev Cloud gave it under `fetchedFor`: `hub` online, and who it names as coordinator. */
function listed(coordinator: 'hub' | 'self' | 'none' | 'not-said', fetchedFor = REG): void {
  const roles = coordinator === 'hub' ? { roles: ['coordinator'] } : {};
  const selfRoles = coordinator === 'self' ? ['coordinator'] : coordinator === 'not-said' ? undefined : [];
  store.writeListing(
    db,
    {
      relay: { protocols: [1] },
      limits: LIMITS,
      towers: [{ towerId: HUB, slug: 'hub', online: true, protocols: [1], remoteMessaging: 'on', ...roles }],
      ...(selfRoles === undefined ? {} : { selfRoles }),
      fetchedFor,
    },
    T0,
  );
}

function view(registration: string | null = REG): PeerCoordinatorResponse {
  return coordinatorView(db, WORLD, registration, 'ana-s-mbp');
}

const ASKED = {
  name: 'hub',
  towerId: HUB,
  registration: { serverUrl: 'https://cloud.example', towerId: SELF },
  remoteMessaging: 'off',
} as const;

describe('the coordinator question (coordinatorQuestion), from what this Tower holds', () => {
  it('is asked when a coordinator other than this Tower is named and nobody has answered under the registration held', () => {
    listed('hub');
    expect(coordinatorQuestion(view())).toEqual(ASKED);
  });

  it("carries the switch's state, so the confirming words say a yes turns it on only while it is off", () => {
    listed('hub');
    setSwitch(db, 'on', T0);
    expect(coordinatorQuestion(view())).toEqual({ ...ASKED, remoteMessaging: 'on' });
  });

  it.each([
    ['no coordinator is named', 'none'],
    ['this Tower is the coordinator', 'self'],
    ['the cloud does not say', 'not-said'],
  ] as const)('is not asked when %s', (_name, coordinator) => {
    listed(coordinator);
    expect(view().coordinator.state).toBe(coordinator);
    expect(coordinatorQuestion(view())).toBeNull();
  });

  it('is not asked before this Tower has listed its peers, or without a registration', () => {
    expect(coordinatorQuestion(view())).toBeNull();
    listed('hub');
    expect(coordinatorQuestion(view(null))).toBeNull();
  });

  it.each(['allow', 'deny', 'grant'] as const)("is not asked once a person's answer (%s) is recorded under the registration held", (answer) => {
    listed('hub');
    store.writeCoordinatorAnswer(db, answer, REG, T0 + 1, answer === 'grant' ? 'command' : 'page');
    expect(coordinatorQuestion(view())).toBeNull();
  });

  it('is asked again under a new registration, naming that one', () => {
    listed('hub');
    store.writeCoordinatorAnswer(db, 'deny', REG, T0 + 1, 'cloud');
    expect(coordinatorQuestion(view())).toBeNull();
    listed('hub', NEW_REG);
    expect(coordinatorQuestion(view(NEW_REG))).toEqual({ ...ASKED, registration: { serverUrl: 'https://cloud.example', towerId: '01JSELFNEW00000000000000AA' } });
  });

  it('is set exactly when the reminder shows, in every state above', () => {
    const states: Array<() => PeerCoordinatorResponse> = [
      () => view(),
      () => (listed('none'), view()),
      () => (listed('self'), view()),
      () => (listed('not-said'), view()),
      () => (listed('hub'), view(null)),
      () => (listed('hub'), view()),
      () => (store.writeCoordinatorAnswer(db, 'allow', REG, T0 + 1, 'page'), view()),
      () => (listed('hub', NEW_REG), view(NEW_REG)),
    ];
    const seen = states.map((state) => {
      const shown = state();
      expect(coordinatorQuestion(shown) !== null).toBe(shown.reminder !== null);
      return shown.reminder !== null;
    });
    // Both answers occur, so the agreement above is not vacuous.
    expect(seen).toEqual([false, false, false, false, false, true, false, true]);
  });

  it('refuses a view that shows the reminder without a named coordinator under a registration: a bug, never a question to no one', () => {
    listed('hub');
    const shown = view();
    expect(shown.reminder).not.toBeNull();
    expect(() => coordinatorQuestion({ ...shown, coordinator: { state: 'self' } })).toThrow(/without a coordinator named under a registration \(self\)/);
    expect(() => coordinatorQuestion({ ...shown, registration: null })).toThrow(/without a coordinator named under a registration \(named\)/);
  });
});

/** A report as the plain read builds it: one workspace with an open item. */
function plainReport(): MachineDecisionsReport {
  return {
    generatedAt: new Date(T0).toISOString(),
    decisionsApi: 1,
    workspaces: [
      {
        path: '/w/codev',
        name: 'codev',
        hasFile: true,
        filePath: 'codev/state/pending-decisions.md',
        open: {
          path: 'codev/state/pending-decisions.md',
          version: 'v1',
          items: [
            {
              id: 'codev-1',
              stamp: null,
              question: 'Ship it?',
              bodyMarkdown: '',
              options: [],
              currentRuling: '',
              qa: [],
              fingerprint: 'f1',
              problems: [],
              writable: true,
            },
          ],
          problems: [],
        },
        reason: null,
      },
    ],
  };
}

describe('the question laid over the report (withCoordinatorQuestion)', () => {
  it('adds the question, or null, and changes nothing else', () => {
    const report = plainReport();
    expect(withCoordinatorQuestion(report, { question: ASKED, unknown: null })).toEqual({ ...report, coordinatorQuestion: ASKED, coordinatorQuestionUnknown: null });
    expect(withCoordinatorQuestion(report, { question: null, unknown: null })).toEqual({ ...report, coordinatorQuestion: null, coordinatorQuestionUnknown: null });
    expect(report).not.toHaveProperty('coordinatorQuestion');
  });

  it('when the question could not be told, says why and keeps every item', () => {
    const report = plainReport();
    const unknown = { file: '/home/ana/.agent-farm/cloud-config.json', reason: 'it contains invalid JSON' };
    expect(withCoordinatorQuestion(report, { question: null, unknown })).toEqual({ ...report, coordinatorQuestion: null, coordinatorQuestionUnknown: unknown });
  });
});

describe("a peer's decisions read of this Tower (scenario 8)", () => {
  it('carries no coordinator question, even from a source whose report had one: the projection keeps its own fields', async () => {
    const asked: string[] = [];
    const sources: PeerReadSources = {
      machine: async () => {
        throw new Error('not read');
      },
      agents: async () => {
        throw new Error('not read');
      },
      decisions: async () => (asked.push('decisions'), withCoordinatorQuestion(plainReport(), { question: ASKED, unknown: null })),
      workspaceNamed: () => null,
    };
    const read = await buildRead(sources, 'decisions', null);
    expect(asked).toEqual(['decisions']);
    expect(read.read).toBe('decisions');
    const text = JSON.stringify(read);
    expect(text).toContain('codev-1');
    expect(text).not.toContain('coordinatorQuestion');
    expect(text).not.toContain(HUB);
    expect(text).not.toContain('cloud.example');
  });
});
