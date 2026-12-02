/**
 * Spec 1595: agent-state changes coalesce into one `overview-changed` per
 * workspace per window.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  coalesceAgentStateChanges,
  AGENT_STATE_BROADCAST_DELAY_MS,
  AGENT_STATE_TIMESTAMP_BROADCAST_MS,
} from '../broadcast.js';

describe('coalesceAgentStateChanges', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('collapses a burst into one trailing notification per workspace', () => {
    const notify = vi.fn();
    const onChange = coalesceAgentStateChanges(notify);

    onChange({ workspacePath: '/a', agentId: 'builder-spir-1' });
    onChange({ workspacePath: '/a', agentId: 'builder-spir-2' });
    onChange({ workspacePath: '/b', agentId: 'main' });
    expect(notify).not.toHaveBeenCalled();

    vi.advanceTimersByTime(AGENT_STATE_BROADCAST_DELAY_MS);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith('/a');
    expect(notify).toHaveBeenCalledWith('/b');
  });

  it('notifies again for a change after the window closed', () => {
    const notify = vi.fn();
    const onChange = coalesceAgentStateChanges(notify, { transitionMs: 100 });

    onChange({ workspacePath: '/a', agentId: 'main' });
    vi.advanceTimersByTime(100);
    onChange({ workspacePath: '/a', agentId: 'main' });
    vi.advanceTimersByTime(100);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  // Issue #2036: a tool call while already working moves only `activityAt`.
  describe('timestamp-only changes', () => {
    const tick = (workspacePath: string) => ({ workspacePath, agentId: 'main', timestampOnly: true });
    const transition = (workspacePath: string) => ({ workspacePath, agentId: 'main', timestampOnly: false });

    it('collapse a burst into one notification at the slow window', () => {
      const notify = vi.fn();
      const onChange = coalesceAgentStateChanges(notify);

      for (let i = 0; i < 50; i++) {
        onChange(tick('/a'));
        vi.advanceTimersByTime(200);
      }
      // 10 s of tool calls: nothing yet.
      expect(notify).not.toHaveBeenCalled();
      vi.advanceTimersByTime(AGENT_STATE_TIMESTAMP_BROADCAST_MS - 10_000);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith('/a');
    });

    it('a transition notifies at the fast window and cancels the pending timestamp notification', () => {
      const notify = vi.fn();
      const onChange = coalesceAgentStateChanges(notify);

      onChange(tick('/a'));
      vi.advanceTimersByTime(5_000);
      onChange(transition('/a'));
      vi.advanceTimersByTime(AGENT_STATE_BROADCAST_DELAY_MS);
      expect(notify).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(AGENT_STATE_TIMESTAMP_BROADCAST_MS);
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('regression guard: a needs-input, idle or dead transition during a pending timestamp window still notifies promptly', () => {
      // Each of these reaches the coalescer as a transition: the store flags a change of
      // activity (needs-input, idle) as not timestamp-only, and liveness emits with no flag.
      const changes = [
        { workspacePath: '/a', agentId: 'main', timestampOnly: false },
        { workspacePath: '/a', agentId: 'builder-spir-1' },
      ];
      for (const change of changes) {
        const notify = vi.fn();
        const onChange = coalesceAgentStateChanges(notify);
        onChange(tick('/a'));
        vi.advanceTimersByTime(1_000);
        onChange(change);
        vi.advanceTimersByTime(AGENT_STATE_BROADCAST_DELAY_MS);
        expect(notify).toHaveBeenCalledTimes(1);
      }
    });

    it('a timestamp-only change during a pending transition rides the transition', () => {
      const notify = vi.fn();
      const onChange = coalesceAgentStateChanges(notify);

      onChange(transition('/a'));
      onChange(tick('/a'));
      vi.advanceTimersByTime(AGENT_STATE_BROADCAST_DELAY_MS);
      expect(notify).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(AGENT_STATE_TIMESTAMP_BROADCAST_MS);
      expect(notify).toHaveBeenCalledTimes(1);
    });

    it('workspaces are independent', () => {
      const notify = vi.fn();
      const onChange = coalesceAgentStateChanges(notify);

      onChange(tick('/a'));
      onChange(transition('/b'));
      vi.advanceTimersByTime(AGENT_STATE_BROADCAST_DELAY_MS);
      expect(notify).toHaveBeenCalledWith('/b');
      expect(notify).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(AGENT_STATE_TIMESTAMP_BROADCAST_MS);
      expect(notify).toHaveBeenCalledTimes(2);
      expect(notify).toHaveBeenLastCalledWith('/a');
    });
  });
});
