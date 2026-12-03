/**
 * Regression test for Bugfix #430: Tower Restart button kills all terminals
 *
 * The Restart button in tower.html called the stop API, which kills all terminals (architect +
 * builders + shells). Spec 2045 removed Stop and Restart from the page altogether: stopping and
 * restarting a workspace are asked of the Site Manager, or done with `afx`. What this test still
 * guards is the scar: nothing on the page stops a workspace.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Bugfix #430: the Tower page never stops a workspace', () => {
  const towerHtmlPath = path.resolve(
    import.meta.dirname,
    '../../../templates/tower.html'
  );

  it('tower.html exists', () => {
    expect(fs.existsSync(towerHtmlPath)).toBe(true);
  });

  it('has no restartInstance or stopInstance, and never calls api/stop', () => {
    const html = fs.readFileSync(towerHtmlPath, 'utf-8');
    expect(html).not.toContain('restartInstance');
    expect(html).not.toContain('stopInstance');
    expect(html).not.toContain('api/stop');
  });
});
