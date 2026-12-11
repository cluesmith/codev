/**
 * Spec 2178 (R13): what the shipped docs tell a person to write about profiles is what Codev takes.
 *
 * - Every config example that defines profiles is loaded and resolved by the code a start runs
 *   (R4 a-h, with every program taken as installed), so no doc shows a profile that is refused.
 * - The agy example always carries its `harness.agy` block: without one the start is refused.
 * - No doc gives the global `--architect-cmd` to `afx workspace start` or `add-architect`, which
 *   refuse it (R2).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PERSON_APPROVAL_FLAG, profilesOf, resolveLaunchChoice, validateProfilesLayer } from '../utils/launch-profiles.js';
import { validateCustomHarnessConfig } from '../utils/harness.js';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
/** A doc's text; a Windows checkout's line endings are CRLF. */
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf-8').replaceAll('\r\n', '\n');

const SKILLS = [
  '.claude/skills/afx/SKILL.md',
  '.codex/skills/afx/SKILL.md',
  'codev-skeleton/.claude/skills/afx/SKILL.md',
  'codev-skeleton/.codex/skills/afx/SKILL.md',
];
const COMMAND_DOCS = ['codev/resources/commands/agent-farm.md', 'codev-skeleton/resources/commands/agent-farm.md'];
const ROLES = ['codev/roles/architect.md', 'codev-skeleton/roles/architect.md'];

interface ExampleConfig {
  profiles: Record<string, unknown>;
  harness?: Record<string, unknown>;
}

/** The `json` blocks of a doc that define profiles, parsed. */
function profileExamples(doc: string): ExampleConfig[] {
  return [...read(doc).matchAll(/```json\n([\s\S]*?)```/g)]
    .map((m) => m[1])
    .filter((block) => /"profiles"\s*:/.test(block))
    .map((block) => JSON.parse(block) as ExampleConfig);
}

describe.each([...SKILLS, ...COMMAND_DOCS])('Spec 2178 docs: %s', (doc) => {
  it('shows examples on another harness, another model, another mode, and agy', () => {
    const names = profileExamples(doc).flatMap((example) => Object.keys(example.profiles));
    expect(names).toEqual(expect.arrayContaining(['codex', 'opus', 'plan-only', 'agy']));
  });

  it('shows no profile a start would refuse', () => {
    for (const example of profileExamples(doc)) {
      validateProfilesLayer(example.profiles, doc);
      for (const [name, block] of Object.entries(example.harness ?? {})) validateCustomHarnessConfig(name, block);
      const config = example as Parameters<typeof resolveLaunchChoice>[2];
      for (const profile of profilesOf(config)) {
        for (const role of profile.for) {
          const verdict = resolveLaunchChoice(role, { kind: 'profile', name: profile.name }, config, {
            approved: true,
            findProgram: (program) => program,
          });
          expect(verdict.ok ? null : verdict.message, `${profile.name} as ${role}`).toBeNull();
        }
      }
    }
  });

  it('never shows an agy profile without the harness.agy block that drives it', () => {
    const agy = profileExamples(doc).filter((example) => 'agy' in example.profiles);
    expect(agy.length).toBeGreaterThan(0);
    for (const example of agy) expect(example.harness).toHaveProperty('agy');
  });

  it('warns against a secret in a command and says who may pass the person\'s flag', () => {
    const text = read(doc);
    expect(text).toMatch(/Never put a secret in a command/);
    expect(text).toMatch(/only when the person named that choice/);
  });
});

describe('Spec 2178 docs: the architect role', () => {
  it.each(ROLES)('%s says when to pass the person\'s flag', (role) => {
    const text = read(role).replace(/\s+/g, ' ');
    expect(text).toContain(`Pass \`${PERSON_APPROVAL_FLAG}\` with it, or with a one-off \`--cmd\`, only when the person named that choice.`);
  });

  it('is the same in both trees', () => {
    expect(read(ROLES[0])).toBe(read(ROLES[1]));
  });
});

describe('Spec 2178 docs: --architect-cmd', () => {
  it.each([...SKILLS, ...COMMAND_DOCS, 'INSTALL.md', 'codev/resources/arch.md'])('%s does not give it to a command that refuses it', (doc) => {
    const wrong = read(doc).split('\n').filter((line) => /--architect-cmd/.test(line) && /workspace (start|add-architect)|add-architect/.test(line));
    expect(wrong).toEqual([]);
  });
});
