/**
 * Issue #2201: `codev doctor` reads the environment of every shellper to find Claude Code
 * markers. A shellper is a process by what it runs: an agent whose prompt names
 * `shellper-main.js` is not one, nor is a program that is not node, so their environments are
 * not read as a shellper's. Doctor reads the census, both of its `ps` reads.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { forceHostPlatform } from './helpers/host-platform.js';

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, execFile: vi.fn() };
});

const { findShellperPids } = await import('../commands/doctor.js');

describe("#2201: codev doctor's shellper search", () => {
  beforeEach(() => {
    forceHostPlatform('darwin');
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  /** `ps` answering the census's table and its second read, each process's program. */
  function simulateCensus(table: string, programs: string): void {
    vi.mocked(execFile).mockImplementation(((_cmd: string, args: readonly string[], ...rest: unknown[]) => {
      const callback = rest[rest.length - 1] as (err: Error | null, stdout: string) => void;
      callback(null, args.includes('pid=,ucomm=') ? programs : table);
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);
  }

  it('lists the shellpers, not the agent whose prompt names the script, nor a program that is not node', async () => {
    const wt = '/ws/.builders/bugfix-1813';
    const config = JSON.stringify({ command: '/bin/bash', cwd: wt, socketPath: '/home/me/.codev/run/s.sock' });
    const prompt = `Fix isShellper: node /opt/codev/dist/terminal/shellper-main.js {"cwd":"${wt}"} ${'x'.repeat(21_000)} then open the PR.`;
    simulateCensus(
      [
        `  12345     1     1 /usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${config}`,
        `  12346     1     1 claude --model opus --settings /home/me/settings.json ${prompt}`,
        `  12347     1     1 /usr/local/bin/helper launch /usr/bin/node /opt/codev/shellper-main.js ${config}`,
        `    101     1     1 /bin/bash ${wt}/.builder-start.sh`,
        '',
      ].join('\n'),
      '12345 node\n12346 claude\n12347 helper\n  101 bash\n',
    );
    expect(await findShellperPids()).toEqual([12345]);
    expect(vi.mocked(execFile)).toHaveBeenCalledWith('ps', ['-A', '-o', 'pid=,ucomm='], expect.anything(), expect.any(Function));
  });

  it('lists none when the census cannot be read', async () => {
    vi.mocked(execFile).mockImplementation(((_cmd: string, _args: readonly string[], ...rest: unknown[]) => {
      (rest[rest.length - 1] as (err: Error | null, stdout: string) => void)(new Error('ps failed'), '');
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);
    expect(await findShellperPids()).toEqual([]);
  });
});
