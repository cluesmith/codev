/**
 * Issue #2057 — builder phase prompts carry a "Check before you ask for review" list.
 *
 * Each list lives in one file per tree (`protocols/pre-review-{spec,plan,implement}.md`) and is
 * delivered into the phase prompts named in the issue's table by a `{{> }}` include, which
 * porch's `loadPromptFile` expands. An include that does not resolve collapses to '' silently,
 * so the decisive check is the RENDERED prompt, not the source file.
 *
 * The lists are the deliverable and must stay the issue's text verbatim, so the expected text
 * is written out here as the oracle. The two trees differ only where the issue allows: in the
 * skeleton, the Windows rule is platform-neutral and the two `codev-skeleton/` mentions read
 * "any mirrored or generated copy".
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildPhasePrompt } from '../prompts.js';
import { getSkeletonDir } from '../../../lib/skeleton.js';
import type { ProjectState, Protocol } from '../types.js';

const { fetchIssue } = vi.hoisted(() => ({ fetchIssue: vi.fn() }));
vi.mock('../../../lib/github.js', () => ({ fetchIssue }));

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..');

const TREES = ['codev', 'codev-skeleton'] as const;
type Tree = (typeof TREES)[number];
type Kind = 'spec' | 'plan' | 'implement';

const HEADING = '## Check before you ask for review';
const INTRO =
  'Reviewers have most often found these gaps at this phase. Check your work against each one '
  + 'before `porch done`. A rule that does not apply needs no note.';

/** The issue's lists, in this repository's wording. */
const RULES: Record<Kind, string[]> = {
  spec: [
    '1. **Edges are defined.** Every behaviour the spec names says what happens on failure, when the other side is offline or unreachable, after a restart or reload, when two happen at once, with stale or missing data, and across mixed versions.',
    '2. **No guarantee is stronger than its mechanism.** "Exactly once", "always", "never", "within N seconds", "read-only": each names what enforces it, or is reworded to what is true.',
    '3. **Sections agree.** Each requirement has been read against the constraints, the acceptance criteria and the other requirements.',
    '4. **Contracts are concrete.** Every route, command, field, state and file format the feature adds is named, with its shape and the place its definition lives.',
    '5. **Nothing the acceptance criteria depend on is left open** or deferred to the plan.',
    '6. **Outside limits are stated.** Minimum tool versions, platforms, content policies, and for each new surface who can reach it and what it is trusted to do.',
    '7. **Removal, cleanup and migration say exactly what is touched**, and touch only what the feature itself created.',
  ],
  plan: [
    '1. **Every claim about existing code is verified** by reading or running it: what a function returns, where a type lives, whether an API accepts the call.',
    '2. **Every acceptance criterion maps to a named, decisive test** and the file it lives in. Nothing in the plan is weaker than, or optional against, an approved criterion.',
    "3. **The tests can produce the state they need** (name the harness), and cannot touch the person's live Tower, home directory or accounts.",
    '4. **Build, packaging and CI are planned.** What gets built, copied and declared in package and lock files, and whether CI builds what the tests need.',
    '5. **Each phase uses only what an earlier phase delivered**, and is small enough to review in one round.',
    '6. **Every file touched is listed**, found by a repository-wide search: consumers, the `codev-skeleton/` copy, docs.',
    '7. **Platform work plans its platform check; anything with a cost plans its measurement** (bundle size, latency, polling rate).',
    '8. **Multi-step writes say what is atomic** and what survives a restart.',
  ],
  implement: [
    '1. **A failed or timed-out read never looks like an empty or zero result.** Say that it could not be read.',
    '2. **Never report success for an action whose result was not checked.**',
    '3. **Count what happened, not what was attempted.**',
    '4. **Two code paths that answer the same question share one function**, or a test proves they agree.',
    '5. **Compare things by their key** (commit hash, workspace key, id), never by object identity or path text.',
    '6. **At start-up and teardown, await what must finish first**, and clean up what you started when a later step fails.',
    '7. **Cached or remembered state is cleared or marked stale** when the identity it belongs to changes.',
    '8. **On Windows, check links, process trees and timeouts.**',
    '9. **Every new error path has a named test** that exercises that path, not a neighbour of it.',
    '10. **Every consumer of a renamed or changed thing is updated**, including the `codev-skeleton/` copy.',
  ],
};

/** The only wording the skeleton may change, by rule number. */
const SKELETON_WORDING: Record<Kind, Record<number, string>> = {
  spec: {},
  plan: {
    6: '6. **Every file touched is listed**, found by a repository-wide search: consumers, any mirrored or generated copy, docs.',
  },
  implement: {
    8: '8. **On every platform you support, check links, process trees and timeouts.**',
    10: '10. **Every consumer of a renamed or changed thing is updated**, including any mirrored or generated copy.',
  },
};

function section(kind: Kind, tree: Tree): string {
  const rules = RULES[kind].map((rule, i) =>
    tree === 'codev-skeleton' ? (SKELETON_WORDING[kind][i + 1] ?? rule) : rule,
  );
  return [HEADING, '', INTRO, '', ...rules].join('\n') + '\n';
}

/** The issue's table: which prompt carries which list. Every other prompt carries none. */
const TABLE: Record<string, Kind> = {
  'spir/specify.md': 'spec',
  'spir/plan.md': 'plan',
  'spir/implement.md': 'implement',
  'aspir/specify.md': 'spec',
  'aspir/plan.md': 'plan',
  'aspir/implement.md': 'implement',
  'pir/plan.md': 'plan',
  'pir/implement.md': 'implement',
  'air/implement.md': 'implement',
  'bugfix/fix.md': 'implement',
};

function protocolFor(name: string, phase: string, prompt: string, consultation?: unknown): Protocol {
  return {
    name,
    phases: [{ id: phase, name: phase, type: 'once', build: { prompt }, ...(consultation ? { consultation } : {}) }],
  } as unknown as Protocol;
}

function stateFor(id: string, protocol: string, phase: string): ProjectState {
  return {
    id,
    title: 'the-slug',
    protocol,
    phase,
    plan_phases: [],
    current_plan_phase: null,
    gates: {},
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  } as unknown as ProjectState;
}

/**
 * The text with CRLF line endings as LF. A Windows checkout writes the shipped Markdown with CRLF,
 * and porch carries the checkout's line endings through an included list into the prompt; the
 * expected text here is LF, so both sides are compared as LF.
 */
const lf = (text: string) => text.replace(/\r\n/g, '\n');

/** Render a shipped prompt through porch, as a builder on `protocolsDir`'s protocol would get it. */
async function render(workspace: string, protocolsDir: string, proto: string, file: string): Promise<string> {
  const phase = file.replace(/\.md$/, '');
  const shipped = JSON.parse(fs.readFileSync(path.join(protocolsDir, proto, 'protocol.json'), 'utf-8'))
    .phases.find((p: { id: string }) => p.id === phase);
  const id = proto === 'bugfix' ? 'bugfix-1234' : '1234';
  return lf(await buildPhasePrompt(workspace, stateFor(id, proto, phase), protocolFor(proto, phase, file, shipped?.consultation)));
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const headingAt = (prompt: string, heading: string) => prompt.search(new RegExp(`^${heading}$`, 'm'));

/** Every phase prompt the tree ships, as `<protocol>/<file>`. */
function shippedPrompts(tree: Tree): string[] {
  const protocolsDir = path.join(repoRoot, tree, 'protocols');
  return fs.readdirSync(protocolsDir, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(protocolsDir, d.name, 'prompts')))
    .flatMap(d => fs.readdirSync(path.join(protocolsDir, d.name, 'prompts'))
      .filter(f => f.endsWith('.md'))
      .map(f => `${d.name}/${f}`))
    .sort();
}

beforeEach(() => {
  fetchIssue.mockReset();
  fetchIssue.mockResolvedValue({ title: 'An issue', body: '', state: 'OPEN' });
});

describe('#2057 — the list files are the issue\'s text', () => {
  for (const tree of TREES) {
    for (const kind of ['spec', 'plan', 'implement'] as const) {
      it(`${tree}/protocols/pre-review-${kind}.md`, () => {
        const file = lf(fs.readFileSync(path.join(repoRoot, tree, 'protocols', `pre-review-${kind}.md`), 'utf-8'));
        expect(file).toBe(section(kind, tree));
      });
    }
  }

  it('the trees differ on disk only by the permitted wording', () => {
    // Read both files: applying the permitted rewording to codev/'s copy must yield the
    // skeleton's byte for byte, and every permitted rewording must change a line.
    for (const kind of ['spec', 'plan', 'implement'] as const) {
      const read = (tree: Tree) =>
        lf(fs.readFileSync(path.join(repoRoot, tree, 'protocols', `pre-review-${kind}.md`), 'utf-8')).split('\n');
      const reworded = new Set<string>();
      const ours = read('codev').map(line => {
        const permitted = SKELETON_WORDING[kind][Number(line.split('.')[0])];
        if (permitted === undefined || permitted === line) return line;
        reworded.add(line.split('.')[0]);
        return permitted;
      });
      expect(ours.join('\n'), kind).toBe(read('codev-skeleton').join('\n'));
      expect([...reworded], kind).toEqual(Object.keys(SKELETON_WORDING[kind]));
    }
  });
});

describe('#2057 — every shipped prompt renders through porch with the right list, or none', () => {
  for (const tree of TREES) {
    describe(tree, () => {
      // A workspace whose codev/protocols is this tree's, so each tree's includes resolve to its
      // own list files (tier 2) rather than to the built skeleton.
      let workspace: string;
      beforeAll(() => {
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-2057-'));
        fs.cpSync(path.join(repoRoot, tree, 'protocols'), path.join(workspace, 'codev', 'protocols'), { recursive: true });
      });
      afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }));

      it('found every prompt the table names', () => {
        const prompts = shippedPrompts(tree);
        for (const named of Object.keys(TABLE)) expect(prompts).toContain(named);
      });

      it.each(shippedPrompts(tree))('%s', async (rel) => {
        const [proto, file] = rel.split('/');
        const prompt = await render(workspace, path.join(workspace, 'codev', 'protocols'), proto, file);
        const kind = TABLE[rel];

        expect(prompt).not.toContain('{{> protocols/pre-review-');
        if (!kind) {
          expect(count(prompt, HEADING)).toBe(0);
          return;
        }
        expect(count(prompt, HEADING)).toBe(1);
        expect(prompt).toContain(section(kind, tree));

        // After "What must be true when you finish", before "When you finish" — and, where the
        // prompt inlines a template under "## Output", before that, so the list cannot read as
        // part of the template. PIR's prompts have neither heading: the list precedes "## Process",
        // the steps that end in `porch done`.
        const at = headingAt(prompt, HEADING);
        for (const later of ['## Output', '## When you finish', '## Process']) {
          const next = headingAt(prompt, later);
          if (next >= 0) expect(at, `${rel}: list must precede ${later}`).toBeLessThan(next);
        }
        if (proto === 'pir') {
          expect(headingAt(prompt, '## Process')).toBeGreaterThan(at);
        } else {
          // Unconditional: renaming the heading must fail here, not quietly skip the order check.
          const mustBeTrue = headingAt(prompt, '## What must be true when you finish');
          expect(mustBeTrue, `${rel}: "What must be true when you finish" heading`).toBeGreaterThanOrEqual(0);
          expect(at).toBeGreaterThan(mustBeTrue);
        }
      });
    });
  }
});

describe('#2057 — the reviewers\' prompts are unchanged (one change at a time)', () => {
  /** Every consult-type, protocol-specific or shared, in both trees. */
  const consultTypes = TREES.flatMap(tree => {
    const root = path.join(repoRoot, tree);
    const protocolsDir = path.join(root, 'protocols');
    const dirs = [
      path.join(root, 'consult-types'),
      ...fs.readdirSync(protocolsDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => path.join(protocolsDir, d.name, 'consult-types')),
    ].filter(d => fs.existsSync(d));
    return dirs.flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.md')).map(f => path.join(d, f)));
  });

  it('found the consult-types', () => {
    expect(consultTypes.length).toBeGreaterThan(0);
  });

  it.each(consultTypes.map(f => [path.relative(repoRoot, f)]))('%s carries no list', (rel) => {
    const content = fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
    expect(content).not.toContain(HEADING);
    expect(content).not.toContain('pre-review-');
  });
});

describe('#2057 — a project with no local protocols gets the skeleton\'s lists (pnpm build)', () => {
  // The four-tier resolver falls through to the package skeleton, which `pnpm build` copies from
  // codev-skeleton/. A list missing from that copy would collapse to '' without an error.
  let workspace: string;
  beforeAll(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-2057-bare-'));
  });
  afterAll(() => fs.rmSync(workspace, { recursive: true, force: true }));

  it.each([
    ['spir', 'specify.md', 'spec'],
    ['pir', 'plan.md', 'plan'],
    ['bugfix', 'fix.md', 'implement'],
  ] as const)('%s/%s carries the %s list', async (proto, file, kind) => {
    const skeletonProtocols = path.join(getSkeletonDir(), 'protocols');
    expect(
      fs.existsSync(path.join(skeletonProtocols, `pre-review-${kind}.md`)),
      `${skeletonProtocols} lacks pre-review-${kind}.md — run pnpm build to copy codev-skeleton/`,
    ).toBe(true);
    const prompt = await render(workspace, skeletonProtocols, proto, file);
    expect(count(prompt, HEADING)).toBe(1);
    expect(prompt).toContain(section(kind, 'codev-skeleton'));
  });
});
