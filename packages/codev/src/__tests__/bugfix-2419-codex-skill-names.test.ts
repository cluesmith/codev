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

const read = (tree: string, file: string) => fs.readFileSync(path.join(REPO_ROOT, tree, file), 'utf-8');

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

    it(`${tree.name}: no Codex skill puts a $name inside a double-quoted afx send argument`, () => {
      // The shell expands `$name` inside double quotes, so the line would arrive empty.
      const root = path.join(REPO_ROOT, tree.codex);
      for (const skill of fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
        const file = path.join(root, skill.name, 'SKILL.md');
        if (!fs.existsSync(file)) continue;
        for (const line of fs.readFileSync(file, 'utf-8').split('\n')) {
          expect(/\bafx send\b.*"[^"]*\$[a-z][^"]*"/.test(line), `${skill.name}: ${line}`).toBe(false);
        }
      }
    });
  }
});
