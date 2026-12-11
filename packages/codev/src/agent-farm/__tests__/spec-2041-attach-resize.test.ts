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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const warn = vi.fn();
const error = vi.fn();
vi.mock('../utils/logger.js', () => ({
  logger: { warn: (...a: unknown[]) => warn(...a), error: (...a: unknown[]) => error(...a), info: vi.fn(), blank: vi.fn(), success: vi.fn(), kv: vi.fn() },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

import {
  ATTACH_RELEASE_WAIT_MS,
  ATTACH_TYPING_TAKE_INTERVAL_MS,
  attachResizer,
  attachViewerId,
  releaseThroughTower,
  resizeThroughTower,
  type TowerResizeOutcome,
} from '../commands/attach.js';
import { isAttachViewerId } from '../../terminal/size-holder.js';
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
    await attachResizer(direct, tower).resize(120, 36);
    expect(tower).toHaveBeenCalledWith(120, 36);
    expect(direct).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('Tower not reachable: the shellper is resized directly every time, and it says so once', async () => {
    const direct = vi.fn();
    const { resize } = attachResizer(direct, towerAnswering({ direct: 'Tower is not running' }, { direct: 'Tower is not running' }));
    await resize(120, 36);
    await resize(100, 30);
    expect(direct.mock.calls).toEqual([[120, 36], [100, 30]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('Tower is not running, so this terminal resized the session directly');
    expect(error).not.toHaveBeenCalled();
  });

  it('Tower refuses: the error once, and the shellper is never resized behind its back', async () => {
    const direct = vi.fn();
    const { resize } = attachResizer(direct, towerAnswering({ refused: 'Session x did not accept the resize' }, { refused: 'again' }));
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
    const { resize } = attachResizer(direct, tower);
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
    const { resize } = attachResizer(vi.fn(), tower);
    const first = resize(120, 36);
    const second = resize(90, 30);
    release();
    await Promise.all([first, second]);
    expect(seen).toEqual(['120x36', '90x30']);
  });

  it('without a way to reach Tower, it resizes the shellper as before', async () => {
    const direct = vi.fn();
    await attachResizer(direct).resize(120, 36);
    expect(direct).toHaveBeenCalledWith(120, 36);
  });
});

describe("Spec 2041 — Tower's answer to a resize", () => {
  function clientAnswering(result: Awaited<ReturnType<TowerClient['request']>>) {
    const request = vi.fn(async () => result);
    return { client: { request } as unknown as TowerClient, request };
  }

  it('posts the size to the terminal resize route, as a take by this attach run; a 200 is resized', async () => {
    const { client, request } = clientAnswering({ ok: true, status: 200, data: {} });
    expect(await resizeThroughTower(client, 'term 1', '4242-ab12')(120, 36)).toBe('resized');
    expect(request).toHaveBeenCalledWith('/api/terminals/term%201/resize', {
      method: 'POST',
      body: JSON.stringify({ cols: 120, rows: 36, viewer: '4242-ab12', kind: 'attach' }),
    });
  });

  it('a refused connection is Tower not running: resize directly', async () => {
    const { client } = clientAnswering({ ok: false, status: 0, error: 'Tower not running', connectionRefused: true });
    expect(await resizeThroughTower(client, 't', 'v')(120, 36)).toEqual({ direct: 'Tower is not running' });
  });

  it('a 404 is a session Tower does not hold, so it has no mirror of it: resize directly', async () => {
    const { client } = clientAnswering({ ok: false, status: 404, error: 'Session t not found' });
    expect(await resizeThroughTower(client, 't', 'v')(120, 36)).toEqual({ direct: 'Tower does not hold this session' });
  });

  it("Tower's error is a refusal, with its message", async () => {
    const { client } = clientAnswering({ ok: false, status: 409, error: 'Session t did not accept the resize' });
    expect(await resizeThroughTower(client, 't', 'v')(120, 36)).toEqual({ refused: 'Session t did not accept the resize' });
  });

  it('a timeout is a refusal: Tower may be there, with a mirror to keep in step', async () => {
    const { client } = clientAnswering({ ok: false, status: 0, error: 'Request timeout' });
    expect(await resizeThroughTower(client, 't', 'v')(120, 36)).toEqual({ refused: 'Request timeout' });
  });
});

describe('Spec 2202 — afx attach holds the size while attached, and lets go when it leaves', () => {
  /** A release whose answer the test decides. */
  function deferredRelease() {
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const release = vi.fn(() => new Promise<void>((res, rej) => { resolve = res; reject = rej; }));
    return { release, resolve: () => resolve(), reject: (err: Error) => reject(err) };
  }

  it('an attach run names itself by an id Tower accepts, a new one each run', () => {
    const a = attachViewerId();
    const b = attachViewerId();
    expect(a).toMatch(new RegExp(`^${process.pid}-[0-9a-f]{12}$`));
    expect(isAttachViewerId(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  describe('typing takes the size through Tower, at most once a second', () => {
    it('sends a take on the first key and none until a second has passed', async () => {
      let now = 10_000;
      const tower = vi.fn(async (): Promise<TowerResizeOutcome> => 'resized');
      const sizer = attachResizer(vi.fn(), tower, { clock: () => now });
      sizer.typed(120, 36);
      sizer.typed(120, 36);
      now += ATTACH_TYPING_TAKE_INTERVAL_MS - 1;
      sizer.typed(120, 36);
      now += 1;
      sizer.typed(120, 36);
      await sizer.resize(120, 36); // waits for the queue
      expect(tower.mock.calls).toEqual([[120, 36], [120, 36], [120, 36]]);
    });

    it('never resizes the shellper directly, and stops while Tower does not hold the session', async () => {
      let now = 0;
      const direct = vi.fn();
      const tower = vi.fn(async (): Promise<TowerResizeOutcome> => ({ direct: 'Tower does not hold this session' }));
      const sizer = attachResizer(direct, tower, { clock: () => now });
      sizer.typed(120, 36);
      await sizer.resize(120, 36).catch(() => {});
      direct.mockClear();
      tower.mockClear();
      now += 5 * ATTACH_TYPING_TAKE_INTERVAL_MS;
      sizer.typed(120, 36);
      expect(tower).not.toHaveBeenCalled();
      expect(direct).not.toHaveBeenCalled();
      // A window resize reaching Tower again lets typing take the size again.
      tower.mockResolvedValueOnce('resized');
      await sizer.resize(100, 30);
      now += 5 * ATTACH_TYPING_TAKE_INTERVAL_MS;
      sizer.typed(100, 30);
      await sizer.resize(100, 30);
      expect(tower.mock.calls.slice(0, 2)).toEqual([[100, 30], [100, 30]]);
    });

    it('a typed take Tower answered `direct` resizes nothing and says nothing about resizing directly', async () => {
      const direct = vi.fn();
      const tower = vi.fn(async (): Promise<TowerResizeOutcome> => ({ direct: 'Tower is not running' }));
      const sizer = attachResizer(direct, tower);
      sizer.typed(120, 36);
      await new Promise((resolve) => setTimeout(resolve, 0)); // the take has been answered
      expect(tower).toHaveBeenCalledTimes(1);
      expect(direct).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    it('without a way to reach Tower, typing sends nothing', async () => {
      const direct = vi.fn();
      const sizer = attachResizer(direct);
      sizer.typed(120, 36);
      await sizer.leave();
      expect(direct).not.toHaveBeenCalled();
    });
  });

  describe('leaving tells Tower, after every take before it, within a second', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('releases once a take reached Tower, after that take, and says nothing', async () => {
      const order: string[] = [];
      let answerTake!: () => void;
      const tower = vi.fn(() => new Promise<TowerResizeOutcome>((resolve) => { answerTake = () => { order.push('take'); resolve('resized'); }; }));
      const release = vi.fn(async () => { order.push('release'); });
      const sizer = attachResizer(vi.fn(), tower, { release });
      void sizer.resize(120, 36);
      const left = sizer.leave();
      await Promise.resolve();
      expect(release).not.toHaveBeenCalled();
      answerTake();
      await left;
      expect(order).toEqual(['take', 'release']);
      expect(warn).not.toHaveBeenCalled();
    });

    it('releases when Tower refused a take: it may still hold this run', async () => {
      const release = vi.fn(async () => {});
      const sizer = attachResizer(vi.fn(), vi.fn(async (): Promise<TowerResizeOutcome> => ({ refused: 'Request timeout' })), { release });
      await sizer.resize(120, 36);
      await sizer.leave();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('sends no release after the direct fallback: Tower never held this run', async () => {
      const release = vi.fn(async () => {});
      const sizer = attachResizer(vi.fn(), vi.fn(async (): Promise<TowerResizeOutcome> => ({ direct: 'Tower is not running' })), { release });
      await sizer.resize(120, 36);
      await sizer.resize(100, 30);
      await sizer.leave();
      expect(release).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1); // only the direct-resize notice
    });

    it('sends no release when no take was ever sent', async () => {
      const release = vi.fn(async () => {});
      await attachResizer(vi.fn(), vi.fn(), { release }).leave();
      expect(release).not.toHaveBeenCalled();
    });

    it('a release that hangs is cut off at one second, and says Tower was not told', async () => {
      vi.useFakeTimers();
      const { release } = deferredRelease();
      const sizer = attachResizer(vi.fn(), vi.fn(async (): Promise<TowerResizeOutcome> => 'resized'), { release });
      await sizer.resize(120, 36);
      let done = false;
      const left = sizer.leave().then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(ATTACH_RELEASE_WAIT_MS - 1);
      expect(release).toHaveBeenCalledTimes(1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await left;
      expect(done).toBe(true);
      expect(warn).toHaveBeenCalledWith(
        `Tower was not told this terminal left (no answer within ${ATTACH_RELEASE_WAIT_MS} ms); the size it held is let go within 10 minutes`,
      );
    });

    it('a take still unanswered counts against the same second', async () => {
      vi.useFakeTimers();
      const release = vi.fn(async () => {});
      const sizer = attachResizer(vi.fn(), vi.fn(() => new Promise<TowerResizeOutcome>(() => {})), { release });
      void sizer.resize(120, 36);
      const left = sizer.leave();
      await vi.advanceTimersByTimeAsync(ATTACH_RELEASE_WAIT_MS);
      await left;
      expect(release).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('a release Tower refused says so', async () => {
      const release = vi.fn(async () => { throw new Error('Tower answered 500'); });
      const sizer = attachResizer(vi.fn(), vi.fn(async (): Promise<TowerResizeOutcome> => 'resized'), { release });
      await sizer.resize(120, 36);
      await sizer.leave();
      expect(warn).toHaveBeenCalledWith(
        'Tower was not told this terminal left (Tower answered 500); the size it held is let go within 10 minutes',
      );
    });

    it('sends no take after leaving, and leaves once', async () => {
      const tower = vi.fn(async (): Promise<TowerResizeOutcome> => 'resized');
      const release = vi.fn(async () => {});
      const sizer = attachResizer(vi.fn(), tower, { release });
      await sizer.resize(120, 36);
      await sizer.leave();
      await sizer.resize(100, 30);
      sizer.typed(100, 30);
      await sizer.leave();
      expect(tower).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  describe("Tower's answer to a release", () => {
    function clientAnswering(result: Awaited<ReturnType<TowerClient['request']>>) {
      const request = vi.fn(async () => result);
      return { client: { request } as unknown as TowerClient, request };
    }

    it('deletes this run from the terminal\'s viewers, waiting at most the release wait', async () => {
      const { client, request } = clientAnswering({ ok: true, status: 204 });
      await expect(releaseThroughTower(client, 'term 1', '4242-ab12')()).resolves.toBeUndefined();
      expect(request).toHaveBeenCalledWith('/api/terminals/term%201/viewers/4242-ab12', { method: 'DELETE' }, ATTACH_RELEASE_WAIT_MS);
    });

    it('nothing listening, or a terminal Tower no longer has, leaves nothing held', async () => {
      await expect(releaseThroughTower(clientAnswering({ ok: false, status: 0, error: 'Tower not running', connectionRefused: true }).client, 't', 'v')()).resolves.toBeUndefined();
      await expect(releaseThroughTower(clientAnswering({ ok: false, status: 404, error: 'Session t not found' }).client, 't', 'v')()).resolves.toBeUndefined();
    });

    it('anything else is not confirmed, with why', async () => {
      await expect(releaseThroughTower(clientAnswering({ ok: false, status: 0, error: 'Request timeout' }).client, 't', 'v')()).rejects.toThrow('Request timeout');
      await expect(releaseThroughTower(clientAnswering({ ok: false, status: 500, error: '' }).client, 't', 'v')()).rejects.toThrow('Tower answered 500');
    });
  });
});
