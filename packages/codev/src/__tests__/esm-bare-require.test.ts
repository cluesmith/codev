/**
 * Most packages here are ES modules, where `require` exists only if the file makes one with
 * `createRequire`. Vitest supplies a global one, so a bare call passes every unit test and throws
 * in the built code. One such throw, inside a `catch`, hid the framework cache from releases
 * since 3.0.0 (Issue #2291).
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

const REPO = path.resolve(import.meta.dirname, '../../../..');

/** The lines of `code` that use `require` in a file that does not define it. Text inside strings is not code. */
function bareRequireLines(code: string, name = 'file.ts'): number[] {
  if (!/\brequire\b/.test(code)) return [];
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true);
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

  it('no ES module package has a bare call in its source', () => {
    const sources = ['packages', 'apps']
      .flatMap((group) => fs.readdirSync(path.join(REPO, group)).map((name) => path.join(group, name)))
      .filter((dir) => fs.existsSync(path.join(REPO, dir, 'package.json')) && fs.existsSync(path.join(REPO, dir, 'src')))
      .filter((dir) => JSON.parse(fs.readFileSync(path.join(REPO, dir, 'package.json'), 'utf-8')).type === 'module')
      .map((dir) => path.join(dir, 'src'));
    expect(sources).toEqual(expect.arrayContaining(['codev', 'core', 'sdk'].map((name) => path.join('packages', name, 'src'))));

    const files = sources.flatMap((src) => fs.readdirSync(path.join(REPO, src), { recursive: true, encoding: 'utf-8' })
      .filter((file) => /\.tsx?$/.test(file) && !file.split(path.sep).includes('__tests__'))
      .map((file) => path.join(src, file)));
    const found = files.flatMap((file) =>
      bareRequireLines(fs.readFileSync(path.join(REPO, file), 'utf-8'), file).map((line) => `${file}:${line}`));
    expect(found).toEqual([]);
  }, 30_000);
});
