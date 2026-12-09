#!/usr/bin/env node

/**
 * Build step (#2155): bundle the Work and Decisions views (packages/workspace-views) into
 * workspace-views/, a self-contained folder of @cluesmith/codev that another page imports:
 *
 *   index.js, index.d.ts   the views and their pieces
 *   host.js, host.d.ts     the host interfaces a page implements
 *   styles.css             the views' stylesheet (the markdown renderer's included)
 *   default-theme.css      a dark value for every --codev-wv-* token the styles read
 *   README.md              docs/workspace-views.md: how a host uses them
 *
 * Everything the views run is bundled except React and React DOM, which stay the page's own copy.
 * The declarations inline the codev-types shapes they name, so a consumer type-checks with only
 * React's types beside them. The output is .gitignored and ships via the package's `files`
 * allowlist, like dashboard-dist/ and ide-extension/. packages/workspace-views itself stays the
 * source package the dashboard and the VS Code webview consume.
 */

import { readdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'tsdown';
import {
  WORKSPACE_VIEWS_DIR,
  composedStylesCss,
  defaultThemeCss,
  importSpecifiers,
  isAllowedImport,
} from './workspace-views-folder.mjs';

const packageRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(packageRoot, '..', '..');
const viewsRoot = join(repoRoot, 'packages', 'workspace-views');
const canvasRoot = join(repoRoot, 'packages', 'artifact-canvas');
const outDir = join(packageRoot, WORKSPACE_VIEWS_DIR);

const isReact = (id) => /^react(-dom)?(\/|$)/.test(id);

await build({
  cwd: viewsRoot,
  config: false,
  entry: { index: 'src/index.ts', host: 'src/host.ts' },
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outDir,
  clean: true,
  hash: false,
  outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
  outputOptions: { chunkFileNames: 'chunks/[name].js' },
  // The views import codev-types as types only, all of them declared in api.ts. The declaration
  // bundler reads that file itself: it cannot follow the package index's `export { type X } from`
  // lists, and a type named elsewhere fails this build as a missing export.
  dts: { compilerOptions: { paths: { '@cluesmith/codev-types': [join(repoRoot, 'packages', 'types', 'src', 'api.ts')] } } },
  deps: {
    neverBundle: [/^react(-dom)?(\/|$)/],
    alwaysBundle: (id) => !isReact(id),
    onlyImport: ['react', 'react-dom'],
    onlyBundle: false,
    dts: { alwaysBundle: (id) => !isReact(id), neverBundle: [/^react(-dom)?(\/|$)/] },
  },
  logLevel: 'warn',
});

const viewsCss = readFileSync(join(viewsRoot, 'src', 'styles.css'), 'utf8');
const canvasCss = readFileSync(join(canvasRoot, 'src', 'styles', 'default-theme.css'), 'utf8');
writeFileSync(join(outDir, 'styles.css'), composedStylesCss(canvasCss, viewsCss));
writeFileSync(join(outDir, 'default-theme.css'), defaultThemeCss(viewsCss));
copyFileSync(join(repoRoot, 'docs', 'workspace-views.md'), join(outDir, 'README.md'));

// The folder must stand alone: its code and declarations import only themselves and React.
const files = readdirSync(outDir, { recursive: true }).filter((file) => statSync(join(outDir, file)).isFile());
const strays = files
  .filter((file) => /\.(js|d\.ts)$/.test(file))
  .flatMap((file) => importSpecifiers(readFileSync(join(outDir, file), 'utf8'))
    .filter((specifier) => !isAllowedImport(specifier))
    .map((specifier) => `${file} imports ${specifier}`));
if (strays.length > 0) {
  throw new Error(`build-workspace-views: the folder does not stand alone:\n  ${strays.join('\n  ')}`);
}

const sizeKb = Math.round(files.reduce((sum, file) => sum + statSync(join(outDir, file)).size, 0) / 1024);
console.log(`build-workspace-views: ${files.length} files (${sizeKb} KB) in ${WORKSPACE_VIEWS_DIR}/`);
