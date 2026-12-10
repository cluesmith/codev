/**
 * Bugfix #2117 — `afx tower stop --force-kill-all-child-processes` picked every shellper on the
 * machine (`pgrep -f shellper-main`), so a force stop of one Tower killed another Tower's
 * sessions. It now picks only the shellpers whose socket is in the stopped Tower's socket
 * directory.
 *
 * The force stop itself is never run here: it would SIGKILL whatever it selects, on the
 * developer's machine. The selection is tested on its own, against a table of fixtures and
 * against the machine's real process table with two stand-in "shellpers" this test starts (and
 * is the only thing it signals).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { shellpersOfTower, towerSocketDir } from '../../terminal/shellper-cmdline.js';
import { listProcessCensus } from '../servers/process-census.js';

const isWindows = process.platform === 'win32';

function shellper(pid: number, socketPath: string): { pid: number; cmdline: string; program: string } {
  return { pid, cmdline: `node /x/dist/terminal/shellper-main.js ${JSON.stringify({ cwd: '/w', socketPath })}`, program: 'node' };
}

describe('bugfix #2117: a force stop picks only its own Tower\'s shellpers', () => {
  it.skipIf(isWindows)('splits a process table by socket directory, with no prefix collision', () => {
    const table = [
      shellper(10, '/scratch/a/run/shellper-1.sock'),
      shellper(11, '/scratch/b/run/shellper-2.sock'),
      shellper(12, '/scratch/a/run2/shellper-3.sock'), // `/run` must not match `/run2`
      { pid: 13, cmdline: 'node something-else.js', program: 'node' },
      shellper(14, '/scratch/a/run/shellper-self.sock'),
      // #2201: a shellper's line whose program was not read is in neither list, and named.
      { ...shellper(15, '/scratch/a/run/shellper-4.sock'), program: undefined },
      // #2201: unread too, but its socket is another Tower's (another user's): not this one's to name.
      { ...shellper(16, '/scratch/b/run/shellper-5.sock'), program: undefined },
    ];
    expect(shellpersOfTower(table, '/scratch/a/run', 14)).toEqual({ ours: [10], others: [11, 12], unread: [15] });
  });

  it('the socket directory is SHELLPER_SOCKET_DIR, else ~/.codev/run (the rule Tower starts with)', () => {
    expect(towerSocketDir({ SHELLPER_SOCKET_DIR: '/scratch/run' })).toBe('/scratch/run');
    expect(towerSocketDir({})).toBe(path.join(os.homedir(), '.codev', 'run'));
  });

  describe.skipIf(isWindows)('against the real process table, with stand-ins this test starts', () => {
    const started: ChildProcess[] = [];
    let root = '';

    afterEach(() => {
      for (const child of started.splice(0)) child.kill('SIGKILL'); // only the stand-ins started below
      if (root) fs.rmSync(root, { recursive: true, force: true });
    });

    /**
     * A process whose command line reads like a shellper of the Tower using `socketDir`: the
     * runtime running a stand-in script named as the shellper's entry script (#2201: a shellper by
     * the script it runs), with its config.
     */
    function standIn(socketDir: string): ChildProcess {
      const script = path.join(root, 'shellper-main.js');
      fs.writeFileSync(script, 'setInterval(() => {}, 1e6);\n');
      const config = JSON.stringify({ cwd: root, socketPath: path.join(socketDir, 'shellper-standin.sock') });
      const child = spawn(process.execPath, [script, config], { stdio: 'ignore' });
      started.push(child);
      return child;
    }

    it("selects the stopped Tower's stand-in only: not the other Tower's, not any other shellper on the machine", async () => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2117-'));
      const dirA = path.join(root, 'tower-a', 'run');
      const dirB = path.join(root, 'tower-b', 'run');
      const a = standIn(dirA);
      const b = standIn(dirB);
      // Wait until both show in the process table.
      let census = await listProcessCensus({ fresh: true });
      for (let i = 0; i < 50 && ![a.pid, b.pid].every((pid) => census.some((e) => e.pid === pid)); i++) {
        await new Promise((r) => setTimeout(r, 100));
        census = await listProcessCensus({ fresh: true });
      }

      const picked = shellpersOfTower(census, dirA);
      expect(picked.ours).toEqual([a.pid]);
      expect(picked.others).toContain(b.pid);
    });
  });
});
