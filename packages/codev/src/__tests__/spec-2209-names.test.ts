/**
 * Spec 2209 (S11): the Decisions tab is the Attention tab. What a person reads says Attention; what a
 * program reads keeps its name, and every old name still works.
 *
 * - **No person-read text calls the tab Decisions.** The sources of both pages, VS Code and the
 *   commands are read with the TypeScript parser, and so are the scripts of `tower.html`; its markup
 *   and the extension's `package.json` are read as text and as JSON. Strings, template text and JSX
 *   text are checked; comments, import paths, class names and ids are not. What remains is on
 *   {@link KEPT}, each with its reason, and each must still be found.
 * - **The new names are shown.** The labels, titles and headings that carry the tab's name.
 * - **The old commands are the same commands.** `afx decisions init` and `lint` run what
 *   `afx attention init` and `lint` run, and `afx machine decisions` what `afx machine attention`
 *   runs, with the same options and no notice.
 * - **The documents say Attention too** (step 6, S17): the protocol, the command reference, the
 *   architect's role and the `afx` skill in both trees, the architecture notes and the READMEs. An
 *   old name may appear only where the line says it is the old name.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The tab's old name, as a person reads it. "Decisions file" is the file, whose name stays (D6). */
const TAB_NAME = /\bDecisions\b(?! file)/;
/** The phrases that name the tab, or send a person to an old command, in lower case. */
const OLD_PHRASES = /\b(?:open|no) decisions\b(?! file)|\bdecisions (?:tab|panel|list)\b|\bafx (?:machine )?decisions\b/i;

/** The folders whose sources a person reads the text of: the pages, VS Code, and the commands. */
const SOURCE_DIRS = [
  'packages/workspace-views/src',
  'apps/web/src',
  'apps/vscode/src',
  'packages/codev/src/agent-farm',
  'packages/codev/src/commands',
  'packages/codev/src/lib',
];

/** Text that still says Decisions, and why it may. */
const KEPT: ReadonlyArray<{ file: string; text: string; why: string }> = [
  {
    file: 'packages/workspace-views/src/components/decisions/kinds.ts',
    text: 'Decisions',
    why: 'the heading of the decision kind\'s group (D5): "Decisions" as the name of one kind stays',
  },
];

interface Found {
  file: string;
  line: number;
  text: string;
}

function sourcesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['__tests__', 'node_modules', 'dist', 'e2e'].includes(entry.name)) sourcesUnder(full, out);
    } else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** An import or export path, or a dynamic import's: a program reads it. */
function isModulePath(node: ts.Node): boolean {
  const parent = node.parent;
  return ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)
    || (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword);
}

/** Every string, piece of template text and JSX text in a script: what it can show a person. */
function scriptTexts(file: string, source: string, kind: ts.ScriptKind, lineOffset = 0): Found[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: Found[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)
    ) {
      if (!isModulePath(node)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        found.push({ file, line: line + 1 + lineOffset, text: node.text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

/** tower.html: its scripts by the parser, and its markup's text and labels, comments and styles left out. */
function towerPageTexts(): Found[] {
  const file = 'packages/codev/templates/tower.html';
  const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const found: Found[] = [];
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const start = match.index! + match[0].indexOf('>') + 1;
    found.push(...scriptTexts(file, match[1], ts.ScriptKind.JS, lineOf(html, start) - 1));
  }
  const markup = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  for (const match of markup.matchAll(/\b(?:title|aria-label|placeholder|alt)="([^"]*)"/g)) {
    found.push({ file, line: lineOf(markup, match.index!), text: match[1] });
  }
  for (const match of markup.matchAll(/>([^<]+)</g)) {
    if (match[1].trim()) found.push({ file, line: lineOf(markup, match.index!), text: match[1] });
  }
  return found;
}

/** The keys of the extension's manifest whose values a person reads. */
const MANIFEST_TEXT_KEYS = new Set([
  'title', 'shortTitle', 'description', 'markdownDescription', 'name', 'contextualTitle', 'category',
  'label', 'displayName', 'enumDescriptions', 'markdownEnumDescriptions', 'deprecationMessage',
  'markdownDeprecationMessage', 'placeholder', 'tooltip',
]);

function manifestTexts(): Found[] {
  const file = 'apps/vscode/package.json';
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')) as Record<string, unknown>;
  const found: Found[] = [];
  const walk = (value: unknown, key: string | null): void => {
    if (typeof value === 'string') {
      if (key !== null && MANIFEST_TEXT_KEYS.has(key)) found.push({ file, line: 0, text: value });
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, key);
    } else if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, k);
    }
  };
  walk({ displayName: manifest.displayName, description: manifest.description }, null);
  walk(manifest.contributes, null);
  return found;
}

function allTexts(): Found[] {
  const found: Found[] = [];
  for (const dir of SOURCE_DIRS) {
    for (const full of sourcesUnder(path.join(ROOT, dir))) {
      const file = path.relative(ROOT, full).split(path.sep).join('/');
      const kind = full.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      found.push(...scriptTexts(file, fs.readFileSync(full, 'utf8'), kind));
    }
  }
  return [...found, ...towerPageTexts(), ...manifestTexts()];
}

const callsTabDecisions = (text: string) => TAB_NAME.test(text) || OLD_PHRASES.test(text);
const isKept = (f: Found) => KEPT.some((k) => k.file === f.file && k.text === f.text.trim());

describe('Spec 2209 (S11): no person-read text calls the tab Decisions', () => {
  const texts = allTexts();

  it('reads the pages, VS Code, the commands, tower.html and the manifest', () => {
    const files = new Set(texts.map((t) => t.file));
    for (const file of [
      'packages/workspace-views/src/components/DecisionsView.tsx',
      'apps/web/src/hooks/useTabs.ts',
      'apps/web/src/machine/DecisionsPanel.tsx',
      'apps/vscode/src/views/cockpit.ts',
      'packages/codev/src/agent-farm/cli.ts',
      'packages/codev/src/agent-farm/commands/decisions.ts',
      'packages/codev/templates/tower.html',
      'apps/vscode/package.json',
    ]) {
      expect(files, file).toContain(file);
    }
  });

  it('finds none, apart from the kept list', () => {
    const offending = texts.filter((t) => callsTabDecisions(t.text) && !isKept(t));
    expect(offending.map((t) => `${t.file}:${t.line}: ${JSON.stringify(t.text.trim())}`)).toEqual([]);
  });

  it('finds each kept text still there, so the list does not outlive its reason', () => {
    for (const kept of KEPT) {
      expect(texts.some((t) => t.file === kept.file && t.text.trim() === kept.text), `${kept.file}: ${kept.text} (${kept.why})`).toBe(true);
    }
  });

  it('would catch the old labels: the check is not blind', () => {
    for (const old of ['Decisions', 'Decisions · 3 waiting', "Open alpha's Decisions tab", 'Codev: Open Decisions', 'No decisions are open.', 'run afx decisions init']) {
      expect(callsTabDecisions(old), old).toBe(true);
    }
    for (const kept of ['the Decisions file could not be read', 'There is no decisions file at x', 'Attention · 3 waiting', 'decisions-title']) {
      expect(callsTabDecisions(kept), kept).toBe(false);
    }
  });
});

describe('Spec 2209 (S11): the new names are shown', () => {
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

  it("the dashboard's tab and the Tower page's tab are labelled Attention, under the old id", () => {
    expect(read('apps/web/src/hooks/useTabs.ts')).toContain("{ id: 'decisions', type: 'decisions', label: 'Attention', closable: false }");
    expect(read('packages/codev/templates/tower.html')).toContain("{ id: 'decisions', label: 'Attention', count: null,");
  });

  it('VS Code: the command keeps its id and is titled Codev: Open Attention; the panel is titled Attention', () => {
    const manifest = JSON.parse(read('apps/vscode/package.json'));
    const command = manifest.contributes.commands.find((c: { command: string }) => c.command === 'codev.openDecisions');
    expect(command.title).toBe('Codev: Open Attention');
    expect(manifest.activationEvents).toContain('onWebviewPanel:codev.decisions');
    expect(read('apps/vscode/src/workspace-views/decisions-panel.ts')).toContain("const PANEL_TITLE = 'Attention';");
  });

  it("a new file's heading, and the tab it names, say Attention", async () => {
    const { DECISIONS_FILE_TEMPLATE } = await import('../agent-farm/servers/decisions/template.js');
    expect(DECISIONS_FILE_TEMPLATE.split('\n')[0]).toBe('# Attention: what waits on the owner — all architects (hub: main)');
    expect(DECISIONS_FILE_TEMPLATE).toContain('or in the Attention tab.');
  });
});

/** The documents that describe the tab, in both trees (Spec 2209 step 6). */
const DOCS = [
  'codev/resources/decision-protocol.md',
  'codev-skeleton/resources/decision-protocol.md',
  'codev/resources/commands/agent-farm.md',
  'codev-skeleton/resources/commands/agent-farm.md',
  'codev/roles/architect.md',
  'codev-skeleton/roles/architect.md',
  '.claude/skills/afx/SKILL.md',
  '.codex/skills/afx/SKILL.md',
  'codev-skeleton/.claude/skills/afx/SKILL.md',
  'codev-skeleton/.codex/skills/afx/SKILL.md',
  'codev/resources/arch.md',
  'apps/vscode/README.md',
  'apps/vscode/scripts/cockpit-harness/README.md',
  'docs/workspace-views.md',
];

/** Prose that calls the tab, its panel or its entry Decisions, or names an old command. */
const DOC_OLD_NAME = /\bDecisions\*{0,2} (?:tab|panel|block|list|entry|entries|view|draft)s?\b|\bOpen Decisions\b|\bafx (?:machine )?decisions\b/;
/** A line that says the name it gives is the old one. */
const SAYS_OLD_NAME = /\bold name\b|\b(?:until|before) Spec 2209\b/;

describe('Spec 2209 (S11, S17): the documents call the tab Attention', () => {
  const lines = DOCS.flatMap((file) =>
    fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').map((text, i) => ({ file, line: i + 1, text })),
  );

  it('no document line uses an old name, unless it says it is the old one', () => {
    const offending = lines.filter((l) => DOC_OLD_NAME.test(l.text) && !SAYS_OLD_NAME.test(l.text));
    expect(offending.map((l) => `${l.file}:${l.line}: ${l.text.trim().slice(0, 160)}`)).toEqual([]);
  });

  it('every document names the tab Attention', () => {
    for (const file of DOCS) {
      expect(lines.some((l) => l.file === file && /\bAttention\b/.test(l.text)), file).toBe(true);
    }
  });

  it('would catch the old names in prose: the check is not blind', () => {
    for (const old of ['the dashboard shows a **Decisions** tab', 'Codev: Open Decisions', 'run `afx decisions init`', 'Work over Decisions panel', '`afx machine decisions --tower`']) {
      expect(DOC_OLD_NAME.test(old) && !SAYS_OLD_NAME.test(old), old).toBe(true);
    }
    for (const kept of ['`afx decisions init` is the same command, under its old name.', 'Operational, Tasks, Decisions, Information', 'the decisions file', '`GET /api/machine/decisions`']) {
      expect(DOC_OLD_NAME.test(kept) && !SAYS_OLD_NAME.test(kept), kept).toBe(false);
    }
  });
});

const { mockInit, mockLint, mockMachineDecisions } = vi.hoisted(() => ({
  mockInit: vi.fn(),
  mockLint: vi.fn(),
  mockMachineDecisions: vi.fn(),
}));

vi.mock('../agent-farm/commands/decisions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-farm/commands/decisions.js')>();
  return { ...actual, decisionsInit: mockInit, decisionsLint: mockLint };
});

vi.mock('../agent-farm/commands/machine.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-farm/commands/machine.js')>();
  return { ...actual, machineDecisions: mockMachineDecisions };
});

describe('Spec 2209 (S11): the old commands are the same commands', () => {
  let written: string[];
  let restore: () => void;

  beforeEach(() => {
    vi.clearAllMocks();
    mockInit.mockResolvedValue(undefined);
    mockLint.mockResolvedValue(0);
    mockMachineDecisions.mockResolvedValue(0);
    written = [];
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => { written.push(String(chunk)); return true; });
    const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { written.push(String(chunk)); return true; });
    restore = () => { err.mockRestore(); out.mockRestore(); };
  });

  afterEach(() => {
    restore();
    process.exitCode = undefined;
  });

  async function run(args: string[]): Promise<void> {
    const { runAgentFarm } = await import('../agent-farm/cli.js');
    await runAgentFarm(args);
  }

  it.each(['attention', 'decisions'])('afx %s init runs the one init, with --path', async (name) => {
    await run([name, 'init', '--path', 'owner.md']);
    expect(mockInit.mock.calls).toEqual([[{ path: 'owner.md' }]]);
  });

  it.each(['attention', 'decisions'])('afx %s lint runs the one lint, with its file', async (name) => {
    await run([name, 'lint', 'item.md']);
    expect(mockLint.mock.calls).toEqual([[{ file: 'item.md' }]]);
  });

  it('afx machine attention and afx machine decisions run the one read, with the same options', async () => {
    await run(['machine', 'attention', '--json', '--tower', 'devvm']);
    await run(['machine', 'decisions', '--json', '--tower', 'devvm']);
    expect(mockMachineDecisions).toHaveBeenCalledTimes(2);
    expect(mockMachineDecisions.mock.calls[1]).toEqual(mockMachineDecisions.mock.calls[0]);
    expect(mockMachineDecisions.mock.calls[0][0]).toMatchObject({ json: true, tower: 'devvm' });
  });

  it('the old names print no notice', async () => {
    await run(['decisions', 'lint', 'item.md']);
    await run(['machine', 'decisions']);
    expect(written.join('')).toBe('');
  });
});
