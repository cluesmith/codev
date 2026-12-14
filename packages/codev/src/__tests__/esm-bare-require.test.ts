/**
 * This package is ES modules, where `require` exists only if the file makes one with
 * `createRequire`. Vitest supplies a global one, so a bare call passes every unit test and throws
 * in the built package. One such throw, inside a `catch`, hid the framework cache from releases
 * since 3.0.0 (Issue #2291).
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

const SRC = path.resolve(import.meta.dirname, '..');

/** The lines of `code` that use `require` in a file that does not define it. Text inside strings is not code. */
function bareRequireLines(code: string): number[] {
  if (!/\brequire\b/.test(code)) return [];
  const file = ts.createSourceFile('file.ts', code, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  let defined = false;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'require') defined = true;
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : node.expression;
      if (ts.isIdentifier(callee) && callee.text === 'require') {
        lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return defined ? [] : lines;
}

describe('require in ES modules', () => {
  it('finds a bare call, and not one made with createRequire or written in a string', () => {
    expect(bareRequireLines("try {\n  require('node:os');\n} catch {}")).toEqual([2]);
    expect(bareRequireLines("require.resolve('three');")).toEqual([1]);
    expect(bareRequireLines("const require = createRequire(import.meta.url);\nrequire('node:os');")).toEqual([]);
    expect(bareRequireLines("const script = `const fs = require('node:fs');`;")).toEqual([]);
  });

  it('no source file has a bare call', () => {
    const files = fs.readdirSync(SRC, { recursive: true, encoding: 'utf-8' })
      .filter((file) => file.endsWith('.ts') && !file.split(path.sep).includes('__tests__'));
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) =>
      bareRequireLines(fs.readFileSync(path.join(SRC, file), 'utf-8')).map((line) => `${file}:${line}`));
    expect(found).toEqual([]);
  }, 30_000);
});
