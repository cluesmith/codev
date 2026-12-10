/**
 * Issue #2201: `codev doctor` reads the environment of every shellper to find Claude Code
 * markers. A shellper is a process by the script it runs: an agent whose prompt names
 * `shellper-main.js` is not one, so its environment is not read as a shellper's.
 */

import { describe, expect, it, vi } from 'vitest';

const PS_TABLE = { stdout: '' };
const spawnSyncCalls: Array<{ cmd: string; args: string[] }> = [];

vi.mock('../lib/platform/command-launch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/platform/command-launch.js')>();
  const recordingSpawnSync = (cmd: string, args: string[]) => {
    spawnSyncCalls.push({ cmd, args });
    return { status: 0, stdout: PS_TABLE.stdout, stderr: '' };
  };
  return {
    ...actual,
    commandLaunch: () => ({ ...actual.commandLaunch(), spawnSync: recordingSpawnSync }),
  };
});

const { findShellperPids } = await import('../commands/doctor.js');

describe("#2201: codev doctor's shellper search", () => {
  it('lists the shellpers, not the agent whose prompt names the script', () => {
    const wt = '/ws/.builders/bugfix-1813';
    const config = JSON.stringify({ command: '/bin/bash', cwd: wt, socketPath: '/home/me/.codev/run/s.sock' });
    const prompt = `Fix isShellper: node /opt/codev/dist/terminal/shellper-main.js {"cwd":"${wt}"} ${'x'.repeat(21_000)} then open the PR.`;
    PS_TABLE.stdout = [
      `  12345 /usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${config}`,
      `  12346 claude --model opus --settings /home/me/settings.json ${prompt}`,
      `    101 /bin/bash ${wt}/.builder-start.sh`,
      '',
    ].join('\n');
    expect(findShellperPids()).toEqual([12345]);
    expect(spawnSyncCalls.at(-1)).toEqual({ cmd: 'ps', args: ['-ww', '-eo', 'pid=,args='] });
  });
});
