/**
 * #2155: the workspace-views folder another page imports. Its stylesheets must define every
 * variable they read (a host that sets nothing still gets the dashboard's look), its docs must name
 * the tokens and the decisions-routes version the build ships, and its import scan must tell a
 * real import from one in a comment. The pack check (scripts/verify-workspace-views.mjs) installs
 * and renders the built folder; this covers the pieces it and the build share.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DECISIONS_API } from '@cluesmith/codev-types';
import {
  assertHeapWithinBudget,
  BUILD_HEAP_BUDGET_MB,
  composedStylesCss,
  cssVariables,
  defaultThemeCss,
  importSpecifiers,
  isAllowedImport,
  peakHeapMb,
  VIEW_ROOTS,
  viewTokenDefaults,
} from '../../scripts/workspace-views-folder.mjs';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = join(packageRoot, '..', '..');
const viewsCss = readFileSync(join(repoRoot, 'packages', 'workspace-views', 'src', 'styles.css'), 'utf8');
const canvasCss = readFileSync(join(repoRoot, 'packages', 'artifact-canvas', 'src', 'styles', 'default-theme.css'), 'utf8');
const docs = readFileSync(join(repoRoot, 'docs', 'workspace-views.md'), 'utf8');

describe('the shipped stylesheets', () => {
  const styles = composedStylesCss(canvasCss, viewsCss);
  const theme = defaultThemeCss(viewsCss);

  /**
   * Set on the element by the renderer's full canvas for its column layout, which the views never
   * mount; its one reader in the renderer's stylesheet falls back to 100vh.
   */
  const SET_AT_RUN_TIME = ['--codev-canvas-column-height'];

  it('define every variable they read', () => {
    const shipped = [cssVariables(styles), cssVariables(theme)];
    const defined = new Set([...SET_AT_RUN_TIME, ...shipped.flatMap(({ defined }) => [...defined])]);
    const undefinedVars = [...new Set(shipped.flatMap(({ used }) => [...used]))].filter((name) => !defined.has(name));
    expect(undefinedVars).toEqual([]);
  });

  it('give the default theme every --codev-wv-* token the views read, at the dashboard\'s value', () => {
    const read = [...cssVariables(viewsCss).used].filter((name) => name.startsWith('--codev-wv-')).sort();
    expect(read.length).toBeGreaterThan(30);
    expect([...cssVariables(theme).defined].sort()).toEqual(read);
    expect(theme).toContain('  --codev-wv-bg: #1a1a1a;');
    expect(theme).toContain('  --codev-wv-accent-tint: rgba(59, 130, 246, 0.08);');
  });

  it('put the page base, then the renderer\'s stylesheet, then the views\', as the dashboard applies them', () => {
    const base = styles.indexOf(':where(.work-view, .decisions-view, .decisions-card, .decisions-held) {');
    expect(base).toBeGreaterThan(-1);
    expect(base).toBeLessThan(styles.indexOf('.codev-artifact-canvas-rendered'));
    expect(styles.indexOf('.codev-artifact-canvas-rendered')).toBeLessThan(styles.indexOf('.decisions-markdown'));
  });

  it('give the views\' roots the dashboard page\'s surface, font, size and colour, at the views\' own defaults', () => {
    expect(styles).toContain('  background: var(--codev-wv-bg, #1a1a1a);');
    expect(styles).toContain("  font-family: var(--codev-wv-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);");
    expect(styles).toContain('  font-size: var(--codev-wv-font-size-md, 13px);');
  });

  it.each(VIEW_ROOTS)('scope the page base to %s, the outermost class of an exported component', (root) => {
    const components = join(repoRoot, 'packages', 'workspace-views', 'src', 'components');
    const sources = [
      'WorkView.tsx', 'DecisionsView.tsx', 'decisions/DecisionCard.tsx', 'decisions/HeldDrafts.tsx',
    ].map((file) => readFileSync(join(components, file), 'utf8'));
    expect(sources.some((source) => source.includes(`className="${root.slice(1)}"`))).toBe(true);
  });

  it('fail the build for a token read without a default', () => {
    expect(() => viewTokenDefaults('a { color: var(--codev-wv-new); }')).toThrow('--codev-wv-new is read without a default');
  });

  it('fail the build for a token with two defaults', () => {
    expect(() => viewTokenDefaults('a { color: var(--codev-wv-fg, #fff); } b { color: var(--codev-wv-fg, #000); }'))
      .toThrow('--codev-wv-fg has two defaults (#fff and #000)');
  });

  it('do not count a variable named only in a comment', () => {
    expect(cssVariables('/* var(--ghost) */ a { --real: 1px; margin: var(--real); }')).toEqual({
      used: new Set(['--real']),
      defined: new Set(['--real']),
    });
  });
});

describe('docs/workspace-views.md', () => {
  it('names every token a host may override, and no other', () => {
    const named = new Set(docs.match(/--codev-wv-[\w-]+/g));
    expect([...named].sort()).toEqual([...viewTokenDefaults(viewsCss).keys()].sort());
  });

  it('states the decisions-routes version this build serves', () => {
    expect(docs).toContain(`written for \`decisionsApi\` ${DECISIONS_API}, which \`host.js\` exports`);
  });
});

describe('the folder\'s imports', () => {
  it('reads imports, re-exports, requires and dynamic imports, not ones in comments', () => {
    const code = [
      "import { a } from './chunks/host.js';",
      "export { b } from 'react';",
      "const c = await import('react-dom/client');",
      "/** var md = require('markdown-it')(); */",
      '// import x from "dompurify";',
      "const d = require('node:fs');",
    ].join('\n');
    expect(importSpecifiers(code).sort()).toEqual(['./chunks/host.js', 'node:fs', 'react', 'react-dom/client']);
  });

  it.each(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', './chunks/host.js'])('allows %s', (specifier) => {
    expect(isAllowedImport(specifier)).toBe(true);
  });

  it.each(['@cluesmith/codev-types', 'dompurify', 'node:fs', '../dist/cli.js', 'react-native'])('refuses %s', (specifier) => {
    expect(isAllowedImport(specifier)).toBe(false);
  });
});

describe('@cluesmith/codev\'s manifest', () => {
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));

  it('ships the folder and builds it', () => {
    expect(manifest.files).toContain('workspace-views');
    expect(manifest.scripts['bundle-assets']).toContain('node ./scripts/build-workspace-views.mjs');
  });

  it('keeps React optional and adds no exports map', () => {
    expect(manifest.exports).toBeUndefined();
    expect(manifest.peerDependenciesMeta).toEqual({ react: { optional: true }, 'react-dom': { optional: true } });
    expect(Object.keys(manifest.peerDependencies).sort()).toEqual(['react', 'react-dom']);
  });
});

describe('the build\'s heap budget (#2332)', () => {
  const MB = 1024 * 1024;
  const gc = (usedMb: number) => ({ gcType: 'Scavenge', beforeGC: { heapStatistics: { usedHeapSize: usedMb * MB } } });

  it('takes the peak from the heap each collection found, or the heap in use at the end if larger', () => {
    expect(peakHeapMb({ statistics: [gc(90), gc(188), gc(120)] }, 60 * MB)).toBe(188);
    expect(peakHeapMb({ statistics: [gc(90)] }, 150 * MB)).toBe(150);
    expect(peakHeapMb({ statistics: [] }, 40 * MB)).toBe(40);
  });

  it('refuses a profile that does not give the heap used before each collection', () => {
    expect(() => peakHeapMb(undefined, 40 * MB)).toThrow(/no statistics/);
    expect(() => peakHeapMb({ statistics: [gc(90), { gcType: 'MarkSweepCompact', beforeGC: {} }] }, 40 * MB))
      .toThrow(/heap used before each collection/);
    expect(() => peakHeapMb({ statistics: [gc(90)] }, Number.NaN)).toThrow(/heap used before each collection/);
  });

  it('passes the build it fits and fails the one that made a program per types module', () => {
    expect(() => assertHeapWithinBudget(188)).not.toThrow();
    expect(() => assertHeapWithinBudget(BUILD_HEAP_BUDGET_MB)).not.toThrow();
    expect(() => assertHeapWithinBudget(1962)).toThrow(/peak heap, 1962 MB, is over its 512 MB budget/);
    expect(() => assertHeapWithinBudget(300, 256)).toThrow(/300 MB, is over its 256 MB budget/);
  });
});
