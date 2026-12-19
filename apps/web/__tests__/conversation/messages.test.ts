/**
 * Spec 2136, phase 5: messages in the conversation (R5.2, R5.8). Fixture texts are invented; the
 * frames follow `utils/message-format.ts` and the verdict lines `commands/send.ts`.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  parseAfxSend,
  parsePromptText,
  receivedMessageLine,
  sendVerdict,
  senderName,
  verdictText,
  type AfxMessage,
} from '../../src/conversation/model/messages';
import { buildConversation, type ToolItem } from '../../src/conversation/model/items';
import { assistant, architectFrame, builderFrame, pasted, resetFixtures, taskNotificationText, toolResult, toolUse, user, text } from './fixtures';

beforeEach(() => resetFixtures());

function onlyMessage(value: string, origin: string | undefined = 'human'): AfxMessage {
  const parts = parsePromptText(value, origin);
  expect(parts).toHaveLength(1);
  const [part] = parts;
  if (part.type !== 'message' || part.message.source !== 'afx') throw new Error(`not a frame: ${JSON.stringify(part)}`);
  return part.message;
}

describe("Tower's frames", () => {
  it('reads a builder\'s message: sender, recipient, time and body', () => {
    expect(onlyMessage(builderFrame('builder-spir-12', 'architect', 'Phase 2 is ready.\nSecond line.'))).toEqual({
      source: 'afx',
      from: 'builder-spir-12',
      header: 'BUILDER builder-spir-12 MESSAGE',
      to: 'architect',
      time: '2026-12-09T10:00:00.000Z',
      body: 'Phase 2 is ready.\nSecond line.',
      reply: null,
    });
  });

  it('reads an architect\'s instruction with its reply line, pasted inside <pasted_content>', () => {
    const message = onlyMessage(pasted(architectFrame('builder-1', 'Start phase 3.', 'main')));
    expect(message).toMatchObject({ from: 'architect:main', to: 'builder-1', body: 'Start phase 3.', reply: 'reply: afx send architect "…"' });
  });

  it('accepts the paste tag closed with or without its id', () => {
    const frame = builderFrame('builder-1', 'architect', 'x');
    expect(onlyMessage(`<pasted_content id="3">${frame}</pasted_content>`).body).toBe('x');
    expect(onlyMessage(`<pasted_content id="3">${frame}</pasted_content id="3">`).body).toBe('x');
  });

  it('names every sender form message-format.ts writes', () => {
    expect(senderName('ARCHITECT INSTRUCTION')).toBe('architect');
    expect(senderName('ARCHITECT:review MESSAGE')).toBe('architect:review');
    expect(senderName('BUILDER builder-x MESSAGE')).toBe('builder-x');
    expect(senderName('BUILDER <unknown> MESSAGE')).toBe('an unknown sender');
    expect(senderName('ARCHITECT codev:architect:review INSTRUCTION')).toBe('codev:architect:review');
    expect(senderName('BUILDER codev:builder-spir-12 MESSAGE')).toBe('codev:builder-spir-12');
    expect(senderName('USER via VS Code')).toBe('you, via VS Code');
    expect(senderName('USER via Decisions tab')).toBe('you, via Decisions tab');
    expect(senderName('MACHINE MANAGER MESSAGE')).toBe('Machine Manager');
    expect(senderName('REMOTE, your Tower · afx://mbp/codev:architect:main')).toBe('afx://mbp/codev:architect:main');
  });

  // Spec 2458: a builder's frame to its architect may carry the builder's estimate after MESSAGE.
  // The sender is named the same with or without it; the header keeps it verbatim.
  it("names a builder the same whether or not its header carries its estimate", () => {
    for (const figure of ['0', '40', '100']) {
      expect(senderName(`BUILDER builder-x MESSAGE · ${figure}%`)).toBe('builder-x');
    }
    expect(senderName('BUILDER builder-x MESSAGE')).toBe('builder-x');
  });

  it("reads a builder's frame that carries its estimate: sender, recipient, time and body", () => {
    const frame = '### [BUILDER builder-aspir-2458 MESSAGE · 40% → architect | 2026-12-18T15:55:45.052Z] ###\nPhase 4 is done.\n###############################';
    expect(onlyMessage(frame)).toEqual({
      source: 'afx',
      from: 'builder-aspir-2458',
      header: 'BUILDER builder-aspir-2458 MESSAGE · 40%',
      to: 'architect',
      time: '2026-12-18T15:55:45.052Z',
      body: 'Phase 4 is done.',
      reply: null,
    });
  });

  it("takes a figure off only after MESSAGE or INSTRUCTION, never from a label of its own", () => {
    expect(senderName('REMOTE, your Tower · afx://mbp/codev:architect:main')).toBe('afx://mbp/codev:architect:main');
    expect(senderName('BUILDER builder-x · 40%')).toBe('builder-x · 40%');
    expect(senderName('USER via VS Code · 40%')).toBe('you, via VS Code · 40%');
  });

  it('reads a frame with no verb, and every footer form', () => {
    const viaUi = '### [USER via VS Code → architect | 2026-12-09T10:00:00.000Z] ###\nApprove the gate.\n###############################';
    expect(onlyMessage(viaUi)).toMatchObject({ from: 'you, via VS Code', body: 'Approve the gate.', reply: null });
    const through = '### [BUILDER codev:b-1 MESSAGE → builder-2 | t] ###\nhi\n###############################  (reply through your architect: afx send architect "…")';
    expect(onlyMessage(through).reply).toBe('reply through your architect: afx send architect "…"');
    const none = '### [BUILDER codev:b-1 MESSAGE → builder-2 | t] ###\nhi\n###############################  (no reply address; the sender\'s workspace needs: afx workspace name <name>)';
    expect(onlyMessage(none).reply).toBe("no reply address; the sender's workspace needs: afx workspace name <name>");
  });

  it('keeps a pasted frame whole, whatever lines its body holds', () => {
    const body = 'Results:\n########\n###############################\n<task-notification><summary>quoted</summary></task-notification>\nend of body';
    const frame = `### [BUILDER builder-x MESSAGE → architect | t] ###\n${body}\n###############################`;
    const parts = parsePromptText(pasted(frame), 'human');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: 'message', message: { source: 'afx', from: 'builder-x', body } });
  });

  it('closes a frame only at Tower\'s own footer, counting a frame quoted in its body', () => {
    const quoted = builderFrame('builder-q', 'builder-x', 'the quoted one');
    const outer = `### [ARCHITECT INSTRUCTION → builder-x | t] ###\nA heading rule:\n##########\nForwarded:\n${quoted}\nPlease act on it.\n###############################`;
    const parts = parsePromptText(`${outer}\nmy own words after`, 'human');
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({ type: 'message', message: { from: 'architect', body: expect.stringContaining('Please act on it.') } });
    expect((parts[0] as { message: AfxMessage }).message.body).toContain('builder-q');
    expect(parts[1]).toEqual({ type: 'text', text: 'my own words after' });
  });

  it('takes the last footer when a quoted header has no footer of its own', () => {
    const value = `### [BUILDER b MESSAGE → architect | t] ###\nquoting a header:\n### [BUILDER c MESSAGE → architect | t] ###\n###############################`;
    expect(onlyMessage(value).body).toBe('quoting a header:\n### [BUILDER c MESSAGE → architect | t] ###');
  });

  it('does not take a run of another length for the footer', () => {
    const value = '### [BUILDER b MESSAGE → architect | t] ###\nbody\n####################';
    expect(parsePromptText(value, 'human')).toEqual([{ type: 'text', text: value }]);
  });

  it('reads a paste that is not one whole frame as the person\'s text and the frames in it', () => {
    const parts = parsePromptText(pasted(`notes first\n${builderFrame('b1', 'architect', 'one')}`), 'human');
    expect(parts).toEqual([{ type: 'text', text: 'notes first' }, { type: 'message', message: expect.objectContaining({ from: 'b1' }) }]);
  });

  it('keeps a header with no footer after it as text', () => {
    const value = '### [BUILDER b MESSAGE → architect | t] ###\nno footer follows';
    expect(parsePromptText(value, 'human')).toEqual([{ type: 'text', text: value }]);
  });

  it('splits several frames and the person\'s text between them, in order', () => {
    const value = `Two arrived:\n${builderFrame('b1', 'architect', 'one')}\n\n${builderFrame('b2', 'architect', 'two')}\nthat is all`;
    const parts = parsePromptText(value, 'human');
    expect(parts.map(part => (part.type === 'text' ? part.text : part.message.source === 'afx' ? part.message.from : part.message.source))).toEqual([
      'Two arrived:',
      'b1',
      'b2',
      'that is all',
    ]);
  });
});

describe('task notifications', () => {
  it('heads a notification from its summary, keeping its status and body', () => {
    const [part] = parsePromptText(taskNotificationText('Background build finished', 'completed'), 'task-notification');
    expect(part).toEqual({
      type: 'message',
      message: {
        source: 'task',
        summary: 'Background build finished',
        status: 'completed',
        body: expect.stringContaining('<summary>Background build finished</summary>'),
      },
    });
  });

  it('falls back to the status, then to the first line', () => {
    const [byStatus] = parsePromptText('<task-notification><status>failed</status></task-notification>', 'task-notification');
    expect(byStatus).toMatchObject({ message: { summary: 'failed' } });
    const [byLine] = parsePromptText('<task-notification>\nSomething ended\n</task-notification>', 'task-notification');
    expect(byLine).toMatchObject({ message: { summary: 'Something ended', status: null } });
  });
});

describe('origins (R5.8)', () => {
  it('reads text of a human origin as the person\'s, and of any other origin as injected', () => {
    expect(parsePromptText('plain', 'human')).toEqual([{ type: 'text', text: 'plain' }]);
    expect(parsePromptText('plain', undefined)).toEqual([{ type: 'text', text: 'plain' }]);
    expect(parsePromptText('plain', 'coordinator')).toEqual([
      { type: 'message', message: { source: 'injected', origin: 'coordinator', text: 'plain' } },
    ]);
  });

  it('tells a message recorded as origin.kind human by its frame', () => {
    const model = buildConversation([user([text(pasted(builderFrame('builder-x', 'architect', 'Ready.')))], { origin: { kind: 'human' } })]);
    expect(model.items[0]).toMatchObject({ kind: 'message', origin: 'human' });
  });
});

describe("the agent's own afx send", () => {
  it('reads the recipient and the message, in either quote', () => {
    expect(parseAfxSend('afx send architect "Phase 2 ready"')).toEqual({ to: 'architect', message: 'Phase 2 ready', messageFile: null });
    expect(parseAfxSend("afx send builder-3 'It\"s done'")).toEqual({ to: 'builder-3', message: 'It"s done', messageFile: null });
    expect(parseAfxSend('afx send architect "say \\"hi\\" and \\$5"')?.message).toBe('say "hi" and $5');
  });

  it('reads a heredoc message whole, quotes and parentheses inside it included', () => {
    const command = `afx send architect "$(cat <<'EOF'\nLine one (with parens)\nShe said "yes"\nEOF\n)"`;
    expect(parseAfxSend(command)).toEqual({ to: 'architect', message: 'Line one (with parens)\nShe said "yes"', messageFile: null });
  });

  it('skips options and their values, and stops at the first operator', () => {
    expect(parseAfxSend('afx send --delay 30 architect "later" && echo done')).toEqual({ to: 'architect', message: 'later', messageFile: null });
    expect(parseAfxSend('afx send architect --file notes.md "see the file" 2>&1')).toEqual({ to: 'architect', message: 'see the file', messageFile: null });
    expect(parseAfxSend('afx send --retry=2 architect "x"')?.to).toBe('architect');
    expect(parseAfxSend('afx send architect --message-file /tmp/m.txt')).toEqual({ to: 'architect', message: null, messageFile: '/tmp/m.txt' });
    expect(parseAfxSend('afx send --all "everyone stop"')).toEqual({ to: 'all builders', message: 'everyone stop', messageFile: null });
  });

  it('is not an afx send for any other command', () => {
    expect(parseAfxSend('ls -la')).toBeNull();
    expect(parseAfxSend('echo afx send architect "x"')).toBeNull();
    expect(parseAfxSend('afx sender')).toBeNull();
    expect(parseAfxSend('afx send')).toBeNull();
    expect(parseAfxSend('afx send architect "unclosed')).toBeNull();
  });

  it('reads each verdict afx send prints', () => {
    expect(sendVerdict('[ok] Message delivered to architect (24 bytes)', false)).toEqual({ kind: 'delivered', unconfirmed: false });
    expect(sendVerdict('[ok] Message delivered to architect (24 bytes) (unverified — header not seen on the terminal)', false))
      .toEqual({ kind: 'delivered', unconfirmed: true });
    expect(sendVerdict('[ok] Message delivered to builder-1 (9 bytes) (unconfirmed — the terminal received input mid-write)', false))
      .toEqual({ kind: 'delivered', unconfirmed: true });
    expect(sendVerdict('[info] Message held for architect (busy:composer-redraw) — mailbox id 41. It delivers automatically when the prompt is clear.', false))
      .toEqual({ kind: 'held', reason: 'busy:composer-redraw' });
    expect(sendVerdict('[info] Message held on this Tower (held-for-release) — mailbox id 9. Next…', false)).toEqual({ kind: 'held', reason: 'held-for-release' });
    expect(sendVerdict('[info] Message held on devvm for architect (pending). Next…', false)).toEqual({ kind: 'held', reason: 'pending' });
    expect(sendVerdict('[ok] Message scheduled for architect (+30s)', false)).toEqual({ kind: 'scheduled' });
    expect(sendVerdict('[error] Unknown builder: nobody', false)).toEqual({ kind: 'failed' });
    expect(sendVerdict('anything', true)).toEqual({ kind: 'failed' });
    expect(sendVerdict('\u001b[32m[ok]\u001b[39m Message delivered to architect (3 bytes)', false)).toEqual({ kind: 'delivered', unconfirmed: false });
    expect(sendVerdict('no recognisable line', false)).toEqual({ kind: 'unknown' });
  });

  it('reads afx send --all\'s outcome lines, mixed ones included, before any error', () => {
    expect(sendVerdict('[ok] Delivered to 3 builder(s): b1, b2, b3', false))
      .toEqual({ kind: 'broadcast', delivered: 3, held: 0, scheduled: 0, failed: 0 });
    const mixed = [
      '[ok] Delivered to 2 builder(s): b1, b2',
      '[info] Held for 1 builder(s): b3 (busy:user-text). Each delivers automatically when its prompt is clear.',
      '[error] Failed for 1 builder(s): b4',
    ].join('\n');
    expect(sendVerdict(mixed, false)).toEqual({ kind: 'broadcast', delivered: 2, held: 1, scheduled: 0, failed: 1 });
    expect(sendVerdict(mixed, true)).toEqual({ kind: 'broadcast', delivered: 2, held: 1, scheduled: 0, failed: 1 });
    const scheduled = '[ok] Scheduled for 2 builder(s) (+30s): b1, b2\n[info] Each is persisted and durable across a Tower restart; delivers onto a clear prompt when due. Inspect/cancel: afx inbox.';
    expect(sendVerdict(scheduled, false)).toEqual({ kind: 'broadcast', delivered: 0, held: 0, scheduled: 2, failed: 0 });
    expect(sendVerdict('[error] Failed for 2 builder(s): b1, b2', false)).toEqual({ kind: 'broadcast', delivered: 0, held: 0, scheduled: 0, failed: 2 });
  });

  it('words each verdict for the closed line', () => {
    expect(verdictText(null)).toBe('');
    expect(verdictText({ kind: 'delivered', unconfirmed: false })).toBe('delivered');
    expect(verdictText({ kind: 'delivered', unconfirmed: true })).toBe('delivered, unconfirmed');
    expect(verdictText({ kind: 'held', reason: 'busy:user-text' })).toBe('held (busy:user-text)');
    expect(verdictText({ kind: 'held', reason: null })).toBe('held');
    expect(verdictText({ kind: 'scheduled' })).toBe('scheduled');
    expect(verdictText({ kind: 'failed' })).toBe('failed');
    expect(verdictText({ kind: 'unknown' })).toBe('');
    expect(verdictText({ kind: 'broadcast', delivered: 2, held: 1, scheduled: 0, failed: 1 })).toBe('2 delivered, 1 held, 1 failed');
  });

  it('draws the Bash call as a sent message with its verdict, and none until the result arrives', () => {
    const call = assistant('m1', [toolUse('s1', 'Bash', { command: 'afx send architect "Done"' })]);
    const pending = buildConversation([call]).items[0] as ToolItem;
    expect(pending).toMatchObject({ kind: 'sent-message', sent: { to: 'architect', message: 'Done' }, verdict: null });
    const held = buildConversation([call, user([toolResult('s1', '[info] Message held for architect (busy:user-text). It delivers automatically when the prompt is clear.')])]).items[0] as ToolItem;
    expect(held.verdict).toEqual({ kind: 'held', reason: 'busy:user-text' });
  });
});

describe('closed lines of received messages', () => {
  it('heads a frame by its sender, a notification by its summary, an injected prompt by its origin', () => {
    expect(receivedMessageLine(onlyMessage(builderFrame('builder-x', 'architect', '\nFirst line\nsecond')))).toBe('From builder-x: First line');
    expect(receivedMessageLine({ source: 'task', summary: 'Build done', status: null, body: '' })).toBe('Build done');
    expect(receivedMessageLine({ source: 'injected', origin: 'hook', text: 'Added\nmore' })).toBe('From hook: Added');
  });
});
