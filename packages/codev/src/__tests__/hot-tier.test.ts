/**
 * Spec 987 — Hot/cold governance docs.
 * Phase 1: the always-on HOT tier files (arch-critical.md, lessons-critical.md)
 * exist at every placement location and stay within the hard cap.
 *
 * The cap is the load-bearing mechanism: always-on injection is only affordable
 * because each hot file is tiny. This test fails loudly if a hot file grows past
 * the cap (the displacement discipline must demote to the cold doc instead).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  HOT_CAP_LINES,
  HOT_CAP_ENTRIES,
  HOT_CAP_MAP_TOPICS,
  bulletsUnder,
  topLevelHeadings,
  mapTopics,
  sectionsNamedBy,
} from '../lib/governance-bootstrap.js';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');

const HOT_FILES = ['arch-critical.md', 'lessons-critical.md'] as const;

// Placement (verified against the four-tier resolver + scaffold sources):
//  - codev/resources       : this repo's tier-2 instance (real curated content)
//  - codev-skeleton/templates : copy source for init/adopt/update
//  - codev-skeleton/resources : runtime tier-4 fallback (resolveCodevFile)
//  - codev/templates       : instance template mirror
const PLACEMENTS = [
  'codev/resources',
  'codev-skeleton/templates',
  'codev-skeleton/resources',
  'codev/templates',
] as const;

// Real curated content lives in the instance; the skeleton/template copies are
// generic starters with placeholders, so structural asserts apply only here.
const REAL_DIR = 'codev/resources';

// The cap and map rules are shared with the bootstrap validator (Spec 1797), so this test
// and `codev bootstrap-docs` enforce one definition. The raw line count below (comments
// included) is this test's stricter policy for the shipped placements.
const CAP_LINES = HOT_CAP_LINES;
const CAP_FACTS = HOT_CAP_ENTRIES;
const CAP_MAP_TOPICS = HOT_CAP_MAP_TOPICS;

function read(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf-8');
}

// Match `wc -l` semantics: count newline characters.
function lineCount(content: string): number {
  return (content.match(/\n/g) ?? []).length;
}

// Which cold doc each real hot file maps.
const COLD_DOC: Record<string, string> = {
  'arch-critical.md': 'codev/resources/arch.md',
  'lessons-critical.md': 'codev/resources/lessons-learned.md',
};

describe('Spec 987 — hot tier placement and cap', () => {
  it('every hot file exists at all four placement locations and is non-empty', () => {
    for (const dir of PLACEMENTS) {
      for (const file of HOT_FILES) {
        const rel = `${dir}/${file}`;
        expect(fs.existsSync(path.join(repoRoot, rel)), `${rel} should exist`).toBe(true);
        expect(read(rel).trim().length, `${rel} should be non-empty`).toBeGreaterThan(0);
      }
    }
  });

  it('every placed hot file is within the line cap', () => {
    for (const dir of PLACEMENTS) {
      for (const file of HOT_FILES) {
        const rel = `${dir}/${file}`;
        expect(lineCount(read(rel)), `${rel} exceeds ${CAP_LINES}-line cap`).toBeLessThanOrEqual(
          CAP_LINES
        );
      }
    }
  });

  it('the real instance hot files have capped facts and a capped cold-doc map', () => {
    for (const file of HOT_FILES) {
      const rel = `${REAL_DIR}/${file}`;
      const content = read(rel);

      const facts = bulletsUnder(content, 'Critical').length;
      expect(facts, `${rel}: facts present`).toBeGreaterThan(0);
      expect(facts, `${rel}: facts exceed cap`).toBeLessThanOrEqual(CAP_FACTS);

      const mapEntries = bulletsUnder(content, 'Map').length;
      expect(mapEntries, `${rel}: cold-doc map present`).toBeGreaterThan(0);
      expect(mapEntries, `${rel}: map exceeds cap`).toBeLessThanOrEqual(CAP_MAP_TOPICS);

      // The map must point at its sibling cold doc with "consult when" guidance.
      expect(content).toMatch(/## Map of (arch|lessons-learned)\.md \(consult when/);
    }
  });

  it('every map topic in the real hot files names a real top-level section of its cold doc', () => {
    // Accuracy (not completeness): the map is bounded/curated by design, so it need not
    // list every cold-doc section — but every topic it DOES list must be a real one.
    for (const file of HOT_FILES) {
      const hot = read(`${REAL_DIR}/${file}`);
      const headings = topLevelHeadings(read(COLD_DOC[file]));
      const topics = mapTopics(hot);
      expect(topics.length, `${file}: map should have topics`).toBeGreaterThan(0);
      for (const topic of topics) {
        expect(
          sectionsNamedBy(topic, headings).length === 1,
          `${file}: map topic "${topic}" must name exactly one top-level section of ${COLD_DOC[file]}`
        ).toBe(true);
      }
    }
  });

  it('keeps the cold reference docs (not retired)', () => {
    for (const cold of ['codev/resources/arch.md', 'codev/resources/lessons-learned.md']) {
      expect(fs.existsSync(path.join(repoRoot, cold)), `${cold} must still exist`).toBe(true);
    }
  });
});

// #2238: an always-on lesson handed over without the work it came from gets followed where it is
// wrong or out of scope. Each hot lesson names its source, and the file says when to open it.
describe('#2238 — hot lessons name their source', () => {
  // The hot file's lessons carry no went-wrong/right marker, so its rule leaves that reason out
  // (it would fire on every lesson); the cold file's guidance and the skill, where the marker
  // exists, keep it as a fourth reason.
  const SOURCE_RULE =
    'Each lesson names the project it came from. Open that project\'s review (`codev/reviews/<id>-*.md`; for a `#<n>` tag, the issue and its PR) when a lesson lacks the detail to act on, conflicts with another lesson, or the step it told you to take has just failed.';
  const WENT_WRONG_REASON = 'came from something that went wrong';
  // `[From 0009]`, `[From #220]`, `[From 0009/1473]`, or a named source: `[From: codev]`, `[From: unrecorded]`.
  const SOURCE_TAG = /^- \[From(?: (#?\d+(?:\/#?\d+)*)|: [^\]]+)\] \S/;

  it('every lesson in the real hot file starts with a source tag', () => {
    const lessons = bulletsUnder(read(`${REAL_DIR}/lessons-critical.md`), 'Critical');
    expect(lessons.length).toBeGreaterThan(0);
    for (const lesson of lessons) expect(lesson, 'lesson without a source tag').toMatch(SOURCE_TAG);
  });

  it('every project a real hot lesson names has exactly one review to open', () => {
    const reviews = fs.readdirSync(path.join(repoRoot, 'codev/reviews'));
    const lessons = bulletsUnder(read(`${REAL_DIR}/lessons-critical.md`), 'Critical');
    const ids = lessons.flatMap(lesson => (lesson.match(SOURCE_TAG)?.[1] ?? '').split('/'))
      .filter(id => /^\d+$/.test(id));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      expect(reviews.filter(name => name.startsWith(`${id}-`)), `review for [From ${id}]`).toHaveLength(1);
    }
  });

  it('the real hot file and every placed starter carry the rule for when to open a source, above the lessons', () => {
    for (const dir of PLACEMENTS) {
      const lines = read(`${dir}/lessons-critical.md`).split(/\r?\n/);
      const rule = lines.indexOf(SOURCE_RULE);
      expect(rule, `${dir}/lessons-critical.md: rule line`).toBeGreaterThan(-1);
      expect(rule, `${dir}/lessons-critical.md: rule above the lessons`).toBeLessThan(
        lines.findIndex(line => line.startsWith('## Critical lessons')),
      );
    }
  });

  it('the starter seeds its universal lessons with a source tag', () => {
    for (const dir of PLACEMENTS.filter(placement => placement !== REAL_DIR)) {
      const seeded = bulletsUnder(read(`${dir}/lessons-critical.md`), 'Critical').filter(line => !line.startsWith('- <'));
      expect(seeded.length, `${dir}: seeded lessons`).toBeGreaterThan(0);
      for (const lesson of seeded) expect(lesson).toMatch(/^- \[From: codev\] /);
    }
  });

  it('the update-arch-docs skill quotes the same rule line the hot file carries', () => {
    const skill = read('codev-skeleton/.claude/skills/update-arch-docs/SKILL.md');
    expect(skill).toContain(SOURCE_RULE);
    expect(skill).toContain('## Lesson format: source, scope, outcome');
  });

  it('keeps the went-wrong reason where the marker exists, and only there', () => {
    for (const dir of PLACEMENTS) {
      expect(read(`${dir}/lessons-critical.md`), `${dir}/lessons-critical.md`).not.toContain(WENT_WRONG_REASON);
    }
    for (const template of ['codev-skeleton/templates/lessons-learned.md', 'codev/templates/lessons-learned.md']) {
      expect(read(template), template).toContain(`conflicts with another lesson, ${WENT_WRONG_REASON}, or the step`);
    }
    expect(read('codev-skeleton/.claude/skills/update-arch-docs/SKILL.md')).toContain(
      'Where a lesson carries the `(went wrong)` marker, that is a fourth reason to open its source.',
    );
  });
});
