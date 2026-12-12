/**
 * Regression guards for cluesmith/codev#2237 — five drifted passages from the 2026-12-12
 * prompt audit.
 *
 * Each old passage must be gone from every agent-facing surface (both framework trees, the
 * root CLAUDE.md/AGENTS.md, the hot arch file) and its replacement present in every copy.
 * History (specs, plans, reviews, state threads, the versioned template fixtures) is not
 * scanned: it records what was true when written.
 *
 * The `afx send` hot fact lost its gate internals; nothing may be lost, only moved, so the
 * cold arch.md is checked for each detail the hot fact used to carry.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf-8').replace(/\r\n/g, '\n');

const ROOTS = [
  'codev-skeleton',
  'codev/templates',
  'codev/roles',
  'codev/consult-types',
  'codev/protocols',
  'codev/resources/arch-critical.md',
  'CLAUDE.md',
  'AGENTS.md',
];

function markdownUnder(rel: string): string[] {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return [rel];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    const child = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) return markdownUnder(child);
    return entry.name.endsWith('.md') ? [child] : [];
  });
}

const FILES = [...new Set(ROOTS.flatMap(markdownUnder))];

const HOT_FACT =
  '- `afx send` is inbox-first (Spec 1313): persist to global.db first, then deliver only onto a render-gate-verified empty prompt. Any new message writer routes through the inbox+gate — never write a PTY directly, never force-inject. Response: `delivered` | `held`+reason. Every message writer also takes the per-terminal `submitToSession` lock; lock order is per-agent → per-terminal, never the reverse. Only a human typing at the line holds a message; how the gate decides that is in arch.md (Agent Farm Internals) — read it before changing the gate.';

describe('issue #2237 — no old passage left on an agent-facing surface', () => {
  it('scans a non-trivial set of files', () => {
    expect(FILES.length).toBeGreaterThan(50);
  });

  it.each([
    ['the Quick Start list', 'Create exactly THREE documents per feature'],
    ['the #2167 pointer in the roles', 'its full form is #2167'],
    ['the integration review "verify manually" line', 'Tests passing does NOT mean UX requirements are met'],
    ['the old consultation sentence', 'Consult after writing implementation code and after writing tests'],
  ])('%s', (_what, old) => {
    expect(FILES.filter((f) => read(f).includes(old))).toEqual([]);
  });
});

describe('issue #2237 — each replacement is in every copy', () => {
  it.each(['codev-skeleton/templates', 'codev/templates'])('%s: CLAUDE.md and AGENTS.md carry no Quick Start', (dir) => {
    for (const doc of ['CLAUDE.md', 'AGENTS.md']) {
      expect(read(`${dir}/${doc}`), `${dir}/${doc}`).not.toMatch(/^## Quick Start$/m);
    }
  });

  it.each(['codev-skeleton', 'codev'])('%s/roles: the follow-on rule keeps its heading, without the pointer', (tree) => {
    for (const role of ['builder', 'architect']) {
      expect(read(`${tree}/roles/${role}.md`)).toContain('**A follow-on PR in a finished project.** A gate\ndecides the PR it was requested for.');
    }
  });

  it.each(['codev-skeleton', 'codev'])('%s/consult-types/integration-review.md says what a read-only reviewer can do', (tree) => {
    expect(read(`${tree}/consult-types/integration-review.md`)).toContain(
      '- Passing tests do not show a UX requirement is met. Trace the path the user takes through the code, and say what you could not confirm by reading.',
    );
  });

  it('the root CLAUDE.md says where consultation runs, and AGENTS.md is still its byte-identical twin', () => {
    expect(read('CLAUDE.md')).toContain(
      'A protocol says where its consultations run (SPIR and ASPIR: the spec, the plan and the PR). Outside a protocol, consult before presenting implementation work.',
    );
    expect(fs.readFileSync(path.join(repoRoot, 'AGENTS.md'))).toEqual(fs.readFileSync(path.join(repoRoot, 'CLAUDE.md')));
  });
});

describe('issue #2237 — the message gate moved from the hot file to arch.md, nothing lost', () => {
  it('arch-critical.md carries the rule, not the mechanism', () => {
    const hot = read('codev/resources/arch-critical.md');
    expect(hot.split('\n').filter((l) => l.startsWith('- `afx send`'))).toEqual([HOT_FACT]);
    for (const internal of ['queuesInputMidTurn', 'composer-redraw', 'inputSeq', 'recent-input', 'terminal-replies']) {
      expect(hot, internal).not.toContain(internal);
    }
  });

  it.each([
    'GateProfile.queuesInputMidTurn',
    'busy:composer-redraw',
    '#1573 whole-screen settle',
    '`inputSeq`',
    'INPUT_SETTLE_BEFORE_WRITE_MS = 300',
    'A write either input guard stops is held as `busy:recent-input`.',
    'the input half above is untouched',
    '`terminal-replies.ts`',
    'DA/DSR/CPR',
    'signal-only',
    '**Lock order is always per-agent → per-terminal, never the reverse**',
    '(Issue #1365)',
    '(Issue #1473)',
    'Issue #1664',
    'agy is set by OWNER RULING',
  ])('arch.md carries %s', (detail) => {
    expect(read('codev/resources/arch.md')).toContain(detail);
  });

  it('the pointer lands: Agent Farm Internals sends a reader to the message-delivery section', () => {
    const arch = read('codev/resources/arch.md');
    const start = arch.indexOf('\n## Agent Farm Internals\n');
    const end = arch.indexOf('\n## ', start + 1);
    expect(start).toBeGreaterThan(-1);
    expect(arch.slice(start, end)).toContain('](#7-message-delivery-afx-send--inbox-first-spec-1313)');
    expect(arch).toContain('\n### 7. Message Delivery (`afx send`) — Inbox-First (Spec 1313)\n');
  });
});
