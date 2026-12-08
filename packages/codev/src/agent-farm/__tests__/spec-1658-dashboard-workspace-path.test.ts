/**
 * Spec 1658, finding M8: the Tower page's workspace buttons embedded the workspace path in a
 * single-quoted JS string inside an inline onclick. escapeHtml leaves backslashes alone, so JS read a
 * Windows path's `\r`, `\t`, ... as escape sequences: Start got a drive-relative path. The path now
 * rides a data-workspace-path attribute, read back through this.dataset.
 *
 * Spec 2045 removed Home's cards (Stop, Restart, + Create, copy path); the one inline handler left
 * that takes a path is the escape hatch's Start (on Overview) (`machineHatchHtml`). The test renders it
 * from tower.html and checks the markup, without a DOM.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const towerHtmlPath = path.resolve(import.meta.dirname, '../../../templates/tower.html');

function loadHatch(): (instances: Array<Record<string, unknown>>) => string {
  const html = fs.readFileSync(towerHtmlPath, 'utf-8');
  const sources = ['escapeHtml', 'relUrl', 'machineHatchHtml'].map((name) => {
    const match = html.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}`));
    expect(match, name).not.toBeNull();
    return match![0];
  });
  // Issue #2060: the hatch words a workspace with the page's noun.
  const noun = html.match(/const MACHINE_NOUN = [^;]*;/);
  expect(noun, 'MACHINE_NOUN').not.toBeNull();
  return new Function(`${noun![0]}\n${sources.join('\n')}\nreturn machineHatchHtml;`)() as (instances: Array<Record<string, unknown>>) => string;
}

/** The value a browser's dataset returns for an attribute escapeHtml wrote. */
function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const WINDOWS_PATH = "C:\\src\\tools\\it's\\project";

function instance(running: boolean): Record<string, unknown> {
  return {
    workspacePath: WINDOWS_PATH,
    workspaceName: 'project',
    running,
    proxyUrl: '/workspace/abc/',
  };
}

function renderAll(): string {
  return loadHatch()([instance(true), instance(false), instance(false)]);
}

describe('Spec 1658 M8: the Tower page carries a workspace path in a data attribute', () => {
  it('no onclick embeds the workspace path in a JS string literal', () => {
    const markup = renderAll();
    const handlers = [...markup.matchAll(/onclick="([^"]*)"/g)].map((m) => m[1]);
    expect(handlers.length).toBeGreaterThan(0);
    for (const handler of handlers) {
      expect(handler).not.toContain('tools');
    }
  });

  it("the hatch's Start reads this.dataset.workspacePath", () => {
    expect(renderAll()).toContain('launchPath(this.dataset.workspacePath)');
  });

  it('a backslash path written as data-workspace-path reads back unchanged', () => {
    const markup = renderAll();
    const values = [...markup.matchAll(/data-workspace-path="([^"]*)"/g)].map((m) => m[1]);
    expect(values).toHaveLength(2);
    for (const value of values) {
      expect(decodeAttribute(value)).toBe(WINDOWS_PATH);
    }
  });
});
