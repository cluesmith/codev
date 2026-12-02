/**
 * Spec 2041 (phase 4, architect's ruling): `afx manager attach` and `afx attach` resize the
 * session through Tower, so Tower's screen mirror follows the attached terminal's size. Measured
 * with real claude: a PTY resized to 120x36 behind an 80x24 mirror read `busy:no-region-end`
 * from its first turn on, so the render gate held mail.
 *
 * Two cases, kept apart: Tower holds no mirror of the session (nothing listening, or it does not
 * know the session): resize the shellper directly and say so once. Tower holding it and refusing:
 * print the error once and never resize the shellper behind Tower's back.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const warn = vi.fn();
const error = vi.fn();
vi.mock('../utils/logger.js', () => ({
  logger: { warn: (...a: unknown[]) => warn(...a), error: (...a: unknown[]) => error(...a), info: vi.fn(), blank: vi.fn(), success: vi.fn(), kv: vi.fn() },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

import { attachResizer, resizeThroughTower, type TowerResizeOutcome } from '../commands/attach.js';
import type { TowerClient } from '../lib/tower-client.js';

beforeEach(() => {
  warn.mockReset();
  error.mockReset();
});

/** A Tower resize that answers each call with the next outcome. */
function towerAnswering(...outcomes: TowerResizeOutcome[]) {
  return vi.fn(async (_cols: number, _rows: number) => outcomes.shift() ?? 'resized');
}

describe('Spec 2041 — the attach client resizes through Tower', () => {
  it('Tower resizes it: the shellper is not resized directly, and nothing is printed', async () => {
    const direct = vi.fn();
    const tower = towerAnswering('resized');
    await attachResizer(direct, tower)(120, 36);
    expect(tower).toHaveBeenCalledWith(120, 36);
    expect(direct).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('Tower not reachable: the shellper is resized directly every time, and it says so once', async () => {
    const direct = vi.fn();
    const resize = attachResizer(direct, towerAnswering({ direct: 'Tower is not running' }, { direct: 'Tower is not running' }));
    await resize(120, 36);
    await resize(100, 30);
    expect(direct.mock.calls).toEqual([[120, 36], [100, 30]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('Tower is not running, so this terminal resized the session directly');
    expect(error).not.toHaveBeenCalled();
  });

  it('Tower refuses: the error once, and the shellper is never resized behind its back', async () => {
    const direct = vi.fn();
    const resize = attachResizer(direct, towerAnswering({ refused: 'Session x did not accept the resize' }, { refused: 'again' }));
    await resize(120, 36);
    await resize(100, 30);
    expect(direct).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toBe('Tower refused to resize the session to 120x36: Session x did not accept the resize; it stays at the size Tower has');
    expect(warn).not.toHaveBeenCalled();
  });

  it('a Tower call that throws is a refusal, and later resizes still run', async () => {
    const direct = vi.fn();
    const tower = vi.fn()
      .mockRejectedValueOnce(new Error('no local key'))
      .mockResolvedValueOnce('resized' as TowerResizeOutcome);
    const resize = attachResizer(direct, tower);
    await resize(120, 36);
    await resize(100, 30);
    expect(tower).toHaveBeenCalledTimes(2);
    expect(direct).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain('no local key');
  });

  it('resizes run in the order the terminal sent them', async () => {
    const seen: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    const tower = vi.fn(async (cols: number, rows: number): Promise<TowerResizeOutcome> => {
      if (cols === 120) await slow;
      seen.push(`${cols}x${rows}`);
      return 'resized';
    });
    const resize = attachResizer(vi.fn(), tower);
    const first = resize(120, 36);
    const second = resize(90, 30);
    release();
    await Promise.all([first, second]);
    expect(seen).toEqual(['120x36', '90x30']);
  });

  it('without a way to reach Tower, it resizes the shellper as before', async () => {
    const direct = vi.fn();
    await attachResizer(direct)(120, 36);
    expect(direct).toHaveBeenCalledWith(120, 36);
  });
});

describe("Spec 2041 — Tower's answer to a resize", () => {
  function clientAnswering(result: Awaited<ReturnType<TowerClient['request']>>) {
    const request = vi.fn(async () => result);
    return { client: { request } as unknown as TowerClient, request };
  }

  it('posts the size to the terminal resize route; a 200 is resized', async () => {
    const { client, request } = clientAnswering({ ok: true, status: 200, data: {} });
    expect(await resizeThroughTower(client, 'term 1')(120, 36)).toBe('resized');
    expect(request).toHaveBeenCalledWith('/api/terminals/term%201/resize', { method: 'POST', body: JSON.stringify({ cols: 120, rows: 36 }) });
  });

  it('a refused connection is Tower not running: resize directly', async () => {
    const { client } = clientAnswering({ ok: false, status: 0, error: 'Tower not running', connectionRefused: true });
    expect(await resizeThroughTower(client, 't')(120, 36)).toEqual({ direct: 'Tower is not running' });
  });

  it('a 404 is a session Tower does not hold, so it has no mirror of it: resize directly', async () => {
    const { client } = clientAnswering({ ok: false, status: 404, error: 'Session t not found' });
    expect(await resizeThroughTower(client, 't')(120, 36)).toEqual({ direct: 'Tower does not hold this session' });
  });

  it("Tower's error is a refusal, with its message", async () => {
    const { client } = clientAnswering({ ok: false, status: 409, error: 'Session t did not accept the resize' });
    expect(await resizeThroughTower(client, 't')(120, 36)).toEqual({ refused: 'Session t did not accept the resize' });
  });

  it('a timeout is a refusal: Tower may be there, with a mirror to keep in step', async () => {
    const { client } = clientAnswering({ ok: false, status: 0, error: 'Request timeout' });
    expect(await resizeThroughTower(client, 't')(120, 36)).toEqual({ refused: 'Request timeout' });
  });
});
