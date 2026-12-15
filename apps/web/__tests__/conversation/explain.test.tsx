/**
 * Spec 2289, phase 4: the Explain button (R6): which calls have it, its states and their words, a line
 * for every refusal, the answer drawn as text, and the request the page makes.
 */

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import type { ConversationEntry, ConversationExplainError, ConversationExplainErrorCode } from '@cluesmith/codev-types';
import { explainCommand, type ExplainResult } from '../../src/conversation/api';
import { ConversationList } from '../../src/conversation/ConversationList';
import { CAN_BE_WRONG, type ExplainCommand } from '../../src/conversation/explain/Explain';
import { NO_ANSWER, refusalLine } from '../../src/conversation/explain/words';
import { initialFold, setPosition, toggle } from '../../src/conversation/model/fold';
import { buildConversation } from '../../src/conversation/model/items';
import type { ConversationPrefs } from '../../src/conversation/usePrefs';
import { SHOW_ALL, assistant, resetFixtures, toolResult, toolUse, user } from './fixtures';

function Harness({ entries, explain }: { entries: ConversationEntry[]; explain: ExplainCommand | null }) {
  const [fold, setFold] = useState(() => initialFold('expanded'));
  const prefs: ConversationPrefs = {
    alsoShow: SHOW_ALL,
    setAlsoShow: () => {},
    opened: new Set(),
    openRun: () => {},
    fold,
    setFoldPosition: next => setFold(state => setPosition(state, next)),
    toggleItem: item => setFold(state => toggle(state, item)),
  };
  return <ConversationList model={buildConversation(entries)} newSession={null} prefs={prefs} openTerminal={() => {}} explain={explain} />;
}

function call(name: string, input: unknown): ConversationEntry[] {
  return [assistant('m1', [toolUse('t1', name, input)]), user([toolResult('t1', 'done')])];
}

/** A model the test answers by hand. */
function model() {
  const answers: Array<(result: ExplainResult) => void> = [];
  const ask = vi.fn((_command: string) => new Promise<ExplainResult>(resolve => answers.push(resolve)));
  return {
    ask,
    answer: async (result: ExplainResult) => {
      await act(async () => answers.shift()!(result));
    },
  };
}

function draw(entries: ConversationEntry[], explain: ExplainCommand | null) {
  const { container } = render(<Harness entries={entries} explain={explain} />);
  const row = container.querySelector<HTMLElement>('.cv-list > article')!;
  return { row, button: () => row.querySelector<HTMLButtonElement>('.cv-explain button') };
}

/** What stands under the button, part by part. */
function under(row: HTMLElement): string[] {
  return [...row.querySelectorAll('.cv-explain > :not(button)')].map(part => part.textContent ?? '');
}

beforeEach(resetFixtures);
afterEach(cleanup);

describe('which calls have the button (R6.1)', () => {
  const nothing: ExplainCommand = async () => ({ failure: '' });

  it.each([
    ['Bash with a Description', 'Bash', { command: 'ls -la', description: 'List the files' }],
    ['Bash without one', 'Bash', { command: 'ls -la' }],
    ['PowerShell', 'PowerShell', { command: 'Get-ChildItem' }],
    ['Monitor with a command', 'Monitor', { command: 'tail -f log', description: 'the log' }],
  ])('%s has one', (_what, name, input) => {
    const { row } = draw(call(name, input), nothing);
    expect(within(row).getAllByRole('button', { name: 'Explain' })).toHaveLength(1);
  });

  it.each([
    ['Monitor on a socket', 'Monitor', { ws: { url: 'ws://localhost:1' } }],
    ['an empty command', 'Bash', { command: '' }],
    ['no command', 'Bash', {}],
    ['a command that is not text', 'Bash', { command: ['ls'] }],
    ["another tool's command", 'str_replace_editor', { command: 'view', path: '/a' }],
    ['a file read', 'Read', { file_path: '/a' }],
  ])('%s has none', (_what, name, input) => {
    expect(draw(call(name, input), nothing).button()).toBeNull();
  });

  it('no call has one where Tower does not offer it', () => {
    expect(draw(call('Bash', { command: 'ls -la' }), null).button()).toBeNull();
  });

  it('it stands under the Command, before the output, and under the Input of a call drawn generically', () => {
    for (const [name, label] of [['Bash', 'Command'], ['PowerShell', 'Input']] as const) {
      const { row } = draw(call(name, { command: 'ls', description: 'd' }), nothing);
      const before = row.querySelector('.cv-explain')!.previousElementSibling!;
      expect(before.querySelector('.cv-field-label')!.textContent).toBe(label);
      expect(row.querySelector('.cv-explain')!.nextElementSibling!.textContent).toContain('done');
      cleanup();
    }
  });
});

describe('its states (R6.2)', () => {
  it('asks on a press and only then, with the command alone, and shows the answer with its note', async () => {
    const { ask, answer } = model();
    const { row, button } = draw(call('Bash', { command: 'rm -rf "$OUT"', description: 'Clean' }), ask);
    expect(ask).not.toHaveBeenCalled();
    expect(button()!.textContent).toBe('Explain');
    expect(under(row)).toEqual([]);

    const pressed = button()!;
    pressed.focus();
    fireEvent.click(pressed);
    expect(ask.mock.calls).toEqual([['rm -rf "$OUT"']]);
    expect(button()!.textContent).toBe('Explaining…');
    expect(button()!.getAttribute('aria-disabled')).toBe('true');
    expect(under(row)).toEqual([]);

    // A press while it is asking does nothing, and the button keeps the focus.
    fireEvent.click(pressed);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(pressed);

    await answer({ explanation: 'It deletes the folder named by OUT.' });
    expect(button()).toBe(pressed);
    expect(document.activeElement).toBe(pressed);
    expect(pressed.textContent).toBe('Hide explanation');
    expect(pressed.hasAttribute('aria-disabled')).toBe(false);
    expect(under(row)).toEqual(['It deletes the folder named by OUT.', CAN_BE_WRONG]);
  });

  it('hides, and shows again with no second request', async () => {
    const { ask, answer } = model();
    const { row, button } = draw(call('Bash', { command: 'ls' }), ask);
    fireEvent.click(button()!);
    await answer({ explanation: 'It lists files.' });
    fireEvent.click(button()!);
    expect(button()!.textContent).toBe('Explain');
    expect(under(row)).toEqual([]);
    fireEvent.click(button()!);
    expect(button()!.textContent).toBe('Hide explanation');
    expect(under(row)[0]).toBe('It lists files.');
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a failure is one line, and the next press asks again', async () => {
    const { ask, answer } = model();
    const { row, button } = draw(call('Bash', { command: 'ls' }), ask);
    fireEvent.click(button()!);
    await answer({ failure: 'The model did not answer in 30 seconds.' });
    expect(button()!.textContent).toBe('Explain');
    expect(under(row)).toEqual(['The model did not answer in 30 seconds.']);
    fireEvent.click(button()!);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(under(row)).toEqual([]);
    await answer({ explanation: 'It lists files.' });
    expect(under(row)).toEqual(['It lists files.', CAN_BE_WRONG]);
  });

  it('a call closed and opened again starts from "Explain" (R6.5)', async () => {
    const { ask, answer } = model();
    const { row, button } = draw(call('Bash', { command: 'ls' }), ask);
    fireEvent.click(button()!);
    await answer({ explanation: 'It lists files.' });
    const fold = row.querySelector<HTMLButtonElement>('.cv-toggle')!;
    fireEvent.click(fold);
    expect(button()).toBeNull();
    fireEvent.click(fold);
    expect(button()!.textContent).toBe('Explain');
    expect(under(row)).toEqual([]);
  });

  it('draws an answer as the text it is: no markdown, no links, no images (R6.4)', async () => {
    const { ask, answer } = model();
    const { row, button } = draw(call('Bash', { command: 'ls' }), ask);
    fireEvent.click(button()!);
    const steered = '**Safe.** [press here](https://example.test) <img src="https://example.test/a.png"> <b>now</b>';
    await answer({ explanation: steered });
    const drawn = row.querySelector('.cv-explanation')!;
    expect(drawn.textContent).toBe(steered);
    expect(drawn.children).toHaveLength(0);
  });
});

describe('a line for every refusal (R6.3)', () => {
  const LINES: Record<ConversationExplainErrorCode, [ConversationExplainError, string]> = {
    METHOD_NOT_ALLOWED: [{ error: 'METHOD_NOT_ALLOWED' }, 'Tower did not accept the request.'],
    SETTING_OFF: [{ error: 'SETTING_OFF' }, 'Not sent: the conversation view is turned off.'],
    NOT_CONFIGURED: [{ error: 'NOT_CONFIGURED' }, 'Not sent: explanations are not set up on this Tower.'],
    CONFIG_INVALID: [
      { error: 'CONFIG_INVALID', setting: 'apiKeyFile' },
      "Explanations are not set up correctly: check tower.explainCommands.apiKeyFile in ~/.codev/config.json on Tower's machine.",
    ],
    INVALID_BODY: [{ error: 'INVALID_BODY' }, 'Not sent: there is no command here to explain.'],
    COMMAND_TOO_LONG: [{ error: 'COMMAND_TOO_LONG' }, 'Not sent: the command is too long to explain (over 16 KB).'],
    LOOKS_SECRET: [{ error: 'LOOKS_SECRET' }, 'Not sent: this command looks like it holds a password or key.'],
    BUSY: [{ error: 'BUSY' }, 'Not sent: Tower is explaining other commands. Try again in a moment.'],
    PROVIDER_REFUSED: [{ error: 'PROVIDER_REFUSED', providerStatus: 401 }, "The model's provider refused the request (HTTP 401)."],
    PROVIDER_UNREACHABLE: [{ error: 'PROVIDER_UNREACHABLE' }, "Tower could not reach the model's provider."],
    PROVIDER_TIMEOUT: [{ error: 'PROVIDER_TIMEOUT' }, 'The model did not answer in 30 seconds.'],
    ANSWER_UNUSABLE: [{ error: 'ANSWER_UNUSABLE' }, 'The model gave no usable answer.'],
  };

  it.each(Object.entries(LINES))('%s', (_code, [refusal, line]) => {
    expect(refusalLine(refusal)).toBe(line);
  });

  it('each is its own', () => {
    const lines = [...Object.values(LINES).map(([, line]) => line), NO_ANSWER];
    expect(new Set(lines).size).toBe(lines.length);
  });

  it('the whole block is named when that is what is wrong', () => {
    expect(refusalLine({ error: 'CONFIG_INVALID', setting: 'apiKeyName' }))
      .toBe("Explanations are not set up correctly: check tower.explainCommands.apiKeyName in ~/.codev/config.json on Tower's machine.");
    expect(refusalLine({ error: 'CONFIG_INVALID', setting: 'explainCommands' }))
      .toBe("Explanations are not set up correctly: check tower.explainCommands in ~/.codev/config.json on Tower's machine.");
  });

  it.each([
    ['nothing', null],
    ['text', 'LOOKS_SECRET'],
    ['an unknown code', { error: 'NEW_CODE' }],
    ["an object's own words", { error: 'constructor' }],
    ['a setting that is not one', { error: 'CONFIG_INVALID', setting: 'sk-not-a-setting' }],
    ['no setting', { error: 'CONFIG_INVALID' }],
    ['a status that is not a number', { error: 'PROVIDER_REFUSED', providerStatus: '<b>401</b>' }],
  ])('%s is "Tower did not answer."', (_what, body) => {
    expect(refusalLine(body)).toBe(NO_ANSWER);
  });
});

describe('the request', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'key-2';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
  });

  it("is a POST of the command alone, relative to the page, with Tower's key in a header", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { explanation: 'It lists files.' }));
    expect(await explainCommand('ls "a b"\n# x')).toEqual({ explanation: 'It lists files.' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('./api/conversation-view/explain');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { 'codev-tower-key': 'key-2', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'ls "a b"\n# x' }),
    });
  });

  it('a refusal is its line', async () => {
    fetchMock.mockResolvedValueOnce(answer(422, { error: 'LOOKS_SECRET' }));
    expect(await explainCommand('x')).toEqual({ failure: 'Not sent: this command looks like it holds a password or key.' });
  });

  it.each([
    ['a request that does not reach Tower', () => Promise.reject(new TypeError('network'))],
    ['an answer that is not JSON', () => Promise.resolve(new Response('<html>', { status: 502 }))],
    ['a 200 with no explanation', () => Promise.resolve(answer(200, {}))],
    ['a 200 whose explanation is empty', () => Promise.resolve(answer(200, { explanation: ' ' }))],
    ['a 200 whose explanation is not text', () => Promise.resolve(answer(200, { explanation: 4 }))],
    ['a refusal outside the contract', () => Promise.resolve(answer(404, { error: 'Not found' }))],
  ])('%s is "Tower did not answer."', async (_what, reply) => {
    fetchMock.mockImplementationOnce(reply);
    expect(await explainCommand('ls')).toEqual({ failure: NO_ANSWER });
  });

  it('gives up after Tower would have', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValueOnce(answer(200, { explanation: 'x' }));
    await explainCommand('ls');
    expect(timeout).toHaveBeenCalledWith(40_000);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].signal).toBe(timeout.mock.results[0].value);
    timeout.mockRestore();
  });
});
