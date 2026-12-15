/**
 * The workspace-views folder of @cluesmith/codev (#2155): the Work and Decisions views, built from
 * packages/workspace-views into a self-contained folder another page imports.
 *
 * Pure and import-safe: no side effects, shared by the build script, the pack check and their unit
 * test, so all three agree on what the folder holds and what it may import.
 */

import ts from 'typescript';

export const WORKSPACE_VIEWS_DIR = 'workspace-views';

/** The folder's entries, as a consumer imports them. */
export const WORKSPACE_VIEWS_ENTRIES = ['index.js', 'host.js'];

/** The folder's stylesheets, as a consumer imports them. */
export const WORKSPACE_VIEWS_STYLES = ['styles.css', 'default-theme.css'];

/** React and React DOM, and their subpaths: the host's own copy, never bundled. */
export const REACT_IMPORT = /^react(-dom)?(\/|$)/;

/** The only modules the folder's code and declarations import: its own files, and React. */
export function isAllowedImport(specifier) {
  return specifier.startsWith('./') || REACT_IMPORT.test(specifier);
}

/**
 * Every module specifier a built `.js` or `.d.ts` file imports, re-exports or requires, read the way
 * TypeScript reads them, so a `require('x')` in a bundled library's doc comment is not one.
 */
export function importSpecifiers(code) {
  return ts.preProcessFile(code, true, true).importedFiles.map((file) => file.fileName);
}

const COMMENTS = /\/\*[\s\S]*?\*\//g;

/** The custom properties a stylesheet reads (`var(--x…)`) and defines (`--x: …`), comments ignored. */
export function cssVariables(css) {
  const text = css.replace(COMMENTS, '');
  const used = new Set([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]));
  const defined = new Set([...text.matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:/g)].map(m => m[1]));
  return { used, defined };
}

/**
 * Each `--codev-wv-*` token the views' stylesheet reads, with the default it gives inline (the
 * dashboard's value). A token read without a default, or with two different ones, fails the build:
 * the default theme could not say which value is the dashboard's.
 */
export function viewTokenDefaults(viewsCss) {
  const text = viewsCss.replace(COMMENTS, '');
  const defaults = new Map();
  for (const m of text.matchAll(/var\(\s*(--codev-wv-[\w-]+)\s*(,\s*((?:[^()]|\([^()]*\))*))?\)/g)) {
    const [, token, hasDefault, value] = m;
    if (!hasDefault) throw new Error(`workspace-views: ${token} is read without a default, so the default theme has no value for it`);
    const prior = defaults.get(token);
    if (prior !== undefined && prior !== value.trim()) {
      throw new Error(`workspace-views: ${token} has two defaults (${prior} and ${value.trim()})`);
    }
    defaults.set(token, value.trim());
  }
  return new Map([...defaults].sort(([a], [b]) => a.localeCompare(b)));
}

/** `default-theme.css`: every token the views read, set to the dashboard's dark value. */
export function defaultThemeCss(viewsCss) {
  const lines = [...viewTokenDefaults(viewsCss)].map(([token, value]) => `  ${token}: ${value};`);
  return [
    '/*',
    ' * The default theme of the Codev Work and Decisions views: the dashboard\'s dark look. It sets every',
    ' * --codev-wv-* token styles.css reads. A host overrides any of them after this file, on :root or on',
    ' * an element that holds the views. Generated from the defaults in styles.css; do not edit.',
    ' */',
    ':root {',
    ...lines,
    '}',
    '',
  ].join('\n');
}

/** The views' root elements: each exported component that draws renders one of these outermost. */
export const VIEW_ROOTS = ['.work-view', '.decisions-view', '.decisions-card', '.decisions-held'];

/**
 * What the dashboard's page gives the views and another page may not: its dark surface, base font,
 * size and colour, and its `*` reset of margin, padding and box sizing. A card paints its own
 * surface over the base's, as it does on the dashboard. Scoped to the views' roots, at zero
 * specificity (`:where`) as the dashboard's own rules are, so every rule of the views still wins.
 */
function pageBaseCss(viewsCss) {
  const defaults = viewTokenDefaults(viewsCss);
  const token = (name) => {
    if (!defaults.has(name)) throw new Error(`workspace-views: the page base reads ${name}, which the views do not`);
    return `var(${name}, ${defaults.get(name)})`;
  };
  const roots = `:where(${VIEW_ROOTS.join(', ')})`;
  return [
    `${roots} {`,
    `  background: ${token('--codev-wv-bg')};`,
    `  font-family: ${token('--codev-wv-font-family')};`,
    `  font-size: ${token('--codev-wv-font-size-md')};`,
    `  color: ${token('--codev-wv-fg')};`,
    '}',
    `${roots},`,
    `${roots} * {`,
    '  margin: 0;',
    '  padding: 0;',
    '  box-sizing: border-box;',
    '}',
  ].join('\n');
}

/**
 * `styles.css`: the page base the dashboard gives the views, the markdown renderer's stylesheet,
 * then the views', in the order the dashboard applies them, so the views look as they do there
 * without a second package or the dashboard's page.
 */
export function composedStylesCss(canvasCss, viewsCss) {
  return [
    '/* The Codev Work and Decisions views. Generated by the @cluesmith/codev build; do not edit. */',
    '',
    '/* ---- The page base the dashboard gives the views ---- */',
    pageBaseCss(viewsCss),
    '',
    '/* ---- The markdown renderer\'s stylesheet (an item\'s body, questions and answers) ---- */',
    canvasCss.trimEnd(),
    '',
    '/* ---- The views ---- */',
    viewsCss.trimEnd(),
    '',
  ].join('\n');
}

/**
 * The most heap the folder's build may use, in MB (#2332). Node's default heap limit on the smallest
 * machine CI builds on, the arm64 macOS runner, is about 2 GB. The build peaked near it when it made a
 * TypeScript program for each declaration file it bundled, and peaks under 200 MB with one. Past the
 * budget the build fails on every runner, long before one of them runs out of heap.
 */
export const BUILD_HEAP_BUDGET_MB = 512;

const MB = 1024 * 1024;

/**
 * The most heap a build used, in MB, from a `v8.GCProfiler` profile of it and the heap in use at its
 * end. Used heap only grows between collections, so its peaks are what each collection found.
 */
export function peakHeapMb(profile, usedNowBytes) {
  if (!Array.isArray(profile?.statistics)) throw new Error('build-workspace-views: the GC profile has no statistics');
  const used = profile.statistics.map((gc) => gc.beforeGC?.heapStatistics?.usedHeapSize);
  if (!Number.isFinite(usedNowBytes) || !used.every(Number.isFinite)) {
    throw new Error('build-workspace-views: the GC profile does not give the heap used before each collection');
  }
  return used.reduce((peak, bytes) => Math.max(peak, bytes), usedNowBytes) / MB;
}

/** Fails a build whose peak heap passed its budget, naming both and where to look. */
export function assertHeapWithinBudget(peakMb, budgetMb = BUILD_HEAP_BUDGET_MB) {
  if (peakMb > budgetMb) {
    throw new Error(`build-workspace-views: the build's peak heap, ${Math.round(peakMb)} MB, is over its `
      + `${budgetMb} MB budget; Node's default limit on the macOS runner is about 2 GB. `
      + 'DEBUG=rolldown-plugin-dts:* lists each TypeScript program the declarations build makes (#2332).');
  }
}
