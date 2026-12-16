/**
 * Issue #2416: a report that work started names what exists.
 *
 * An architect that starts work on a person's ask tells them the issue it filed, as a link, and the
 * builder it started on it, or plainly why one of the two has not happened: "started" can mean a
 * thought, a filed issue or a running builder, and the person cannot tell which without asking
 * again. The architect role says so in both trees, with the same text; the decision protocol's
 * answer to a request (both trees) agrees; the Machine Manager, which passes an ask on and reports
 * back, says the same in its own terms. The guidance is judgment-shaped: no numeric limit, no
 * "never" or "always".
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
/** A doc's text, its whitespace folded to single spaces (a Windows checkout's line endings are CRLF). */
const read = (rel: string): string => fs.readFileSync(path.join(repoRoot, rel), 'utf-8').replace(/\s+/g, ' ');

/** The paragraph of the doc at `rel` that begins with `lead`, up to the next blank line. */
function paragraph(rel: string, lead: string): string {
  const text = fs.readFileSync(path.join(repoRoot, rel), 'utf-8').replaceAll('\r\n', '\n');
  const start = text.indexOf(lead);
  expect(start, `${rel} has no paragraph beginning "${lead}"`).toBeGreaterThanOrEqual(0);
  const end = text.indexOf('\n\n', start);
  return text.slice(start, end === -1 ? undefined : end).replace(/\s+/g, ' ');
}

const ARCHITECT_LEAD = '**Tell the person what exists, not that it started.**';
const ARCHITECT_ROLES = ['codev/roles/architect.md', 'codev-skeleton/roles/architect.md'];

describe('Issue #2416: the architect role (both trees)', () => {
  it.each(ARCHITECT_ROLES)('%s names the issue as a link and the builder, or why one is missing', (rel) => {
    const passage = paragraph(rel, ARCHITECT_LEAD);
    expect(passage).toContain('the issue you filed, as a link they can open rather than a bare number');
    expect(passage).toContain('the builder you started on it, by its id');
    expect(passage).toContain('When one of the two has not happened');
    expect(passage).toContain('the spawn was refused or waits on something');
    expect(passage).toContain('say that plainly, with the reason');
  });

  it.each(ARCHITECT_ROLES)('%s gives the reason and keeps a short answer light', (rel) => {
    const passage = paragraph(rel, ARCHITECT_LEAD);
    expect(passage).toContain('"Started" can mean a thought, a filed issue or a running builder');
    expect(passage).toContain('the person cannot tell which without asking again');
    expect(passage).toContain('A short answer to a question, or work that needs no issue, is no heavier for this');
  });

  it.each(ARCHITECT_ROLES)('%s puts it in Spawning, the section that owns starting a builder', (rel) => {
    const text = read(rel);
    const spawning = text.indexOf('## Spawning');
    expect(spawning).toBeGreaterThanOrEqual(0);
    const passage = text.indexOf(ARCHITECT_LEAD);
    expect(passage).toBeGreaterThan(spawning);
    expect(passage).toBeLessThan(text.indexOf('## Gates', spawning));
  });

  it('carries the same passage in both trees', () => {
    const [ours, shipped] = ARCHITECT_ROLES.map((rel) => paragraph(rel, ARCHITECT_LEAD));
    expect(ours).toBe(shipped);
  });
});

describe('Issue #2416: the decision protocol, answering a request (both trees)', () => {
  const PROTOCOLS = ['codev/resources/decision-protocol.md', 'codev-skeleton/resources/decision-protocol.md'];

  it.each(PROTOCOLS)('%s asks an answer that reports work started to name what exists', (rel) => {
    const text = read(rel);
    const start = text.indexOf('### 3f. Requests from the owner');
    expect(start).toBeGreaterThanOrEqual(0);
    const end = text.indexOf('### 3g.', start);
    expect(end).toBeGreaterThan(start);
    expect(text.slice(start, end)).toContain(
      'An answer that reports work started for the request names what exists, as your role says: the issue, '
      + 'as a link the owner can open, and the builder started on it, or plainly why one of them has not happened.',
    );
  });
});

describe("Issue #2416: the Machine Manager's role", () => {
  const MACHINE_MANAGER = 'codev-skeleton/roles/machine-manager.md';
  const LEAD = 'When you report back on work you passed to an architect, name what exists';

  it('names the architect that has the ask, then its issue link and builder', () => {
    const passage = paragraph(MACHINE_MANAGER, LEAD);
    expect(passage).toContain("which architect has the person's words");
    expect(passage).toContain('not that the work is under way');
    expect(passage).toContain('once it answers, the issue it filed, as a link the person can open, and the builder it started on it');
    expect(passage).toContain("when one of the two has not happened, that plainly, with the architect's reason");
    expect(passage).toContain('the person cannot tell which without asking again');
    expect(passage).toContain("When the architect's answer leaves them out, ask it for them.");
  });

  it('sits in the section on passing workspace work to its architect', () => {
    const text = read(MACHINE_MANAGER);
    const section = text.indexOf('## Workspace work goes to its architect');
    expect(section).toBeGreaterThanOrEqual(0);
    const passage = text.indexOf(LEAD);
    expect(passage).toBeGreaterThan(section);
    expect(passage).toBeLessThan(text.indexOf('## Requests the owner tracks', section));
  });
});

describe('Issue #2416: the guidance is judgment, not a limit', () => {
  it.each([
    ...ARCHITECT_ROLES.map((rel) => [rel, ARCHITECT_LEAD]),
    ['codev-skeleton/roles/machine-manager.md', 'When you report back on work you passed to an architect'],
  ])('%s: no number, no "never" or "always"', (rel, lead) => {
    const passage = paragraph(rel, lead);
    expect(passage).not.toMatch(/\d/);
    expect(passage).not.toMatch(/\b(never|always)\b/i);
  });
});
