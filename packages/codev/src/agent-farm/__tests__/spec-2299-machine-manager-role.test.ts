/**
 * Spec 2299: what the Machine Manager's role says of the requests the owner tracks.
 *
 * Like the role's other tests (#2282), these assert on meaning: each looks for a phrase the guidance
 * cannot lose without losing its point. Rewording the section is fine.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeMachineManagerRole } from '../servers/machine-manager.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SKELETON = path.join(REPO_ROOT, 'codev-skeleton');
const HEADING = '## Requests the owner tracks';

/** Every reading of the role here goes through this, so a checkout with Windows line endings reads the same. */
const lines = (text: string) => text.replace(/\r\n/g, '\n');
const onDisk = fs.readFileSync(path.join(SKELETON, 'roles', 'machine-manager.md'), 'utf-8');

/** The role's `## ` sections in order: heading, and its text on one line so phrases can wrap. */
function sections(role: string): Map<string, string> {
  return new Map(role.split(/^(?=## )/m).slice(1).map((part) => [part.slice(0, part.indexOf('\n')), part.replace(/\s+/g, ' ')]));
}

describe.each([
  ['as checked out', lines(onDisk)],
  ['checked out with CRLF', lines(lines(onDisk).replace(/\n/g, '\r\n'))],
])('machine-manager.md, %s: the requests the owner tracks (Spec 2299)', (_how, role) => {
  const tracked = () => sections(role).get(HEADING) ?? '';

  it('comes right after the section on whose work it is, which it leans on', () => {
    const order = [...sections(role).keys()];
    expect(order.indexOf(HEADING)).toBe(order.indexOf('## Workspace work goes to its architect') + 1);
    expect(order[order.indexOf(HEADING) + 1]).toBe('## Ask the person first');
    expect(tracked()).toContain("The work itself stays the workspace's");
  });

  it('gives the reason: the owner has put it out of sight and relies on the manager', () => {
    expect(tracked()).toMatch(/out of their own sight and are relying on you/);
  });

  it("says to follow what comes of it, by the thread, the architect's records and asking; asking needs no word first", () => {
    for (const what of ['an issue', 'a builder', 'a pull request', 'its gate', 'its merge']) expect(tracked()).toContain(what);
    expect(tracked()).toMatch(/reading the thread and the architect's records, and by asking that workspace's architect/);
    expect(tracked()).toMatch(/does not change the architect's work, so it needs no word from the person first/);
    // The section after it asks for the person's word only before what would change that work.
    expect(sections(role).get('## Ask the person first')).toContain('anything that would change its work');
  });

  it('says that nothing wakes it, so it asks for word and looks for itself', () => {
    expect(tracked()).toMatch(/Nothing wakes you/);
    expect(tracked()).toMatch(/ask the architect to send you word/);
    expect(tracked()).toMatch(/look over the list yourself/);
  });

  it("says the list is Tower's, with its command, and that a copy goes stale", () => {
    expect(tracked()).toContain('`afx attention tracked`');
    expect(tracked()).toMatch(/at the first turn of a conversation/);
    expect(tracked()).toMatch(/goes stale when the owner presses Done/);
  });

  it('ends with how the owner is told: through the architect, with a whole answer in the thread', () => {
    const last = tracked().split(' - **').at(-1)!;
    expect(last).toMatch(/^Tell the owner\*\*/);
    expect(last).toMatch(/an answer there is an architect's to give/);
    expect(last).toMatch(/brings the request back to the owner's open list/);
    expect(last).toMatch(/a whole answer, not an addition/);
    expect(tracked()).toMatch(/Stop when the owner presses Done/);
  });

  it('is guidance for judgment: no "never", no number', () => {
    expect(tracked()).not.toBe('');
    expect(tracked()).not.toMatch(/\bnever\b/i);
    expect(tracked()).not.toMatch(/\d/);
  });

  it('lists the two commands it needs', () => {
    const commands = sections(role).get('## Commands') ?? '';
    expect(commands).toContain('`afx attention tracked`');
    expect(commands).toContain('`afx attention show <id> --workspace <name>`');
  });
});

describe('the role Tower writes for a launch (Spec 2299)', () => {
  let root: string;
  beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2299-role-')); });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('carries the section', () => {
    const home = path.join(root, 'manager');
    fs.mkdirSync(home);
    const written = writeMachineManagerRole(home, { homeDir: path.join(root, 'home'), skeletonDir: SKELETON });
    expect(sections(lines(fs.readFileSync(written.file, 'utf-8'))).get(HEADING)).toContain('`afx attention tracked`');
  });
});
