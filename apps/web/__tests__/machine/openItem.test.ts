/**
 * Spec 2296: an item a notification led to, in the Attention list: its row, or the line that says why there is
 * none.
 */
import { describe, expect, it } from 'vitest';
import { buildDecisionsList } from '../../src/machine/decisionsList.js';
import { findOpenItem } from '../../src/machine/openItem.js';
import { agentsReport, decisionsReport, decisionsWorkspace, HOUR, item, NOW, request, requestsOf, stuckTerminal, trackedOf, workspace } from './fixtures.js';

const REQUEST = 'request.1a2b3c4d';
const SHOP = '/Users/dev/shop';

function find(asked: { workspace?: string; item: string }, report: ReturnType<typeof decisionsReport>, agents: ReturnType<typeof agentsReport> | null = null) {
  return findOpenItem({ workspace: SHOP, ...asked }, report, buildDecisionsList(report, NOW), agents);
}

describe('Spec 2296: findOpenItem', () => {
  it('an item and a request by their rows, each in its own workspace', () => {
    const report = decisionsReport([
      decisionsWorkspace('books', [item('main-1')]),
      decisionsWorkspace('shop', [item('main-1'), item('main-2')], { requests: requestsOf('shop', [request(REQUEST, 'Print the cover', HOUR)]) }),
    ]);
    expect(find({ item: 'main-1' }, report)).toEqual({ kind: 'row', key: `decision:${JSON.stringify([SHOP, 'main-1', 0])}` });
    expect(find({ item: 'main-1', workspace: '/Users/dev/books' }, report)).toEqual({ kind: 'row', key: `decision:${JSON.stringify(['/Users/dev/books', 'main-1', 0])}` });
    expect(find({ item: REQUEST }, report)).toEqual({ kind: 'row', key: `request:${JSON.stringify([SHOP, REQUEST])}` });
  });

  it('a request set aside in Tracking by its row there (Spec 2299)', () => {
    const report = decisionsReport([
      decisionsWorkspace('shop', [item('main-1')], { requests: trackedOf('shop', [], [request(REQUEST, 'Print the cover', HOUR, true)]) }),
    ]);
    expect(find({ item: REQUEST }, report)).toEqual({ kind: 'row', key: `tracked:${JSON.stringify([SHOP, REQUEST])}` });
  });

  it('a stuck terminal by its card in the Stuck group; one that cleared says so, by its name (Spec 2294)', () => {
    const stuck = stuckTerminal('spir-44', HOUR, { id: 'stuck.builder.spir-44', kind: 'builder' });
    const report = decisionsReport([decisionsWorkspace('shop', [item('main-1')], { stuck: [stuck] })]);
    expect(find({ item: 'stuck.builder.spir-44' }, report)).toEqual({ kind: 'row', key: `stuck:${JSON.stringify([SHOP, 'stuck.builder.spir-44'])}` });
    const cleared = decisionsReport([decisionsWorkspace('shop', [item('main-1')], { stuck: [] })]);
    expect(find({ item: 'stuck.builder.spir-44' }, cleared)).toEqual({ kind: 'gone', text: 'builder spir-44 in shop is no longer stuck.' });
    // Its file is not what says it is stuck.
    const unreadable = decisionsReport([decisionsWorkspace('shop', [], { open: null, reason: 'EACCES', stuck: [] })]);
    expect(find({ item: 'stuck.builder.spir-44' }, unreadable)).toEqual({ kind: 'gone', text: 'builder spir-44 in shop is no longer stuck.' });
    const unasked = decisionsReport([decisionsWorkspace('shop', [item('main-1')])]);
    expect(find({ item: 'stuck.builder.spir-44' }, unasked)).toEqual({ kind: 'unreadable', text: 'Whether builder spir-44 in shop is still stuck cannot be read now.' });
  });

  it('an id written twice: the first that is still listed, whatever the list\'s order', () => {
    const older = { raw: 't', instant: new Date(NOW - 9 * HOUR).toISOString() };
    const twice = decisionsReport([decisionsWorkspace('shop', [item('main-1'), item('main-1', { stamp: older })])]);
    expect(find({ item: 'main-1' }, twice)).toEqual({ kind: 'row', key: `decision:${JSON.stringify([SHOP, 'main-1', 0])}` });
    const ruled = decisionsReport([decisionsWorkspace('shop', [item('main-1', { currentRuling: 'approve' }), item('main-1')])]);
    expect(find({ item: 'main-1' }, ruled)).toEqual({ kind: 'row', key: `decision:${JSON.stringify([SHOP, 'main-1', 1])}` });
  });

  it('gone: closed, ruled, in a workspace whose file is gone, and a request that ended', () => {
    const gone = { kind: 'gone', text: 'main-120 is no longer open.' };
    expect(find({ item: 'main-120' }, decisionsReport([decisionsWorkspace('shop', [item('main-1')])]))).toEqual(gone);
    expect(find({ item: 'main-120' }, decisionsReport([decisionsWorkspace('shop', [item('main-120', { currentRuling: 'approve' })])]))).toEqual(gone);
    expect(find({ item: 'main-120' }, decisionsReport([decisionsWorkspace('shop', [], { hasFile: false, open: null })]))).toEqual(gone);
    // A request is not in the file, so a file that cannot be read says nothing against it.
    const unreadable = decisionsWorkspace('shop', [], { open: null, reason: 'EACCES', requests: requestsOf('shop', []) });
    expect(find({ item: REQUEST }, decisionsReport([unreadable]))).toEqual({ kind: 'gone', text: "shop's request is no longer open." });
  });

  it('what could not be read is never said to be closed', () => {
    for (const hasFile of [true, null]) {
      const report = decisionsReport([decisionsWorkspace('shop', [], { hasFile, open: null, reason: 'EACCES' })]);
      expect(find({ item: 'main-120' }, report)).toEqual({ kind: 'unreadable', text: 'Whether main-120 is still open cannot be read now.' });
    }
    expect(find({ item: REQUEST }, decisionsReport([decisionsWorkspace('shop', [])]))).toEqual({ kind: 'unreadable', text: "Whether shop's request is still open cannot be read now." });
  });

  it('stopped: by the name the agents read has, or the last part of its path, also on Windows', () => {
    const report = decisionsReport([decisionsWorkspace('books', [item('main-1')])]);
    expect(find({ item: 'main-1' }, report, agentsReport([workspace('shop', { name: 'Shop', running: false })]))).toEqual({ kind: 'stopped', text: 'Shop is not running.' });
    expect(find({ item: 'main-1' }, report)).toEqual({ kind: 'stopped', text: 'shop is not running.' });
    expect(find({ item: 'main-1', workspace: 'C:\\work\\shop' }, report)).toEqual({ kind: 'stopped', text: 'shop is not running.' });
  });
});
