/**
 * Regression test for Bugfix #430: Tower Restart button kills all terminals
 *
 * The Restart button in tower.html called the stop API, which kills all terminals (architect +
 * builders + shells). Spec 2045 removed Stop and Restart from the page altogether. Issue #2061 (the
 * owner's ruling) brought Stop back on each running workspace's row of the Machine view, asked in the row
 * and confirmed before it acts; Restart stays with the Machine Manager and `afx`. What this test still
 * guards is the scar: nothing on the page restarts, and the page's own script never stops a
 * workspace: it posts a stop only from the host function the view's confirmed Stop calls.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Bugfix #430: the Tower page never stops a workspace by itself', () => {
  const towerHtmlPath = path.resolve(
    import.meta.dirname,
    '../../../templates/tower.html'
  );

  it('tower.html exists', () => {
    expect(fs.existsSync(towerHtmlPath)).toBe(true);
  });

  it('has no restartInstance or stopInstance, and no restart', () => {
    const html = fs.readFileSync(towerHtmlPath, 'utf-8');
    expect(html).not.toContain('restartInstance');
    expect(html).not.toContain('stopInstance');
    expect(html).not.toMatch(/api\/[\w/-]*restart/);
  });

  it('posts api/stop only from stopWorkspace, which the page hands the Machine view and never calls itself', () => {
    const html = fs.readFileSync(towerHtmlPath, 'utf-8');
    // One request to the stop route in the whole page, and it is stopWorkspace's.
    expect(html.match(/api\/stop['"`]/g)).toHaveLength(1);
    const post = html.indexOf("postWorkspace('./api/stop'");
    expect(post).toBeGreaterThan(-1);
    const owner = html.slice(0, post).lastIndexOf('function ');
    expect(html.slice(owner, post)).toMatch(/^function stopWorkspace\(workspacePath\) \{/);
    // Nothing in the page calls it: the one `stopWorkspace(` is its definition. It is handed to the
    // host the Machine view is mounted with, whose confirmed Stop is the only caller.
    const calls = [...html.matchAll(/\bstopWorkspace\s*\(/g)].map((m) => html.slice(Math.max(0, m.index - 'function '.length), m.index));
    expect(calls).toEqual(['function ']);
    expect(html).toMatch(/\bstopWorkspace\s*[,}]/);
  });
});
