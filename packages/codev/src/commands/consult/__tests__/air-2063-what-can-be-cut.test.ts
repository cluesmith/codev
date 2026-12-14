/**
 * #2063: the SPIR and ASPIR spec and plan reviewers are asked what can be cut.
 *
 * A blind assessment of reviewer findings on specs and plans found about 45% of the changes they
 * caused added to the design and 2 to 4% removed anything: the prompts asked only what was
 * missing. Each of the four prompts, in both trees, ends its Focus Areas list with one item asking
 * what the design does not need. These tests pin that item in every copy, the two trees in step,
 * and that `consult --protocol <p> --type <t>` hands the reviewer a prompt that carries it.
 *
 * Every file is read as LF, so the suite means the same on a Windows checkout with autocrlf.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// __tests__ → consult → commands → src → codev → packages → repo root
const repoRoot = path.resolve(here, '../../../../../..');

const CUT_LINES = {
  spec: '- **What can be cut** — name any requirement, mechanism or case the stated goal does not need, and say what would be lost by cutting it.',
  plan: '- **What can be cut** — name any phase, mechanism or test the spec does not require, and say what would be lost by cutting it.',
} as const;

type ReviewType = keyof typeof CUT_LINES;
const PROTOCOLS = ['spir', 'aspir'] as const;
const TYPES: ReviewType[] = ['spec', 'plan'];
const TREES = ['codev', 'codev-skeleton'] as const;

const promptPath = (tree: string, protocol: string, type: ReviewType) =>
  path.join(repoRoot, tree, 'protocols', protocol, 'consult-types', `${type}-review.md`);

const readLf = (file: string) => fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');

const countLine = (text: string, line: string) => text.split('\n').filter((l) => l === line).length;

/** The top-level `- ` items of the `## Focus Areas` section, in order, bold or not. */
function focusAreaItems(text: string): string[] {
  const start = text.indexOf('\n## Focus Areas\n');
  if (start === -1) throw new Error('no "## Focus Areas" section');
  const body = text.slice(start + 1).split('\n').slice(1);
  const end = body.findIndex((l) => /^#{1,6}\s/.test(l));
  return (end === -1 ? body : body.slice(0, end)).filter((l) => l.startsWith('- '));
}

describe('#2063 the spec and plan review prompts ask what can be cut', () => {
  for (const tree of TREES) {
    for (const protocol of PROTOCOLS) {
      for (const type of TYPES) {
        const rel = `${tree}/protocols/${protocol}/consult-types/${type}-review.md`;
        it(`${rel} carries its line exactly once, as the last Focus Areas item`, () => {
          const text = readLf(promptPath(tree, protocol, type));
          expect(countLine(text, CUT_LINES[type])).toBe(1);
          expect(focusAreaItems(text).at(-1)).toBe(CUT_LINES[type]);
        });
      }
    }
  }

  it('gives the spec reviewer the spec line and the plan reviewer the plan line, not each other\'s', () => {
    for (const tree of TREES) {
      for (const protocol of PROTOCOLS) {
        expect(countLine(readLf(promptPath(tree, protocol, 'spec')), CUT_LINES.plan)).toBe(0);
        expect(countLine(readLf(promptPath(tree, protocol, 'plan')), CUT_LINES.spec)).toBe(0);
      }
    }
  });

  for (const protocol of PROTOCOLS) {
    for (const type of TYPES) {
      it(`codev/ and codev-skeleton/ ${protocol} ${type}-review.md are identical`, () => {
        expect(readLf(promptPath('codev-skeleton', protocol, type))).toBe(readLf(promptPath('codev', protocol, type)));
      });
    }
  }
});

// ---------------------------------------------------------------------------
// The built prompt: `consult -m codex --protocol <p> --type <t>` through a mocked SDK thread.
// ---------------------------------------------------------------------------

/** What the codex lane handed the SDK as the reviewer's instructions, read before the lane deletes it. */
let instructions: string | null = null;

vi.mock('../codex-isolation.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../codex-isolation.js')>()),
  listCodexMcpServers: () => [],
}));

vi.mock('../metrics.js', () => ({
  MetricsDB: class {
    record() {}
    close() {}
  },
}));

// No PR for the issue, so the spec and plan are read from the test workspace.
vi.mock('../../../lib/forge.js', () => ({
  executeForgeCommandDetailed: vi.fn(async () => ({ data: [], error: null })),
}));

vi.mock('@openai/codex-sdk', () => ({
  Codex: class {
    constructor(args: { config: { model_instructions_file: string } }) {
      instructions = fs.readFileSync(args.config.model_instructions_file, 'utf-8').replace(/\r\n/g, '\n');
    }
    startThread() {
      return {
        runStreamed: async () => ({
          events: (async function* () {
            yield {
              type: 'item.completed',
              item: { id: 'm', type: 'agent_message', text: '---\nVERDICT: APPROVE\nSUMMARY: ok\nCONFIDENCE: HIGH\n---' },
            };
            yield { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } };
          })(),
        }),
      };
    }
  },
}));

const { consult } = await import('../index.js');

describe('#2063 consult builds a review prompt that asks what can be cut', () => {
  let ws: string;
  let originalCwd: string;

  beforeEach(() => {
    instructions = null;
    originalCwd = process.cwd();
    // Outside any `.builders/` path, so consult takes the architect route and reads the issue's
    // spec and plan from this workspace.
    ws = fs.mkdtempSync(path.join(tmpdir(), 'consult-2063-'));
    const put = (rel: string, content: string) => {
      fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
      fs.writeFileSync(path.join(ws, rel), content);
    };
    put('codev/roles/consultant.md', fs.readFileSync(path.join(repoRoot, 'codev/roles/consultant.md'), 'utf-8'));
    for (const protocol of PROTOCOLS) {
      for (const type of TYPES) {
        const rel = `codev/protocols/${protocol}/consult-types/${type}-review.md`;
        put(rel, fs.readFileSync(path.join(repoRoot, rel), 'utf-8'));
      }
    }
    put('codev/specs/9001-example.md', '# Spec 9001\n\nAn example spec.\n');
    put('codev/plans/9001-example.md', '# Plan 9001\n\nAn example plan.\n');
    process.chdir(ws);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    fs.rmSync(ws, { recursive: true, force: true });
  });

  for (const protocol of PROTOCOLS) {
    for (const type of TYPES) {
      it(`consult -m codex --protocol ${protocol} --type ${type} carries the ${type} line once`, async () => {
        await consult({ model: 'codex', protocol, type, issue: '9001' });
        expect(instructions).not.toBeNull();
        expect(instructions).toContain('# Role: Consultant');
        expect(countLine(instructions!, CUT_LINES[type])).toBe(1);
      });
    }
  }
});
