/**
 * Issue #2401: the loader of the terminal's code. One request however many ask while it loads; a failure is
 * not kept, so the next asks again (as `React.lazy` would not); once loaded, it is at hand at once.
 */
import { describe, it, expect, vi } from 'vitest';

const module = vi.hoisted(() => ({ fail: true, evaluated: 0 }));
vi.mock('../../src/components/AgentPane.js', () => {
  module.evaluated += 1;
  if (module.fail) throw new Error('the old file is gone');
  return { AgentPane: function AgentPane() { return null; } };
});

import { loadAgentPane, loadedAgentPane } from '../../src/machine/agentPaneLoader.js';

describe('loadAgentPane', () => {
  it('forgets a failure, asks once for many, and keeps what it loaded', async () => {
    await expect(loadAgentPane()).rejects.toThrow();
    expect(loadedAgentPane()).toBeNull();
    module.fail = false;
    vi.resetModules();
    const [first, second] = [loadAgentPane(), loadAgentPane()];
    expect(first).toBe(second);
    const component = await first;
    expect(component.name).toBe('AgentPane');
    expect(loadedAgentPane()).toBe(component);
    expect(await loadAgentPane()).toBe(component);
    expect(module.evaluated).toBe(2);
  });
});
