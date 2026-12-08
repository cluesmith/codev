// Experiment 2122: the server half's two pure parts, the transcript allowlist and the hook reply
// shapes. EXPERIMENT CODE.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../state.js', () => ({ getArchitects: vi.fn(() => []), getBuilder: vi.fn(() => null) }));
vi.mock('../tower-terminals.js', () => ({ getTerminalManager: vi.fn(), getWorkspaceTerminals: vi.fn() }));

const { sanitizeEntry, hookOutput } = await import('./chat-wrapper.js');

describe('sanitizeEntry', () => {
  it('drops entries that are not conversation turns', () => {
    expect(sanitizeEntry({ type: 'summary', summary: 'x' })).toBeNull();
    expect(sanitizeEntry({ type: 'system', subtype: 'stop_hook_summary', content: 'x' })).toBeNull();
  });

  it('passes only the block types and fields the page draws', () => {
    const out = sanitizeEntry({
      type: 'assistant',
      uuid: 'u1',
      requestId: 'req_secret',
      message: {
        id: 'm1',
        role: 'assistant',
        model: 'some-model',
        usage: { input_tokens: 5 },
        content: [
          { type: 'text', text: 'hello', citations: [{ url: 'x' }] },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' }, caller: { type: 'direct' } },
          { type: 'thinking', thinking: '', signature: 'sig' },
          { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} },
        ],
      },
    }) as { message: { content: unknown[] } } & Record<string, unknown>;
    expect(out).not.toHaveProperty('requestId');
    expect(out.message).toEqual({
      id: 'm1',
      role: 'assistant',
      content: [
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
        { type: 'thinking', thinking: '' },
      ],
    });
  });

  it('cuts long tool results and replaces image data with a placeholder', () => {
    const long = 'x'.repeat(7000);
    const out = sanitizeEntry({
      type: 'user',
      toolUseResult: { stdout: long },
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: long, extra: 1 },
          { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'image', source: { data: 'AAAA' } }, { type: 'text', text: 'ok' }], is_error: true },
          { type: 'image', source: { type: 'base64', data: 'AAAA' } },
        ],
      },
    }) as { message: { content: Array<Record<string, unknown>> } } & Record<string, unknown>;
    expect(out).not.toHaveProperty('toolUseResult');
    const [first, second, image] = out.message.content;
    expect(Object.keys(first).sort()).toEqual(['content', 'is_error', 'tool_use_id', 'type']);
    expect(String(first.content)).toMatch(/^x{6000}\n… \[1000 more characters\]$/);
    expect(second).toEqual({ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'image' }, { type: 'text', text: 'ok' }], is_error: true });
    expect(image).toEqual({ type: 'image' });
  });
});

describe('hookOutput', () => {
  const question = { kind: 'question' as const, input: { questions: [{ question: 'Q?' }] }, suggestions: null };
  const answers = { answers: { 'Q?': 'No' } };

  it('answers the question tool in the shape of the hook that asked', () => {
    expect(hookOutput({ ...question, hookEvent: 'PreToolUse' }, answers)).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { questions: [{ question: 'Q?' }], answers: { 'Q?': 'No' } } },
    });
    expect(hookOutput({ ...question, hookEvent: 'PermissionRequest' }, answers)).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput: { questions: [{ question: 'Q?' }], answers: { 'Q?': 'No' } } } },
    });
  });

  it('allows, denies or leaves a permission to the terminal', () => {
    const ask = { kind: 'permission' as const, hookEvent: 'PermissionRequest', input: { command: 'ls' }, suggestions: [{ type: 'addRules' }] };
    expect(hookOutput(ask, { behavior: 'allow' })).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    expect(hookOutput(ask, { behavior: 'allow', always: true })).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedPermissions: [{ type: 'addRules' }] } } });
    expect(hookOutput(ask, { behavior: 'deny' })).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } });
    expect(hookOutput(ask, { fallback: true })).toBeNull();
  });
});
