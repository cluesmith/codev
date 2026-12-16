/**
 * Spec 2388: the account's coordinator question as the Attention tab draws it, and the one request
 * that answers it. Test scenarios 9–13 and 15 (an older Tower's refusal through the tunnel).
 *
 * `fetch` is stubbed: the block posts to `<base>api/peer/coordinator` with the pane's key, as the
 * Machine view's other posts do.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import type { MachineCoordinatorQuestion } from '@cluesmith/codev-types';
import { CoordinatorQuestion } from '../../src/machine/CoordinatorQuestion.js';
import {
  coordinatorAnswerBody,
  coordinatorConfirmRest,
  coordinatorNotTakenText,
  registrationKey,
  shownCoordinatorQuestion,
  withoutAnsweredQuestion,
} from '../../src/machine/coordinatorQuestionWords.js';
import { getAuthHeaders } from '../../src/lib/api.js';
import { coordinatorQuestion, decisionsReport } from './fixtures.js';

const BASE = '/t/ana/';
const ENDPOINT = { base: BASE, authHeaders: getAuthHeaders };
const SWITCH_SENTENCE = 'This turns remote messaging on.';
const SHORT_QUESTION = 'Allow it to message every architect on this Tower and read this Tower and its Attention items?';

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => jsonResponse(500, {}));
  vi.stubGlobal('fetch', fetchMock);
  (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'machine-test-key';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** What Tower answers to a person's answer it took. */
function answered(answer: 'allow' | 'deny', recorded = true): Response {
  return jsonResponse(200, { answer, recorded, changes: [], removed: [], switchChanged: answer === 'allow', cloudReport: null, releasedWaiting: 0, coordinator: {} });
}

function renderQuestion(question: MachineCoordinatorQuestion = coordinatorQuestion()) {
  const onAnswered = vi.fn();
  const view = render(<CoordinatorQuestion question={question} endpoint={ENDPOINT} onAnswered={onAnswered} />);
  return { ...view, onAnswered };
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

function press(name: string) {
  act(() => { fireEvent.click(button(name)); });
}

/** The posts the block made, each with its URL, method, headers and parsed body. */
function posts() {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
    url,
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: JSON.parse(String(init.body)) as unknown,
  }));
}

describe('Spec 2388: the coordinator question, as words', () => {
  it('builds the answer as a person\'s, from the page, under the registration it was asked under', () => {
    const question = coordinatorQuestion();
    expect(coordinatorAnswerBody('allow', question)).toEqual({ answer: 'allow', registration: question.registration, humanApproved: true, via: 'page' });
    expect(coordinatorAnswerBody('deny', question)).toEqual({ answer: 'deny', registration: question.registration, humanApproved: true, via: 'page' });
  });

  it('says a yes turns remote messaging on only while it is off', () => {
    expect(coordinatorConfirmRest({ remoteMessaging: 'off' })).toContain(SWITCH_SENTENCE);
    expect(coordinatorConfirmRest({ remoteMessaging: 'on' })).not.toContain(SWITCH_SENTENCE);
    expect(coordinatorConfirmRest({ remoteMessaging: 'on' })).toContain('The permission follows the role');
  });

  it('hides the question only under the registration just answered', () => {
    const question = coordinatorQuestion();
    const answeredUnder = registrationKey(question.registration);
    expect(shownCoordinatorQuestion(question, null)).toBe(question);
    expect(shownCoordinatorQuestion(question, answeredUnder)).toBeNull();
    const again = coordinatorQuestion({ registration: { serverUrl: 'https://cloud.example', towerId: '01JSELFNEW00000000000000AA' } });
    expect(shownCoordinatorQuestion(again, answeredUnder)).toBe(again);
    expect(shownCoordinatorQuestion(null, answeredUnder)).toBeNull();
    expect(shownCoordinatorQuestion(undefined, null)).toBeNull();
  });

  it('takes the answered question out of a report, and gives the report itself back when nothing is taken out', () => {
    const question = coordinatorQuestion();
    const answeredUnder = registrationKey(question.registration);
    const report = decisionsReport([], { coordinatorQuestion: question });
    expect(withoutAnsweredQuestion(report, null)).toBe(report);
    expect(withoutAnsweredQuestion(report, answeredUnder)).toEqual({ ...report, coordinatorQuestion: null });
    const again = decisionsReport([], { coordinatorQuestion: coordinatorQuestion({ registration: { serverUrl: 'https://cloud.example', towerId: '01JSELFNEW00000000000000AA' } }) });
    expect(withoutAnsweredQuestion(again, answeredUnder)).toBe(again);
    const none = decisionsReport([], { coordinatorQuestion: null });
    expect(withoutAnsweredQuestion(none, answeredUnder)).toBe(none);
    const older = decisionsReport([]);
    expect(withoutAnsweredQuestion(older, answeredUnder)).toBe(older);
  });

  it('says an answer may not have been taken, after the reason', () => {
    expect(coordinatorNotTakenText('Could not reach Tower: Failed to fetch')).toBe(
      'Could not reach Tower: Failed to fetch. The answer may not have been taken; the next read shows whether it was.',
    );
  });
});

describe('Spec 2388: the coordinator question on the Attention tab', () => {
  it('names the coordinator and says what a yes allows, with Allow… and Deny', () => {
    renderQuestion();
    expect(screen.getByRole('group', { name: "Codev Cloud names hub as your account's coordinator." })).toBeTruthy();
    expect(screen.getByText(SHORT_QUESTION)).toBeTruthy();
    expect(button('Allow…')).toBeTruthy();
    expect(button('Deny')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Allow… shows the confirming words, with the switch sentence while it is off, and moves the focus to Cancel', () => {
    renderQuestion();
    press('Allow…');
    const words = document.querySelector('.codev-machine-coordinator__confirm-words');
    expect(words?.textContent).toBe(`Allow hub${coordinatorConfirmRest({ remoteMessaging: 'off' })}`);
    expect(words?.querySelector('strong')?.textContent).toBe('hub');
    expect(words?.textContent).toContain(SWITCH_SENTENCE);
    expect(screen.queryByRole('button', { name: 'Allow…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    // The confirming words ask it in full, in place of the short question: it is asked once.
    expect(screen.queryByText(SHORT_QUESTION)).toBeNull();
    expect(screen.getByRole('group', { name: "Codev Cloud names hub as your account's coordinator." })).toBeTruthy();
    expect(document.activeElement).toBe(button('Cancel'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves the switch sentence out while remote messaging is on', () => {
    renderQuestion(coordinatorQuestion({ remoteMessaging: 'on' }));
    press('Allow…');
    expect(document.querySelector('.codev-machine-coordinator__confirm-words')?.textContent).not.toContain(SWITCH_SENTENCE);
  });

  it('Cancel sends nothing, puts the question back and returns the focus to Allow…', () => {
    renderQuestion();
    press('Allow…');
    press('Cancel');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('.codev-machine-coordinator__confirm-words')).toBeNull();
    expect(screen.getByText(SHORT_QUESTION)).toBeTruthy();
    expect(document.activeElement).toBe(button('Allow…'));
    expect(button('Deny')).toBeTruthy();
  });

  it('Escape in the confirming words is Cancel', () => {
    renderQuestion();
    press('Allow…');
    act(() => { fireEvent.keyDown(button('Cancel'), { key: 'Escape' }); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button('Allow…'));
  });

  it('"Allow hub" sends the yes once, as JSON with the key, to the route under the base, and the question is answered', async () => {
    fetchMock.mockImplementation(async () => answered('allow'));
    const question = coordinatorQuestion();
    const { onAnswered } = renderQuestion(question);
    press('Allow…');
    press('Allow hub');
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(onAnswered).toHaveBeenCalledWith(question);
    expect(posts()).toEqual([{
      url: `${BASE}api/peer/coordinator`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [TOWER_KEY_HEADER]: 'machine-test-key' },
      body: { answer: 'allow', registration: question.registration, humanApproved: true, via: 'page' },
    }]);
  });

  it('Deny sends the no once, as a person\'s, from the page', async () => {
    fetchMock.mockImplementation(async () => answered('deny'));
    const question = coordinatorQuestion();
    const { onAnswered } = renderQuestion(question);
    press('Deny');
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(posts().map((post) => post.body)).toEqual([{ answer: 'deny', registration: question.registration, humanApproved: true, via: 'page' }]);
  });

  it('while an answer is on its way, disables both buttons and says which was pressed; a second press sends nothing', async () => {
    let settle: (response: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { settle = resolve; }));
    const { onAnswered } = renderQuestion();
    press('Allow…');
    press('Allow hub');
    expect(button('Allowing…').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    act(() => { fireEvent.click(button('Allowing…')); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { settle(answered('allow')); });
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('says "Saying no…" while a no is on its way', async () => {
    let settle: (response: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { settle = resolve; }));
    renderQuestion();
    press('Deny');
    expect(button('Saying no…').disabled).toBe(true);
    expect(button('Allow…').disabled).toBe(true);
    await act(async () => { settle(answered('deny')); });
  });

  it('a refusal keeps the question, with Tower\'s message as an alert, and the focus back on Allow…', async () => {
    const message = 'Your account has no coordinator, as this Tower last learned it (its peer list from 2026-12-16T01:00:00.000Z): nothing was granted.';
    fetchMock.mockImplementation(async () => jsonResponse(409, { error: 'NO_COORDINATOR', message }));
    const { onAnswered } = renderQuestion();
    press('Allow…');
    press('Allow hub');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(button('Allow…').disabled).toBe(false);
    expect(document.activeElement).toBe(button('Allow…'));
  });

  it('a refused no keeps the question, the focus back on Deny', async () => {
    const message = "This Tower's Codev Cloud registration changed while the answer was taken: nothing was changed.";
    fetchMock.mockImplementation(async () => jsonResponse(409, { error: 'REGISTRATION_CHANGED', message }));
    const { onAnswered } = renderQuestion();
    press('Deny');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button('Deny'));
  });

  it('an older Tower\'s refusal through Codev Cloud is shown as it says it', async () => {
    const message = "Answering the account's coordinator question is not available through Codev Cloud.";
    fetchMock.mockImplementation(async () => jsonResponse(403, { error: 'NOT_OVER_TUNNEL', message }));
    renderQuestion();
    press('Deny');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
  });

  it('when Tower cannot be reached, says so politely and that the answer may not have been taken', async () => {
    fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    const { onAnswered } = renderQuestion();
    press('Allow…');
    press('Allow hub');
    const line = await screen.findByText(/may not have been taken/);
    expect(line.textContent).toBe(coordinatorNotTakenText('Could not reach Tower: Failed to fetch'));
    expect(line.closest('[aria-live="polite"]')).not.toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('');
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('an answer that is neither Tower\'s success nor its refusal may not have been taken either', async () => {
    fetchMock.mockImplementation(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    const { onAnswered } = renderQuestion();
    press('Deny');
    expect((await screen.findByText(/may not have been taken/)).textContent).toBe(coordinatorNotTakenText('Unexpected response from Tower (HTTP 502)'));
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('a no Tower took without recording it as a person\'s keeps the question and says so', async () => {
    fetchMock.mockImplementation(async () => answered('deny', false));
    const { onAnswered } = renderQuestion();
    press('Deny');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("did not record it as a person's"));
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('a new press clears the last line', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(409, { error: 'NO_COORDINATOR', message: 'No coordinator.' }));
    renderQuestion();
    press('Deny');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No coordinator.'));
    press('Allow…');
    expect(screen.getByRole('alert').textContent).toBe('');
  });
});

describe('Spec 2388: nothing else on the page answers the question', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = join(here, '../../src');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
  const sources = files(src).map((path) => ({ path: relative(src, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }));
  const holding = (pattern: RegExp) => sources.filter((file) => pattern.test(file.text)).map((file) => file.path).sort();

  it('names the route only in the post that sends it', () => {
    expect(holding(/peer\/coordinator/)).toEqual(['lib/api.ts']);
  });

  it('calls that post, and builds its body, only from the question\'s own block', () => {
    expect(holding(/postCoordinatorAnswer\(/)).toEqual(['lib/api.ts', 'machine/CoordinatorQuestion.tsx']);
    expect(holding(/coordinatorAnswerBody\(/)).toEqual(['machine/CoordinatorQuestion.tsx', 'machine/coordinatorQuestionWords.ts']);
  });

  it('writes the person marker only in the body\'s one builder', () => {
    expect(holding(/humanApproved/)).toEqual(['machine/coordinatorQuestionWords.ts']);
  });
});
