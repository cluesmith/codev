/**
 * Issue #2108: `afx tower connect`'s flags, through the real command tree.
 *
 * `headless` must reach towerRegister as three states: true (--headless), false
 * (--no-headless) and unset (neither), because unset is what lets it choose
 * device sign-in only when no browser can be opened. Commander leaves it unset
 * only while --headless is declared before --no-headless.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../commands/tower-cloud.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/tower-cloud.js')>()),
  towerRegister: vi.fn(async () => 0),
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(),
    header: vi.fn(), kv: vi.fn(), blank: vi.fn(), debug: vi.fn(),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(`FATAL: ${msg}`);
  }),
}));

import { towerRegister } from '../commands/tower-cloud.js';
import { runAgentFarm } from '../cli.js';

describe('Issue #2108: afx tower connect flags', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(towerRegister).mockClear();
    exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('__exit__'); }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The options towerRegister got for these flags. */
  async function connectWith(...flags: string[]) {
    await expect(runAgentFarm(['tower', 'connect', ...flags])).rejects.toThrow('__exit__');
    expect(exit).toHaveBeenCalledWith(0);
    return vi.mocked(towerRegister).mock.calls[0][0]!;
  }

  it('neither flag leaves headless unset, so towerRegister decides', async () => {
    expect((await connectWith()).headless).toBeUndefined();
  });

  it('--headless and --no-headless force each flow', async () => {
    expect((await connectWith('--headless')).headless).toBe(true);
    vi.mocked(towerRegister).mockClear();
    expect((await connectWith('--no-headless')).headless).toBe(false);
  });

  it('--name reaches towerRegister', async () => {
    expect(await connectWith('--name', 'lab-box')).toMatchObject({ name: 'lab-box' });
  });

  it("Spec 2402: --deny-coordinator reaches towerRegister, and its exit status is the command's", async () => {
    expect(await connectWith('--deny-coordinator')).toMatchObject({ denyCoordinator: true });
    vi.mocked(towerRegister).mockClear();
    vi.mocked(towerRegister).mockResolvedValueOnce(1);
    await expect(runAgentFarm(['tower', 'connect'])).rejects.toThrow('__exit__');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("Spec 2402: --allow-coordinator and connect's --a-human-explicitly-approved-this are unknown options", async () => {
    for (const flag of ['--allow-coordinator', '--a-human-explicitly-approved-this']) {
      exit.mockClear();
      await expect(runAgentFarm(['tower', 'connect', flag]), flag).rejects.toThrow('__exit__');
      expect(towerRegister, flag).not.toHaveBeenCalled();
      expect(exit, flag).toHaveBeenCalledWith(1);
    }
  });

  it('--name with --reauth is refused before anything runs', async () => {
    await expect(runAgentFarm(['tower', 'connect', '--name', 'lab-box', '--reauth'])).rejects.toThrow('__exit__');
    expect(towerRegister).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalledWith(0);
  });
});
