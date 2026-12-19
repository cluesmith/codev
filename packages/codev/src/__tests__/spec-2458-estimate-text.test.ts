/**
 * Spec 2458, phase 5, in the framework text: what tells a builder to set its estimate.
 *
 * The shared fragment porch ends every phase task with is one file per tree, identical across
 * trees. The builder role, every protocol's spawn prompt and the porch skill (four copies) each
 * name `porch progress`, so a builder is told at spawn, at each phase, and when it looks the
 * command up.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const TREES = ['codev', 'codev-skeleton'] as const;
const SPAWNED = ['air', 'aspir', 'bugfix', 'experiment', 'maintain', 'pir', 'research', 'spike', 'spir'] as const;
const PORCH_SKILLS = [
  '.claude/skills/porch/SKILL.md',
  '.codex/skills/porch/SKILL.md',
  'codev-skeleton/.claude/skills/porch/SKILL.md',
  'codev-skeleton/.codex/skills/porch/SKILL.md',
] as const;

// A Windows checkout may carry CRLF line endings; every assertion here is about the text.
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf-8').replace(/\r\n/g, '\n');

describe('Spec 2458: the estimate instructions in both trees', () => {
  it('protocols/progress-estimate.md is byte-identical in both trees', () => {
    expect(read('codev-skeleton/protocols/progress-estimate.md')).toBe(read('codev/protocols/progress-estimate.md'));
  });

  it('the fragment names the command with the project id porch substitutes', () => {
    const fragment = read('codev/protocols/progress-estimate.md');
    expect(fragment.startsWith('## Your estimate\n')).toBe(true);
    expect(fragment).toContain('`porch progress {{project_id}} <percent>`');
  });

  for (const tree of TREES) {
    it(`${tree}: the builder role says when to set it, before the table of messages`, () => {
      const role = read(`${tree}/roles/builder.md`);
      const section = role.slice(role.indexOf('## Telling the architect things'));
      const line = 'Set your estimate with `porch progress <id> <percent>` when you start each phase and before each\nmessage to your architect';
      expect(section).toContain(line);
      expect(section.indexOf(line)).toBeLessThan(section.indexOf('| When | What |'));
    });

    it.each(SPAWNED)(`${tree}: the %s spawn prompt names it beside afx send architect`, (protocol) => {
      const prompt = read(`${tree}/protocols/${protocol}/builder-prompt.md`);
      const start = prompt.indexOf('## Notifications');
      expect(start).toBeGreaterThan(-1);
      const notifications = prompt.slice(start, prompt.indexOf('\n---\n', start));
      expect(notifications).toContain('`afx send architect "..."`');
      expect(notifications).toContain('Before each, set your estimate: `porch progress {{project_id}} <percent>`.');
    });
  }

  it('every protocol with a spawn prompt is covered, in both trees', () => {
    for (const tree of TREES) {
      const withPrompt = fs
        .readdirSync(path.join(repoRoot, tree, 'protocols'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(repoRoot, tree, 'protocols', entry.name, 'builder-prompt.md')))
        .map((entry) => entry.name)
        .sort();
      expect(withPrompt).toEqual([...SPAWNED]);
    }
  });

  it.each(PORCH_SKILLS)('%s lists porch progress and says when to run it', (skill) => {
    const text = read(skill);
    expect(text).toContain('porch progress [id] <percent>  Record your own estimate of how far along the project is: 0, 10, … 100');
    expect(text).toContain('## Your estimate');
    expect(text).toContain('when it starts each phase and before each message to its architect');
  });
});
