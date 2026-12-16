/**
 * Compile-time guard for the stuck-terminal contract (Spec 2294).
 *
 * Never executed or shipped; checked by `check-types:tests` (see
 * canvas-command.type-test.ts for why it lives outside `src/`).
 */

import {
  isStuckId,
  STUCK_ID_PREFIX,
  type DecisionsDocument,
  type MachineDecisionsReport,
  type MachineDecisionsWorkspace,
  type OverviewData,
  type StuckCause,
  type StuckTerminal,
} from '../src/index.js';

const atDialog: StuckTerminal = {
  id: 'stuck.builder.spir-1',
  kind: 'builder',
  agent: 'spir-1',
  cause: 'screen',
  since: '2026-01-01T00:00:00.000Z',
  why: 'Waiting at a dialog.',
  action: 'Answer it in its terminal.',
  heldMessages: 0,
  tabId: 'spir-1',
  terminalId: 't-1',
  harness: 'claude',
};

// A terminal with no session, on no workspace's page, whose harness Tower cannot name.
const nothingToOpen: StuckTerminal = { ...atDialog, tabId: null, terminalId: null, harness: null };

// `cause` is an open set: a newer Tower's cause still type-checks in an older reader.
const known: StuckCause[] = ['screen', 'no-input-box', 'asks', 'messages-held'];
const later: StuckTerminal = { ...atDialog, cause: 'a-cause-added-later' };

// @ts-expect-error every field is required, so a record always says why
const wordless: StuckTerminal = { ...atDialog, why: undefined };

// @ts-expect-error `kind` is a closed set
const otherKind: StuckTerminal = { ...atDialog, kind: 'robot' };

const ids: boolean[] = [isStuckId(atDialog.id), `${STUCK_ID_PREFIX}manager` === 'stuck.manager'];

// Each read without its field, as an older Tower answers it, still type-checks: absent is not "none".
declare const document: Omit<DecisionsDocument, 'stuck'>;
declare const overview: Omit<OverviewData, 'stuck'>;
declare const workspace: Omit<MachineDecisionsWorkspace, 'stuck'>;
// The report without the coordinator question too, as a Tower older than Spec 2388 answers it.
declare const report: Omit<MachineDecisionsReport, 'machineManagerStuck' | 'coordinatorQuestion'>;
const fromOlderTower: [DecisionsDocument, OverviewData, MachineDecisionsWorkspace, MachineDecisionsReport] = [
  document, overview, workspace, report,
];

// A workspace's records are beside its open section, which has none of its own.
// @ts-expect-error `open` omits `stuck`
type InOpen = NonNullable<MachineDecisionsWorkspace['open']>['stuck'];

export { nothingToOpen, known, later, wordless, otherKind, ids, fromOlderTower, type InOpen };
