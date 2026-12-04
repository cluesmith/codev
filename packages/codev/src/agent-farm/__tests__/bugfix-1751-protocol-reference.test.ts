/**
 * Bugfix #1751: every shipped builder-prompt.md inlines the protocol text.
 *
 * `buildPromptFromTemplate` resolves protocol.md and hands it to the template as
 * `protocol_reference`, but `renderTemplate` only fills placeholders the template
 * carries. Spec 1280's rewrite of the nine prompts dropped the
 * `{{protocol_reference}}` block and kept the sentence promising the text is
 * "inlined below", so every builder spawned without its protocol reference.
 *
 * The #1011 tests in spawn-roles.test.ts render synthetic templates that carry
 * the placeholder, so they could not see this. These render the REAL shipped
 * templates, from both trees, through the real resolver.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildPromptFromTemplate } from '../commands/spawn-roles.js';
import type { TemplateContext } from '../commands/spawn-roles.js';

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
// A heading line of its own: the prompt's "inlined below under **## Protocol
// Reference (full text)**" sentence carries the same words and must not count.
const HEADING = /^## Protocol Reference \(full text\)$/m;

const tempRoots: string[] = [];
afterAll(() => {
  for (const dir of tempRoots) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * A workspace whose only framework tier is `codev/protocols/`, copied from `tree`.
 * Every lookup and every `{{> ...}}` include then resolves from that tree alone.
 */
function workspaceFrom(tree: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-1751-'));
  tempRoots.push(root);
  fs.cpSync(path.join(repoRoot, tree, 'protocols'), path.join(root, 'codev', 'protocols'), {
    recursive: true,
  });
  return root;
}

function protocolsWithBuilderPrompt(tree: string): string[] {
  const dir = path.join(repoRoot, tree, 'protocols');
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'builder-prompt.md')))
    .map((e) => e.name)
    .sort();
}

const ctx: TemplateContext = {
  protocol_name: 'TEST',
  mode: 'strict',
  mode_soft: false,
  mode_strict: true,
  project_id: '1751',
  input_description: 'issue #1751',
};

for (const tree of ['codev-skeleton', 'codev']) {
  describe(`${tree}: rendered spawn prompts carry the protocol text (#1751)`, () => {
    const protocols = protocolsWithBuilderPrompt(tree);

    it('finds the shipped builder prompts', () => {
      expect(protocols.length).toBeGreaterThanOrEqual(9);
    });

    for (const protocol of protocols) {
      it(`${protocol}: the template carries the placeholder exactly once, under the heading`, () => {
        const template = fs.readFileSync(
          path.join(repoRoot, tree, 'protocols', protocol, 'builder-prompt.md'),
          'utf-8',
        );
        expect(template.split('{{protocol_reference}}').length - 1).toBe(1);
        expect(template.match(new RegExp(HEADING.source, 'gm'))).toHaveLength(1);
        // `\r?`: a Windows checkout gives the template CRLF line endings.
        expect(template).toMatch(/^## Protocol Reference \(full text\)\r?\n\s*\{\{protocol_reference\}\}/m);
      });

      it(`${protocol}: the rendered prompt inlines protocol.md under the heading`, () => {
        const root = workspaceFrom(tree);
        const config = {
          workspaceRoot: root,
          codevDir: path.join(root, 'codev'),
          buildersDir: path.join(root, '.builders'),
          stateDir: path.join(root, '.builders', 'state'),
          templatesDir: '',
          serversDir: '',
          bundledRolesDir: '',
          terminalBackend: 'node-pty' as const,
        };
        const protocolDoc = fs.readFileSync(
          path.join(root, 'codev', 'protocols', protocol, 'protocol.md'),
          'utf-8',
        );
        const title = protocolDoc.split('\n')[0];
        expect(title).toMatch(/^# \S/);

        const prompt = buildPromptFromTemplate(config, protocol, ctx);

        const headingAt = prompt.search(HEADING);
        expect(headingAt, `${protocol}: no Protocol Reference heading in the spawn prompt`).toBeGreaterThan(-1);
        expect(
          prompt.indexOf(title, headingAt),
          `${protocol}: protocol.md ("${title}") is not inlined under the heading`,
        ).toBeGreaterThan(headingAt);
        expect(prompt).not.toContain('{{');
      });
    }
  });
}
