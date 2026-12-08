/**
 * Issue #2061: the words of the Workspaces tab's Add and Stop. The confirmation from a row's own counts
 * (a zero part left out), and the states a stop can end in other than seen: refused by Tower, still
 * running on the next read, and that read failing.
 */
import { describe, it, expect } from 'vitest';
import type { ReadSnapshot } from '../../src/machine/machineReads.js';
import type { MachineAgentsReport } from '@cluesmith/codev-types';
import {
  ADOPTED_TEXT,
  STOP_NOT_SEEN_TEXT,
  addRefusedText,
  stopQuestion,
  stopRefusedText,
  stopSeenProblem,
  stopUnreadText,
} from '../../src/machine/machineActions.js';
import { buildMachineTree } from '../../src/machine/machineTree.js';
import { agentsReport, architect, builder, NOW, workspace } from './fixtures.js';

describe('the confirmation a Stop asks', () => {
  it.each([
    [2, 3, 'Stop alpha? Its 2 architects and 3 builders stop.'],
    [1, 1, 'Stop alpha? Its 1 architect and 1 builder stop.'],
    [1, 0, 'Stop alpha? Its 1 architect stops.'],
    [3, 0, 'Stop alpha? Its 3 architects stop.'],
    [0, 1, 'Stop alpha? Its 1 builder stops.'],
    [0, 2, 'Stop alpha? Its 2 builders stop.'],
    [0, 0, 'Stop alpha?'],
  ])('%i architects and %i builders: %s', (architects, builders, text) => {
    expect(stopQuestion('alpha', architects, builders)).toBe(text);
  });

  it("counts what the row's summary counts: live architects, and every builder, finished ones too", () => {
    const tree = buildMachineTree({
      agents: agentsReport([
        workspace('alpha', {
          architects: [architect('main'), architect('review')],
          builders: [builder('air-1'), builder('bugfix-2', { protocolPhase: 'verified', phase: 'verified' }), builder('pir-3', { spawnedByArchitect: 'ide' })],
        }),
      ]),
      openDecisions: new Map(),
      now: NOW,
    });
    const [alpha] = tree.running;
    expect(alpha.summary).toBe('2 architects · 3 builders');
    expect(stopQuestion(alpha.name, alpha.architectCount, alpha.builderCount)).toBe('Stop alpha? Its 2 architects and 3 builders stop.');
  });
});

describe('how a stop Tower answered is judged', () => {
  const PATH = '/Users/dev/alpha';
  const read = (running: boolean): ReadSnapshot<MachineAgentsReport> => ({
    data: agentsReport([workspace('alpha', { running }), workspace('beta')]),
    readAt: NOW,
    failure: null,
  });

  it('is seen when the read shows the workspace, by its key, not running', () => {
    expect(stopSeenProblem(read(false), PATH)).toBeNull();
    // Another workspace still running is not this one.
    expect(stopSeenProblem(read(false), '/Users/dev/beta')).toBe(STOP_NOT_SEEN_TEXT);
  });

  it('says so when the read still shows it running', () => {
    expect(stopSeenProblem(read(true), PATH)).toBe('Tower answered the stop, but the next read still shows it running.');
  });

  it('says the read failed, never taking the last good data for an answer', () => {
    const failed: ReadSnapshot<MachineAgentsReport> = { ...read(false), failure: { kind: 'unreachable', reason: 'Tower did not answer within 10 s', at: NOW } };
    expect(stopSeenProblem(failed, PATH)).toBe('Tower answered the stop, but the next read failed, so it is not seen stopped: Tower did not answer within 10 s');
    expect(stopSeenProblem({ data: null, readAt: null, failure: null }, PATH)).toBe(stopUnreadText('no read has answered'));
  });

  it("words Tower's refusals of a stop and of an add", () => {
    expect(stopRefusedText('Tower is still starting up. Try again shortly.')).toBe('Could not stop it: Tower is still starting up. Try again shortly.');
    expect(addRefusedText('Path does not exist: /nowhere')).toBe('Could not add it: Path does not exist: /nowhere');
    expect(ADOPTED_TEXT).toBe("Adopted: Codev's files were added to it.");
  });
});
