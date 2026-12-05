/**
 * Bugfix #2084: a workspace file's bytes are served with `nosniff` and a sandboxing content policy,
 * so an SVG opened as a page runs no script in Tower's origin.
 *
 * Each route's response is tested where the route is (tower-routes.test.ts for the file and
 * annotate routes, decisions-routes.test.ts for the Decisions image). This file holds the rule
 * itself, and a guard on the way a route has named a file's type: `getMimeTypeForFile`, the type
 * from a file's name, is called only inside `workspaceFileHeaders`, so a route that takes its type
 * from the name gets the headers with it. The guard does not catch a route that writes a type by
 * hand; none sends workspace bytes that way today.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_FILE_CSP, workspaceFileHeaders } from '../servers/tower-utils.js';

const SRC = path.resolve(import.meta.dirname, '../..');
const TOWER_UTILS = path.join(SRC, 'agent-farm/servers/tower-utils.ts');

describe('workspaceFileHeaders', () => {
  it.each([
    ['evil.svg', 'image/svg+xml'],
    ['pic.PNG', 'image/png'],
    ['doc.pdf', 'application/pdf'],
    ['note.txt', 'text/plain'],
    ['page.html', 'application/octet-stream'],
  ])('gives %s its type, nosniff and the sandboxing policy', (name, type) => {
    expect(workspaceFileHeaders(`/ws/${name}`, 42)).toEqual({
      'Content-Type': type,
      'Content-Length': 42,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': WORKSPACE_FILE_CSP,
    });
  });

  it('runs no script, loads nothing and sandboxes the document', () => {
    const directives = new Map(WORKSPACE_FILE_CSP.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values] as const;
    }));
    expect(directives.get('default-src')).toEqual(["'none'"]);
    expect(directives.get('sandbox')).toEqual([]);
    expect(directives.has('script-src')).toBe(false);
  });
});

/** Every non-test TypeScript file under `src/`. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
  });
}

describe('every route serving a workspace file with a type from its name uses workspaceFileHeaders', () => {
  it('calls getMimeTypeForFile nowhere but inside workspaceFileHeaders', () => {
    const calls = sourceFiles(SRC).flatMap((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return [...text.matchAll(/getMimeTypeForFile\(/g)]
        .filter((m) => !text.slice(Math.max(0, m.index - 'function '.length), m.index).endsWith('function '))
        // Forward slashes on every platform: `path.relative` gives backslashes on Windows.
        .map((m) => ({ file: path.relative(SRC, file).split(path.sep).join('/'), index: m.index }));
    });
    expect(calls.map((c) => c.file)).toEqual(['agent-farm/servers/tower-utils.ts']);

    const utils = fs.readFileSync(TOWER_UTILS, 'utf8');
    const start = utils.indexOf('export function workspaceFileHeaders(');
    // The function's closing brace, with either line ending: a Windows checkout has CR LF.
    const close = utils.slice(start).search(/\r?\n\}\r?\n/);
    expect(close).toBeGreaterThan(-1);
    const end = start + close;
    expect(start).toBeGreaterThan(-1);
    expect(calls[0].index).toBeGreaterThan(start);
    expect(calls[0].index).toBeLessThan(end);
  });
});
