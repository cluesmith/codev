/**
 * Bugfix #2419: the Codex copies of Codev's skills name a skill the way Codex does.
 *
 * Codex reads the project's `.codex/skills`, but it has no slash command for a skill: a
 * skill is typed `$name`, or picked through `/skills`. So where a skill shows what to type
 * to use a skill, the Codex copy says `$name` and the Claude copy keeps `/name`. `/clear`
 * is a Codex command too, so it stays as it is. The architect init line is issue #2417's.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CODEX_ONLY_LINES, CODEX_SKILL_MENTION } from './helpers/codex-skill-lines.js';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

const TREES = [
  { name: 'self-hosted', claude: '.claude/skills', codex: '.codex/skills' },
  { name: 'shipped', claude: 'codev-skeleton/.claude/skills', codex: 'codev-skeleton/.codex/skills' },
] as const;

// LF-normalized: a CRLF checkout (core.autocrlf on Windows) holds the same lines.
const read = (tree: string, file: string) =>
  fs.readFileSync(path.join(REPO_ROOT, tree, file), 'utf-8').replace(/\r\n/g, '\n');

const skillDirs = (root: string) =>
  fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

/** Every file under a folder, nested ones included. */
const filesUnder = (root: string): string[] =>
  fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(root, entry.name);
    return entry.isDirectory() ? filesUnder(full) : entry.isFile() ? [full] : [];
  });

/**
 * Lines of a Codex copy that still write a Codev skill as `/name` because they only name the
 * skill (a title, a description, prose about it) and tell no one what to type. Any other
 * `/name` for a skill in a Codex copy fails below. A line that tells someone what to type says
 * `$name` and is listed in CODEX_ONLY_LINES; a line that only names the skill is listed here.
 * `/arch-init` is left to issue #2417, which rewrites the architect init line.
 */
const NAMING_ONLY_LINES: Readonly<Record<string, readonly string[]>> = {
  'arch-init/SKILL.md': [
    '     A second re-init, or the next `/arch-save`, must not re-run it.',
    'for *how to write the file*; `/arch-save` is the source of truth for *the',
  ],
  'arch-save/SKILL.md': [
    '# /arch-save — save state, clear, and come back as yourself',
    '  case where `/arch-save` may pause its own cycle — it is cheap, and the alternative is a',
  ],
  'builder-refresh/SKILL.md': [
    'description: Refresh a builder\'s own context at a protocol boundary — save working state, verify it, clear, and re-orient. Use when porch emits a context-refresh task, or the builder is told to "refresh your context" / "run a self-refresh". A builder does not invoke this autonomously mid-task; porch chooses the moment. Counterpart to the architect\'s /arch-save.',
    '# /builder-refresh — save, clear, and come back knowing where you are',
  ],
};

describe('Bugfix #2419: Codex copies name a skill $name where they show what to type', () => {
  for (const tree of TREES) {
    it(`${tree.name}: arch-save shows its three invocation forms as $arch-save for Codex, /arch-save for Claude`, () => {
      const forms = [
        /^\$arch-save\s+save, clear, re-init, then wait$/m,
        /^\$arch-save file and spawn that issue\s+…/m,
        /^\$arch-save main file and spawn that issue\s+explicit name/m,
      ];
      const codex = read(tree.codex, 'arch-save/SKILL.md');
      const claude = read(tree.claude, 'arch-save/SKILL.md');
      for (const form of forms) {
        expect(codex).toMatch(form);
        expect(claude).toMatch(new RegExp(form.source.replace('^\\$', '^\\/'), 'm'));
      }
      expect(codex).not.toMatch(/^\/arch-save\b/m);
      expect(codex).toContain('(`$arch-save main main is stalled, look at it`)');
      expect(codex).toContain('`$arch-save review PR #1712` needs nothing');
    });

    it(`${tree.name}: arch-init shows a next task given to $arch-save`, () => {
      expect(read(tree.codex, 'arch-init/SKILL.md')).toContain('(`$arch-save file and spawn that issue`)');
      expect(read(tree.claude, 'arch-init/SKILL.md')).toContain('(`/arch-save file and spawn that issue`)');
    });

    it(`${tree.name}: porch sends a builder whose skip crosses a refresh boundary to $builder-refresh`, () => {
      const codex = read(tree.codex, 'porch/SKILL.md');
      expect(codex).toContain('run `$builder-refresh`, then `porch next`.');
      expect(codex).not.toContain('`/builder-refresh`');
      expect(read(tree.claude, 'porch/SKILL.md')).toContain('run `/builder-refresh`, then `porch next`.');
    });

    it(`${tree.name}: every $name on a Codex-only line is a skill in that Codex tree`, () => {
      for (const [file, lines] of Object.entries(CODEX_ONLY_LINES)) {
        for (const line of lines) {
          const names = [...line.matchAll(CODEX_SKILL_MENTION)].map((match) => match[1]);
          expect(names.length, `${file}: a Codex-only line names no $skill: ${line}`).toBeGreaterThan(0);
          for (const name of names) {
            expect(fs.existsSync(path.join(REPO_ROOT, tree.codex, name, 'SKILL.md')), `${file}: $${name} is not a skill`).toBe(true);
          }
        }
      }
    });

    it(`${tree.name}: a Codex copy writes a skill as /name only on a line that just names it`, () => {
      const root = path.join(REPO_ROOT, tree.codex);
      const names = skillDirs(root).filter((name) => name !== 'arch-init');
      const slashName = new RegExp(`(^|[\\s\`"'(])/(${names.join('|')})(?![\\w/-])`);
      for (const skill of skillDirs(root)) {
        const file = `${skill}/SKILL.md`;
        if (!fs.existsSync(path.join(root, file))) continue;
        for (const line of read(tree.codex, file).split('\n')) {
          if (!slashName.test(line)) continue;
          expect(NAMING_ONLY_LINES[file] ?? [], `${file}: say $name where it tells someone what to type, or list it as naming only: ${line}`).toContain(line);
        }
      }
    });

    it(`${tree.name}: every naming-only line is in its Codex copy once`, () => {
      for (const [file, lines] of Object.entries(NAMING_ONLY_LINES)) {
        const text = read(tree.codex, file).split('\n');
        for (const line of lines) {
          expect(text.filter((candidate) => candidate === line).length, `${file}: stale naming-only line: ${line}`).toBe(1);
        }
      }
    });

    it(`${tree.name}: no Codex skill file puts a $name inside a double-quoted afx send argument`, () => {
      // The shell expands `$name` inside double quotes, so the line would arrive empty.
      const root = path.join(REPO_ROOT, tree.codex);
      for (const file of filesUnder(root)) {
        for (const line of fs.readFileSync(file, 'utf-8').split('\n')) {
          expect(/\bafx send\b.*"[^"]*\$[a-z][^"]*"/.test(line), `${path.relative(root, file)}: ${line}`).toBe(false);
        }
      }
    });
  }
});
