/**
 * Issue #2282: the Machine Manager is a manager, not an individual contributor.
 *
 * Asked about an idea that belonged to one workspace's work, a Machine Manager ran the research
 * itself and returned a long write-up; earlier it had read through that workspace's files to
 * explain its data. Its role already said "You do not do a workspace's work", and that did not
 * stop it: research asked for in conversation did not read as "a workspace's work". The owner
 * asked for the lesson in the role text every Machine Manager is given.
 *
 * These tests assert on meaning, not on wording: each looks for a phrase the guidance cannot lose
 * without losing its point. Rewording the section is fine; dropping the routing, the reason, the
 * exceptions, or bringing back an absolute rule the person cannot lift is what must fail here.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeMachineManagerRole } from '../servers/machine-manager.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SKELETON = path.join(REPO_ROOT, 'codev-skeleton');
const ROLE = path.join(SKELETON, 'roles', 'machine-manager.md');
const HEADING = '## Workspace work goes to its architect';

const roleFile = () => fs.readFileSync(ROLE, 'utf-8');
/** The role's text with LF line endings, which a Windows checkout's file does not have (Issue #2298). */
const role = () => roleFile().replace(/\r\n/g, '\n');

/** One `## ` section of the role, heading included, with its lines joined so phrases can wrap. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`the role has no section "${heading}"`);
  const next = text.indexOf('\n## ', start + heading.length);
  return flat(text.slice(start, next < 0 ? undefined : next));
}

const flat = (text: string) => text.replace(/\s+/g, ' ');

describe('machine-manager.md: workspace work goes to its architect (#2282)', () => {
  const managerSection = () => section(role(), HEADING).toLowerCase();

  it('says the manager is a manager, not an individual contributor, and names its own work', () => {
    const text = managerSection();
    expect(text).toContain('manager, not an individual contributor');
    for (const own of ['tower', 'agents', 'load', 'disk', 'accounts', 'message delivery', "architects' own records"]) {
      expect(text).toContain(own);
    }
  });

  it("routes work in a workspace's subject, asked for in conversation, to its main architect", () => {
    const text = managerSection();
    for (const kind of ['research', 'analysis', 'design', 'data or code']) expect(text).toContain(kind);
    expect(text).toContain('in conversation');
    expect(text).toContain('main architect');
    expect(text).toContain('`<workspace>:architect`');
  });

  it('says how to hand it over: their words, who has it, follow up, report back; no write-up of its own', () => {
    const text = managerSection();
    expect(text).toMatch(/person's words on, as they gave them/);
    expect(text).toContain('which architect has it');
    expect(text).toContain('follow up');
    expect(text).toContain('report back');
    expect(text).toMatch(/do not do the work yourself and hand over a write-up/);
  });

  it('gives the reason, so the manager can judge cases the text does not name', () => {
    const text = managerSection();
    expect(text).toMatch(/your context is for the fleet/);
    expect(text).toMatch(/already holds what you would have to read again/);
    expect(text).toMatch(/twice/);
    expect(text).toMatch(/cases this does not name/);
  });

  it('keeps what is still the manager’s, and asks once when it cannot tell', () => {
    const text = managerSection();
    expect(text).toMatch(/short, direct answer to a question the person asks you/);
    expect(text).toMatch(/what an architect's records already say/);
    expect(text).toMatch(/ask them once/);
  });

  it('is guidance for judgment: the person can lift it, and it carries no "never" and no numeric limit', () => {
    const text = managerSection();
    expect(text).toMatch(/if they ask you to do a piece of the work yourself, do it/);
    expect(text).not.toMatch(/\bnever\b/);
    expect(text).not.toMatch(/\d/);
  });

  it('agrees with the rest of the role: no absolute "do not do" left, and passing on is not a second ask', () => {
    const text = role();
    const doNot = section(text, '## What you do not do');
    // The old flat rule read as absolute, and the person may now ask the manager to do a piece itself.
    expect(doNot).not.toContain("You do not do a workspace's work");
    expect(doNot).toMatch(/A workspace's work is its architect's/);
    expect(doNot).toContain('next section');
    // The next section after "What you do not do" is the new one.
    expect(text.indexOf(HEADING)).toBeGreaterThan(text.indexOf('## What you do not do'));
    expect(text.indexOf(HEADING)).toBeLessThan(text.indexOf('## Ask the person first'));

    const askFirst = section(text, '## Ask the person first');
    expect(askFirst).toMatch(/send a workspace's architect anything that would change its work, other than the person's own request passed on in their words, which is their word already/);
  });

  describe('reaches the manager', () => {
    let root: string;

    beforeAll(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'air-2282-role-'));
    });

    afterAll(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });

    it('the role Tower writes for a launch, with no override, is the skeleton’s and carries the section', () => {
      const mmHome = path.join(root, 'mm-home');
      fs.mkdirSync(mmHome);
      const written = writeMachineManagerRole(mmHome, { homeDir: path.join(root, 'home'), skeletonDir: SKELETON });
      expect(written.content).toBe(roleFile());
      expect(fs.readFileSync(written.file, 'utf-8')).toContain(HEADING);
    });
  });
});
