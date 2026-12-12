/**
 * Spec 987 — Phase 5: review-phase producer routing.
 *
 * Guards the dual-tree sweep: every live review prompt/template that drives the
 * "Update Architecture and Lessons Learned Documentation" step must use the hot/cold
 * ROUTING model (point at arch-critical.md / lessons-critical.md), keep the section
 * headers the porch review check greps for, and no longer instruct appending to the
 * cold archive — in BOTH the codev/ instance tree and the codev-skeleton/ tree.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveCodevIncludes } from '../lib/skeleton.js';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');

const ROUTING_FILES = [
  'protocols/spir/prompts/review.md',
  'protocols/aspir/prompts/review.md',
  'protocols/pir/prompts/review.md',
  'protocols/spir/templates/review.md',
  // aspir/templates/ was deleted in #1279 — ASPIR includes SPIR's templates, so
  // there is one copy to keep routed rather than two that can drift apart.
];

const files: string[] = [];
for (const tree of ['codev', 'codev-skeleton']) {
  for (const f of ROUTING_FILES) files.push(`${tree}/${f}`);
}
// Spec 1280 Phase 9 (M6, G4): the dead `codev-skeleton/porch/prompts/` tree was deleted — it was
// the Ralph-SPIR-era prompt set with no runtime consumer (the live resolver loads
// protocols/<p>/prompts/). Its review.md was previously routing-checked here (Spec 987); with the
// tree gone there is nothing to route. The live review prompts/templates above are unaffected.

function read(rel: string): string {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
}

describe('Spec 987 — review prompts/templates route hot vs cold (both trees)', () => {
  it.each(files)('%s routes to the hot files and keeps the porch-check section headers', (rel) => {
    const c = read(rel);
    expect(c, `${rel} should route to arch-critical.md`).toMatch(/arch-critical\.md/);
    expect(c, `${rel} should route to lessons-critical.md`).toMatch(/lessons-critical\.md/);
    // The porch review check greps the produced review file for these headers — keep referencing them.
    expect(c).toContain('## Architecture Updates');
    expect(c).toContain('## Lessons Learned Updates');
  });

  it.each(files)('%s no longer instructs appending to the cold archive', (rel) => {
    expect(read(rel)).not.toContain('add entries to lessons-learned.md');
  });
});

/** The `## Lessons Learned Updates` section of a review prompt, up to the next `## ` heading. */
function lessonsSection(text: string): string {
  const start = text.search(/^## Lessons Learned Updates$/m);
  expect(start, 'has a ## Lessons Learned Updates section').toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const next = rest.search(/^## /m);
  return next === -1 ? rest : rest.slice(0, next);
}

// #2238: a lesson handed over without the work it came from is followed where it is wrong or
// out of scope. Every review prompt with a lessons section asks each new lesson for its source
// tag, when it applies, and whether it came from something that went wrong or right. Checked on
// the prompt as porch renders it (SPIR and ASPIR take SPIR's template through a `{{> }}` include),
// in both trees.
describe('#2238 — review prompts ask each new lesson for its source, scope and outcome', () => {
  // The template is listed itself too: rendering resolves the include to the highest tier, so a
  // skeleton prompt renders this repo's copy and would not see the skeleton template drift.
  const prompts: string[] = [];
  for (const tree of ['codev', 'codev-skeleton']) {
    for (const protocol of ['spir', 'aspir', 'pir']) prompts.push(`${tree}/protocols/${protocol}/prompts/review.md`);
    prompts.push(`${tree}/protocols/spir/templates/review.md`);
  }

  it.each(prompts)('%s', (rel) => {
    const section = lessonsSection(resolveCodevIncludes(read(rel), repoRoot));
    expect(section).toMatch(/\[From [^\]]+\]/);
    expect(section).toContain('Applies when');
    expect(section).toMatch(/does not apply when/i);
    expect(section).toContain('went wrong');
    expect(section).toContain('went right');
  });
});
