#!/usr/bin/env node

/**
 * Pack check for the workspace-views folder (#2155): install the packed @cluesmith/codev into an
 * empty project that has only React, with install scripts off, and use the views as another page
 * would. It type-checks a ten-line consumer against the folder's declarations; imports both entries
 * in plain Node with no DOM, as a server build does, where rendering a card must say it needs a
 * browser; then loads both stylesheets and renders one Decisions card in jsdom, with fetch, the
 * other network APIs and storage replaced by tripwires.
 *
 * Usage (from packages/codev, after `pnpm pack` here and in core, sdk and types):
 *   node scripts/verify-workspace-views.mjs cluesmith-codev-*.tgz ../core/*.tgz ../sdk/*.tgz ../types/*.tgz
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DECISIONS_API } from '@cluesmith/codev-types';
import { WORKSPACE_VIEWS_DIR, WORKSPACE_VIEWS_ENTRIES, WORKSPACE_VIEWS_STYLES } from './workspace-views-folder.mjs';

/** The consumer's tools: only React is the views' own; TypeScript, React's types and jsdom run the check. */
const CONSUMER_PACKAGES = ['react@^19', 'react-dom@^19', '@types/react@^19', '@types/react-dom@^19', 'typescript@^5.9', 'jsdom@^26'];

const VIEWS = `@cluesmith/codev/${WORKSPACE_VIEWS_DIR}`;

const CONSUMER_TS = `import { createElement } from 'react';
import { DecisionCard, DecisionsHostProvider, DecisionsView } from '${VIEWS}/index.js';
import { DECISIONS_API } from '${VIEWS}/host.js';
import type { DecisionItem, DecisionsDocument, DecisionsReadResponse, DecisionsRefusalCode, DecisionsRequestTrackBody, DecisionsRuleRequest, DecisionsRuleResponse, DecisionsViewHost, StuckTerminal } from '${VIEWS}/host.js';
const host: DecisionsViewHost = {
  read: async () => ({ kind: 'not-found', message: 'There is no decisions file.' }),
  rule: async () => ({ kind: 'error', message: 'This page is read-only.' }),
  image: async () => ({ kind: 'not-loaded', message: 'This page shows no images.' }),
};
// The host above was written before requests could be tracked; this one tracks them (Spec 2299).
export const tracks: DecisionsViewHost = {
  ...host,
  trackRequest: async (body: DecisionsRequestTrackBody) =>
    ({ kind: 'requests', id: body.id, requests: { to: 'main', workspaceName: 'shop', open: [], tracked: [{ id: body.id, qa: [], waitingOn: 'owner', trackedAt: '2026-12-14T14:02:31.000Z' }] } }),
};
// Spec 2294: the host above opens no sessions; one that does gets the whole record.
export const opened: Array<StuckTerminal['terminalId']> = [];
export const openingHost: DecisionsViewHost = { ...host, openSession: (terminal) => { opened.push(terminal.terminalId); } };
// @ts-expect-error a read that answers no promise is not a host: the declarations are real types, not any
const notAHost: DecisionsViewHost = { ...host, read: () => 1 };
const code: DecisionsRefusalCode = 'not-found';
export const refused: DecisionsReadResponse = { ok: false, code, message: 'None.' };
export const newer: DecisionsReadResponse = { ok: false, code: 'a-code-from-a-newer-tower', message: 'Refusal codes are an open set.' };
export const ruled = (request: DecisionsRuleRequest, reply: DecisionsRuleResponse): DecisionsDocument | DecisionItem['id'] | null =>
  reply.ok ? reply.document : request.id;
export const speaks: number = DECISIONS_API;
export const page = createElement(DecisionsHostProvider, { host, children: createElement(DecisionsView, { host, isActive: true }) });
export { DecisionCard, notAHost };
`;

const TSCONFIG = {
  compilerOptions: {
    target: 'es2022',
    module: 'nodenext',
    moduleResolution: 'nodenext',
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: [],
  },
  files: ['consumer.ts'],
};

/** One Decisions card and a host that answers without a Tower; needs `React` and `views` in scope. */
const CARD_FIXTURE = `const item = {
  id: 'ship-it', stamp: null, question: 'Ship the views?',
  bodyMarkdown: '- **Context:** another page shows the **Decisions** views.', options: [
    { word: 'ship', description: 'publish them', recommended: true },
    { word: 'hold', description: 'wait', recommended: false },
  ],
  currentRuling: '', qa: [], fingerprint: 'f'.repeat(64), problems: [], writable: true,
};
const doc = { path: 'codev/state/pending-decisions.md', version: 'v1', items: [item], ruledMarkdown: '', problems: [] };
const host = {
  read: async () => ({ kind: 'document', document: doc }),
  rule: async () => ({ kind: 'error', message: 'read-only' }),
  image: async () => ({ kind: 'not-loaded', message: 'no images' }),
};
function Card() {
  const { ruling, handlers } = views.useRulingState(doc, null, host, () => {});
  return React.createElement(views.DecisionCard, { item, ruling, handlers });
}
`;

/**
 * Plain Node, no DOM (a server build): both entries import, and rendering a card says it needs a
 * browser instead of failing on a missing DOM API or rendering unsanitized markdown.
 */
const SERVER_MJS = `if (typeof DOMParser !== 'undefined' || typeof document !== 'undefined') throw new Error('this step must run with no DOM');
const React = await import('react');
const { renderToString } = await import('react-dom/server');
await import('${VIEWS}/host.js');
const views = await import('${VIEWS}/index.js');
${CARD_FIXTURE}
let refusal = '';
const quiet = console.error;
console.error = () => {};
try {
  renderToString(React.createElement(views.DecisionsHostProvider, { host }, React.createElement(Card)));
} catch (err) {
  refusal = String(err?.message ?? err);
} finally {
  console.error = quiet;
}
if (!/render only in a browser/.test(refusal)) throw new Error('a server render of a card did not say the views need a browser: ' + JSON.stringify(refusal));
console.log('imported both entries with no DOM; a server render says: ' + JSON.stringify(refusal.slice(0, 60)) + '...');
`;

const RENDER_MJS = `import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'https://host.invalid/' });
const touched = [];
const tripwire = (name) => function () { touched.push(name); throw new Error(name + ' was called'); };
for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource']) {
  dom.window[name] = tripwire(name);
}
for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
  Object.defineProperty(dom.window, name, { configurable: true, get: () => { touched.push(name); return undefined; } });
}
Object.defineProperty(dom.window.document, 'cookie', { configurable: true, get: () => { touched.push('document.cookie'); return ''; }, set: () => touched.push('document.cookie') });
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (!(key in globalThis)) Object.defineProperty(globalThis, key, { configurable: true, get: () => dom.window[key] });
}
for (const key of ['window', 'document', 'navigator', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
  Object.defineProperty(globalThis, key, { configurable: true, get: () => dom.window[key] });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

for (const sheet of ${JSON.stringify(WORKSPACE_VIEWS_STYLES)}) {
  const style = dom.window.document.createElement('style');
  style.textContent = readFileSync(fileURLToPath(import.meta.resolve('${VIEWS}/' + sheet)), 'utf8');
  dom.window.document.head.append(style);
  if (style.sheet.cssRules.length === 0) throw new Error(sheet + ' has no rules');
}

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const hostModule = await import('${VIEWS}/host.js');
if (hostModule.DECISIONS_API !== ${DECISIONS_API}) throw new Error('host.js exports DECISIONS_API ' + hostModule.DECISIONS_API + ', not ${DECISIONS_API}');
const views = await import('${VIEWS}/index.js');

${CARD_FIXTURE}const root = createRoot(dom.window.document.getElementById('root'));
await React.act(async () => {
  root.render(React.createElement(views.DecisionsHostProvider, { host }, React.createElement(Card)));
});

const card = dom.window.document.querySelector('article.decisions-card');
if (!card) throw new Error('no card was rendered');
const text = card.textContent ?? '';
for (const expected of ['ship-it', 'Ship the views?', 'Decisions', 'ship', 'hold']) {
  if (!text.includes(expected)) throw new Error('the card does not show ' + JSON.stringify(expected) + ': ' + text);
}
await React.act(async () => root.unmount());
if (touched.length > 0) throw new Error('the views reached past their host: ' + touched.join(', '));
console.log('rendered one card: ' + JSON.stringify(text.slice(0, 80)) + '; nothing fetched or stored');
`;

const tarballs = process.argv.slice(2).map((target) => resolve(target));
if (tarballs.length === 0) {
  console.error('Usage: node scripts/verify-workspace-views.mjs <codev tarball> [...its workspace dependencies\' tarballs]');
  process.exit(1);
}
for (const tarball of tarballs) {
  if (!existsSync(tarball)) {
    console.error(`No such tarball: ${tarball}`);
    process.exit(1);
  }
}

const project = mkdtempSync(join(tmpdir(), 'codev-workspace-views-'));
/** npm through a shell on Windows, where it is a `.cmd` shim; Node itself never through one. */
const runNpm = (args) => execFileSync('npm', args, { cwd: project, stdio: 'inherit', shell: process.platform === 'win32' });
const runNode = (args) => execFileSync(process.execPath, args, { cwd: project, stdio: 'inherit' });

try {
  writeFileSync(join(project, 'package.json'), `${JSON.stringify({ name: 'views-consumer', private: true, type: 'module' }, null, 2)}\n`);
  console.log(`Installing ${tarballs.length} tarball(s) and React into ${project}, install scripts off...`);
  runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', ...tarballs, ...CONSUMER_PACKAGES]);

  const folder = join(project, 'node_modules', '@cluesmith', 'codev', WORKSPACE_VIEWS_DIR);
  const shipped = [
    ...WORKSPACE_VIEWS_ENTRIES.flatMap((entry) => [entry, entry.replace(/\.js$/, '.d.ts')]),
    ...WORKSPACE_VIEWS_STYLES,
    'README.md',
  ];
  const missing = shipped.filter((file) => !existsSync(join(folder, file)));
  if (missing.length > 0) throw new Error(`the installed folder lacks ${missing.join(', ')}`);
  const manifest = JSON.parse(readFileSync(join(project, 'node_modules', '@cluesmith', 'codev', 'package.json'), 'utf8'));
  if (manifest.exports !== undefined) throw new Error('@cluesmith/codev has an exports map; the folder is imported by its file paths');

  writeFileSync(join(project, 'consumer.ts'), CONSUMER_TS);
  writeFileSync(join(project, 'tsconfig.json'), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
  console.log('Type-checking a consumer against the folder\'s declarations...');
  runNode([join(project, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json']);

  writeFileSync(join(project, 'server.mjs'), SERVER_MJS);
  console.log('Importing the views in plain Node, with no DOM...');
  runNode(['server.mjs']);

  writeFileSync(join(project, 'render.mjs'), RENDER_MJS);
  console.log('Rendering one card in jsdom...');
  runNode(['render.mjs']);
  console.log('\nworkspace-views pack check passed.');
  rmSync(project, { recursive: true, force: true });
} catch (err) {
  console.error(`\nworkspace-views pack check FAILED: ${err.message}`);
  console.error(`The consumer project is kept for a look: ${project}`);
  process.exitCode = 1;
}
