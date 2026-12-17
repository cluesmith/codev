/**
 * Spec 2294: the workspace's stuck terminals in the Attention view: the Stuck group and its place, what
 * an item shows, its Open, the counts, the empty message, and the hosts and documents that know nothing
 * of any of it (SC11).
 *
 * The polling hook is replaced by a stateful fake, as in DecisionsView.requests.test.tsx, so a test can
 * push the document a poll would bring.
 */
import { useCallback, useState } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, act } from '@testing-library/react';
import type { DecisionItem, DecisionRequest, DecisionsDocument, StuckTerminal } from '@cluesmith/codev-types';
import type { DecisionsState } from '../hooks/useDecisions.js';
import type { DecisionsViewHost } from '../host.js';

let initialState: DecisionsState = { status: 'loading' };
let pushState: (state: DecisionsState) => void = () => { throw new Error('DecisionsView is not rendered'); };

vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: () => {
    const [state, setState] = useState<DecisionsState>(initialState);
    pushState = setState;
    const applyDocument = useCallback((document: DecisionsDocument) => setState({ status: 'ready', document }), []);
    return { state, applyDocument, applyRequests: () => {} };
  },
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { StuckCard } from '../components/decisions/StuckCard.js';
import { fakeDecisionsHost, fakeRequestsHost } from './fakeHost.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function stuck(overrides: Partial<StuckTerminal> = {}): StuckTerminal {
  return {
    id: 'stuck.architect.main',
    kind: 'architect',
    agent: 'main',
    cause: 'screen',
    since: ago(12),
    why: 'Waiting at a Claude Code dialog: it asks which account this session continues under.',
    action: 'Answer it in its terminal. Enter takes the choice it marks.',
    heldMessages: 0,
    tabId: 'architect',
    terminalId: 'term-main',
    harness: 'claude',
    ...overrides,
  };
}
const builder = (name: string, overrides: Partial<StuckTerminal> = {}) =>
  stuck({ id: `stuck.builder.${name}`, kind: 'builder', agent: name, tabId: name, terminalId: `term-${name}`, ...overrides });

const ITEM: DecisionItem = {
  id: 'main-1',
  stamp: null,
  question: 'Ship it?',
  bodyMarkdown: '',
  options: [{ word: 'ship', description: 'ship it', recommended: true }],
  currentRuling: '',
  qa: [],
  questionTo: 'main',
  fingerprint: 'fp-main-1',
  problems: [],
  writable: true,
};
const request = (id: string, waitingOn: DecisionRequest['waitingOn']): DecisionRequest => ({ id, qa: [], waitingOn });

function documentOf(overrides: Partial<DecisionsDocument> = {}): DecisionsDocument {
  return { path: 'codev/state/pending-decisions.md', version: JSON.stringify(overrides), items: [], ruledMarkdown: '', problems: [], ...overrides };
}

function openingHost() {
  return { ...fakeDecisionsHost(), openSession: vi.fn<(terminal: StuckTerminal) => void>() } satisfies DecisionsViewHost;
}

function show(document: DecisionsDocument, host: DecisionsViewHost = openingHost()) {
  initialState = { status: 'ready', document };
  return render(<DecisionsView host={host} isActive />);
}
const push = (document: DecisionsDocument) => act(() => pushState({ status: 'ready', document }));

const group = () => screen.getByRole('group', { name: 'Stuck' });
const cards = () => within(group()).getAllByRole('article').map(card => within(card).getByRole('heading').textContent);
const card = (agent: string) => screen.getByRole('article', { name: agent });
const topLine = () => screen.getByRole('heading', { name: 'Attention' }).parentElement;
const EMPTY = 'Nothing needs your attention.';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the Stuck group', () => {
  it('lists them oldest first, with how many, above every other group', () => {
    const { container } = show(documentOf({
      items: [ITEM],
      requests: { to: 'main', workspaceName: 'codev', open: [request('request.0a1b2c3d', 'owner'), request('request.4e5f6a7b', 'architect')] },
      stuck: [builder('air-7', { since: ago(3) }), stuck(), builder('spir-9', { since: ago(90) })],
    }), { ...fakeRequestsHost(), openSession: vi.fn() });

    expect(cards()).toEqual(['spir-9', 'main', 'air-7']);
    expect(within(group()).getAllByRole('heading')[0]).toHaveTextContent('Stuck3');
    expect([...container.querySelectorAll('.decisions-group')].map(each => each.getAttribute('aria-label'))).toEqual(['Stuck', 'Requests', 'Decisions', 'Responding']);
  });

  it('is counted beside what waits, never in it, and what it counts is what it lists (SC10)', () => {
    show(documentOf({ items: [ITEM], stuck: [stuck(), builder('air-7')] }));
    expect(topLine()).toHaveTextContent('Attention1 waiting · 2 stuck');
    expect(cards()).toHaveLength(2);
  });

  it('comes and goes with what Tower lists, and is absent with none', () => {
    show(documentOf());
    expect(screen.queryByRole('group', { name: 'Stuck' })).not.toBeInTheDocument();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(topLine()).toHaveTextContent(/^Attention$/);

    push(documentOf({ stuck: [stuck()] }));
    expect(cards()).toEqual(['main']);
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
    expect(topLine()).toHaveTextContent(/^Attention1 stuck$/);

    push(documentOf({ stuck: [] }));
    expect(screen.queryByRole('group', { name: 'Stuck' })).not.toBeInTheDocument();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
  });
});

describe('a stuck terminal', () => {
  it('says which agent, for how long, why, what to do there, and how many messages are held', () => {
    show(documentOf({ stuck: [stuck({ heldMessages: 3 }), builder('air-7', { heldMessages: 1 }), builder('spir-9')] }));
    const main = card('main');
    expect(within(main).getByText('for 12 min')).toHaveAttribute('datetime', ago(12));
    expect(within(main).getByText('Waiting at a Claude Code dialog: it asks which account this session continues under.')).toBeInTheDocument();
    expect(within(main).getByText('Answer it in its terminal. Enter takes the choice it marks.')).toBeInTheDocument();
    expect(within(main).getByText('3 messages are held for it.')).toBeInTheDocument();
    expect(within(card('air-7')).getByText('1 message is held for it.')).toBeInTheDocument();
    expect(card('spir-9')).not.toHaveTextContent('held for it');
  });

  it('keeps its age current while nothing else changes', () => {
    show(documentOf({ stuck: [stuck({ since: ago(0) })] }));
    expect(within(card('main')).getByText('just now')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(75_000); });
    expect(within(card('main')).getByText('for 1 min')).toBeInTheDocument();
  });

  it('has Open and no other control', () => {
    const host = openingHost();
    const terminal = builder('air-7', { heldMessages: 2 });
    show(documentOf({ stuck: [terminal] }), host);
    const controls = within(card('air-7')).getAllByRole('button');
    expect(controls.map(control => control.textContent)).toEqual(['Open']);
    expect(controls[0]).toHaveAccessibleName('Open air-7');
    expect(within(card('air-7')).queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(controls[0]);
    // The whole record, so each host finds the session by what it uses.
    expect(host.openSession.mock.calls).toEqual([[terminal]]);
  });

  it('calls the action through its host, so a class instance keeps its this', () => {
    class Host {
      opened: string[] = [];
      read = fakeDecisionsHost().read;
      rule = fakeDecisionsHost().rule;
      image = fakeDecisionsHost().image;
      openSession(terminal: StuckTerminal) { this.opened.push(terminal.id); }
    }
    const host = new Host();
    show(documentOf({ stuck: [stuck()] }), host);
    fireEvent.click(screen.getByRole('button', { name: 'Open main' }));
    expect(host.opened).toEqual(['stuck.architect.main']);
  });

  it('has no Open when it has no running session, and still says what to do', () => {
    const action = 'Its session has ended. Resume it: afx spawn 7 --resume.';
    show(documentOf({ stuck: [builder('air-7', { cause: 'messages-held', terminalId: null, harness: null, action })] }));
    expect(within(card('air-7')).queryByRole('button')).not.toBeInTheDocument();
    expect(card('air-7')).toHaveTextContent(action);
  });

  it('shows a cause this version does not know by its words, as any other', () => {
    show(documentOf({ stuck: [stuck({ cause: 'a-cause-from-a-newer-tower', why: 'Newer words.', action: 'Do the newer thing.' })] }));
    expect(card('main')).toHaveTextContent('Newer words.');
    expect(card('main')).toHaveTextContent('Do the newer thing.');
    expect(within(card('main')).getByRole('button', { name: 'Open main' })).toBeInTheDocument();
  });

  it("draws Tower's words as text, never as markup", () => {
    const why = 'Asking permission: echo "<img src=x onerror=alert(1)>" **now**\n  # second line';
    const action = 'Read [the prompt](https://example.invalid/) `there`.';
    show(documentOf({ stuck: [builder('<b>air-7</b>', { cause: 'asks', why, action })] }));
    const article = within(group()).getByRole('article');
    expect(article.querySelector('img, a, code, strong, b')).toBeNull();
    expect(article.querySelector('.decisions-stuck-why')?.textContent).toBe(why);
    expect(article.querySelector('.decisions-stuck-action')?.textContent).toBe(action);
    expect(within(article).getByRole('heading').textContent).toBe('<b>air-7</b>');
  });

  it('is where a deep link to it goes', () => {
    const scrolled = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrolled;
    initialState = { status: 'ready', document: documentOf({ stuck: [builder('air-7'), stuck()] }) };
    render(<DecisionsView host={openingHost()} isActive focusItem="stuck.architect.main" />);
    expect(scrolled.mock.contexts).toEqual([card('main')]);
    expect(card('main')).toHaveFocus();
  });

  it('takes the name a page that lists several workspaces gives it, in its Open too', () => {
    render(<StuckCard terminal={stuck()} name="shop › main" scope="/w/shop" onOpen={() => {}} />);
    expect(screen.getByRole('article', { name: 'shop › main' }).querySelector('h3')?.textContent).toBe('shop › main');
    expect(screen.getByRole('button', { name: 'Open shop › main' })).toBeInTheDocument();
    expect(screen.getByRole('article').id).not.toBe('decisions-item:stuck.architect.main');
  });

  it('opens as a link in a new tab, given only where (Issue #2403), and is no button', () => {
    render(<StuckCard terminal={stuck()} name="shop › main" scope="/w/shop" openHref="/w/shop/?tab=architect" />);
    const link = screen.getByRole('link', { name: 'Open shop › main in a new tab' });
    expect(link).toHaveAttribute('href', '/w/shop/?tab=architect');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener');
    expect(link.textContent).toBe('Open');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('has no link without a running session, and the button wins when both are given', () => {
    const { unmount } = render(<StuckCard terminal={stuck({ terminalId: null })} openHref="/w/shop/?tab=architect" />);
    expect(screen.queryByRole('link')).toBeNull();
    unmount();
    render(<StuckCard terminal={stuck()} onOpen={() => {}} openHref="/w/shop/?tab=architect" />);
    expect(screen.getByRole('button', { name: 'Open main' })).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('a host or a Tower that knows nothing of stuck terminals (SC11)', () => {
  it('a host without the action shows them with no Open', () => {
    // Typed as a host was before the action: that this compiles is half the check (`pnpm check-types`).
    const before: DecisionsViewHost = fakeDecisionsHost();
    expect(before.openSession).toBeUndefined();
    show(documentOf({ stuck: [stuck()] }), before);
    expect(card('main')).toHaveTextContent('Waiting at a Claude Code dialog');
    expect(within(card('main')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('a document without the field draws what it drew before', () => {
    const older: DecisionsDocument = { path: 'codev/state/pending-decisions.md', version: 'v1', items: [ITEM], ruledMarkdown: '', problems: [] };
    const { container } = show(older);
    const before = container.innerHTML;
    cleanup();
    expect(before).not.toContain('stuck');
    expect(show({ ...older, stuck: [] }).container.innerHTML.replace(/«\w+»|_r_\w+_/g, '')).toBe(before.replace(/«\w+»|_r_\w+_/g, ''));
    expect(topLine()).toHaveTextContent(/^Attention1 waiting$/);
  });
});
