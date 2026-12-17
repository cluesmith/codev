/**
 * Spec 1967, plan phase 13 (the architect's ruling on the Peers panel): the section is hidden on a
 * Tower with no Codev Cloud registration while remote messaging is off, and shown in every other
 * case. The template's own `peersPanelShown()` and `renderPeers()` are evaluated from
 * `templates/tower.html` with a stubbed `document`, as `pir-1914-ide-cloud-availability.test.ts`
 * does for `openIde()`. The browser check of the hidden side is `e2e/peers-panel.test.ts`.
 *
 * Spec 2045 (R14, R1): the panel is on the Machine tab, below its figures, and its two warnings
 * about this Tower (`peerWarnings()`) are also handed to the Overview's machine line.
 *
 * Spec 2402: the account's coordinator's sentence, and its one control, Turn off for this machine,
 * asked once inline, evaluated with the template's own handlers against a stubbed `authFetch`.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { PeerCoordinatorResponse, PeerPanelResponse } from '@cluesmith/codev-types';

const towerHtmlPath = path.resolve(import.meta.dirname, '../../../templates/tower.html');
// A Windows checkout gives the template CRLF line ends; the slicing below looks for `;\n` and `\n    }`.
const html = fs.readFileSync(towerHtmlPath, 'utf-8').replace(/\r\n/g, '\n');

function fnSource(signature: string): string {
  const escaped = signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(`function ${escaped} \\{[\\s\\S]*?\\n    \\}`));
  expect(match, signature).not.toBeNull();
  return match![0];
}

/** A top-level declaration of the template's, by its first words, up to its closing `;`. */
function declSource(start: string): string {
  const at = html.indexOf(start);
  expect(at, start).toBeGreaterThanOrEqual(0);
  const end = html.indexOf(';\n', at);
  return html.slice(at, end + 1);
}

/** The coordinator as a Tower with no registration gives it: no sentence. */
const UNREGISTERED: PeerCoordinatorResponse = {
  coordinator: { state: 'not-said' },
  listedAt: null,
  registration: null,
  towerName: null,
  remoteMessaging: 'off',
  access: { why: 'not-connected', since: null },
  may: { message: null, read: false, readDecisions: false },
  maySentence: 'may not message or read this Tower',
  sentence: null,
};

function panel(over: Partial<PeerPanelResponse>): PeerPanelResponse {
  return {
    remoteMessaging: 'off',
    towerName: null,
    tunnel: 'down',
    relay: { state: 'unknown', why: null },
    listing: { fresh: false, refreshedAt: null, problem: 'not-connected', retryAfterSec: null },
    towers: [],
    clockSkewSince: null,
    coordinator: UNREGISTERED,
    viaTunnel: false,
    ...over,
  };
}

const peersPanelShown = new Function(`${fnSource('peersPanelShown(panel)')}\nreturn peersPanelShown;`)() as (
  panel: PeerPanelResponse,
) => boolean;

const PANEL_HELPERS = [
  'escapeHtml(str)',
  'peerTime(epochMs)',
  'peerModeText(mode)',
  'peerMayMessage(tower)',
  'peerMayRead(tower)',
  'peerMarkText(mark)',
  'peerItsSwitch(state)',
  'renderPeerRow(tower)',
  'peersRegistrationKey(registration)',
  'peersSentenceHtml(sentence)',
  'peersCoordinatorOffered(coordinator)',
  'peersCoordinatorSection(panel)',
  'peersCoordinatorAsk(asking)',
  'peersFocusedControl(container)',
  'peersFocusControl(container, testid)',
  'peersCoordinatorRefusal(status, body)',
  'peersListingNote(panel)',
  'peersRelayNote(relay)',
  'peersPanelShown(panel)',
  'peerWarnings(state)',
  'renderPeers(state, focusTo)',
];

type PanelState = { kind: 'ready'; panel: PeerPanelResponse };

/**
 * The template's panel, its helpers and the coordinator control's handlers, in one scope, against
 * a stubbed container, `authFetch` and `refreshPeers`.
 */
function mount(
  authFetch: (url: string, init: RequestInit) => Promise<Response> = async () => {
    throw new Error('nothing should be sent');
  },
  before = '',
) {
  // Nothing holds the focus here; the browser's focus is e2e/peers-panel.test.ts's.
  const container = { innerHTML: before, contains: () => false, querySelector: () => null };
  const document = { activeElement: null, getElementById: (id: string) => (id === 'peers-container' ? container : null) };
  let refreshes = 0;
  const refreshPeers = async () => void refreshes++;
  const source = [
    declSource('const PEERS_COORDINATOR_COMMANDS = ['),
    declSource('let peersCoordinatorUi = '),
    declSource('let lastPeersState = '),
    'let peersGeneration = 0;',
    ...PANEL_HELPERS.map(fnSource),
    `async ${fnSource('peersCoordinatorTurnOff()')}`,
    'return { renderPeers, peersCoordinatorAsk, peersCoordinatorTurnOff, generation: () => peersGeneration };',
  ].join('\n');
  const api = new Function('document', 'authFetch', 'refreshPeers', source)(document, authFetch, refreshPeers) as {
    renderPeers: (s: PanelState) => void;
    peersCoordinatorAsk: (asking: boolean) => void;
    peersCoordinatorTurnOff: () => Promise<void>;
    generation: () => number;
  };
  return { ...api, html: () => container.innerHTML, refreshes: () => refreshes };
}

/** The template's renderPeers() and the helpers it calls, against a stubbed container. */
function render(state: PanelState, before: string): string {
  const shown = mount(undefined, before);
  shown.renderPeers(state);
  return shown.html();
}

describe('Spec 1967: when the Peers section is shown', () => {
  it('is hidden on a Tower with no Codev Cloud registration, whatever the switch reads', () => {
    // Spec 2402: a fresh Tower's untouched switch reads on, so the switch cannot be what shows it.
    for (const remoteMessaging of ['off', 'on'] as const) {
      const unregistered = panel({ remoteMessaging });
      expect(peersPanelShown(unregistered)).toBe(false);
      // A section shown by an earlier answer goes away too.
      expect(render({ kind: 'ready', panel: unregistered }, '<section data-testid="peers-panel"></section>')).toBe('');
    }
  });

  it('is shown on a registered Tower, whatever the switch reads', () => {
    for (const remoteMessaging of ['off', 'on'] as const) {
      const registered = panel({ remoteMessaging, towerName: 'ana-s-mbp', listing: { fresh: true, refreshedAt: 1, problem: null, retryAfterSec: null } });
      expect(peersPanelShown(registered)).toBe(true);
      expect(render({ kind: 'ready', panel: registered }, '')).toContain('data-testid="peers-panel"');
    }
  });
});

describe("Spec 2045: the panel's place, and its warnings in the Overview's machine line", () => {
  const peerWarnings = new Function(
    `${fnSource('peersPanelShown(panel)')}\n${fnSource('peerWarnings(state)')}\nreturn peerWarnings;`,
  )() as (state: { kind: 'ready'; panel: PeerPanelResponse } | { kind: 'error'; why: string }) => { tunnelDown: boolean; clockSkew: boolean } | null;
  const registered = (over: Partial<PeerPanelResponse>) => panel({
    towerName: 'ana-s-mbp',
    tunnel: 'up',
    listing: { fresh: true, refreshedAt: 1, problem: null, retryAfterSec: null },
    ...over,
  });

  it("the Peers container is in the Machine tab, after its figures, and not in the Machine view's tabs", () => {
    const machine = html.match(/<div class="machine-tab-panel" id="machine-tab-panel-machine"[^>]*>([\s\S]*?)\n      <\/div>/);
    expect(machine).not.toBeNull();
    expect(machine![1]).toMatch(/id="machine-content"[\s\S]*id="peers-container"/);
    for (const tab of ['overview', 'decisions', 'workspaces']) {
      const panel = html.match(new RegExp(`<div class="machine-tab-panel" id="machine-tab-panel-${tab}"[^>]*>([\\s\\S]*?)\\n      <\\/div>`));
      expect(panel, tab).not.toBeNull();
      expect(panel![1]).not.toContain('peers-container');
    }
    expect(html.match(/id="peers-container"/g)).toHaveLength(1);
  });

  it('says nothing while the panel is hidden or its list could not be read', () => {
    expect(peerWarnings({ kind: 'ready', panel: panel({}) })).toBeNull();
    expect(peerWarnings({ kind: 'error', why: 'HTTP 500' })).toBeNull();
  });

  it('all well: neither warning', () => {
    expect(peerWarnings({ kind: 'ready', panel: registered({}) })).toEqual({ tunnelDown: false, clockSkew: false });
  });

  it("this Tower's tunnel down, and its clock off, as the panel's own notes say them", () => {
    expect(peerWarnings({ kind: 'ready', panel: registered({ tunnel: 'down', clockSkewSince: 5 }) })).toEqual({ tunnelDown: true, clockSkew: true });
    const shown = render({ kind: 'ready', panel: registered({ tunnel: 'down', clockSkewSince: 5 }) }, '');
    expect(shown).toContain("This Tower's own tunnel is down");
    expect(shown).toContain('data-testid="peers-clock"');
  });

  it('a tunnel down is not a warning when the panel already says the Tower is not connected or not registered', () => {
    for (const problem of ['not-connected', 'not-registered'] as const) {
      const state = { kind: 'ready' as const, panel: registered({ tunnel: 'down', listing: { fresh: false, refreshedAt: 1, problem, retryAfterSec: null } }) };
      expect(peerWarnings(state)?.tunnelDown, problem).toBe(false);
      expect(render(state, '')).not.toContain("This Tower's own tunnel is down");
    }
  });
});

describe("Spec 2125: the account's coordinator in the Peers panel", () => {
  const listed = { fresh: true, refreshedAt: 1, problem: null, retryAfterSec: null };
  const peer = (over: Record<string, unknown>) => ({
    towerId: 'T',
    name: 'devvm',
    online: true,
    protocols: [1],
    remoteMessaging: 'on',
    mayMessage: [],
    mayRead: [],
    coordinator: false,
    asCoordinator: null,
    marks: [],
    ...over,
  });

  it('marks the coordinator row and says what it may do here as the coordinator; other rows carry neither', () => {
    const shown = render(
      {
        kind: 'ready',
        panel: panel({
          towerName: 'ana-s-mbp',
          listing: listed,
          towers: [
            peer({ name: 'mbp', coordinator: true, asCoordinator: 'may read this Tower; may not message it or read decisions' }),
            peer({ name: 'devvm' }),
          ] as never,
        }),
      },
      '',
    );
    expect(shown.match(/data-testid="peer-coordinator"/g)).toHaveLength(1);
    expect(shown).toContain("As the account's coordinator: may read this Tower; may not message it or read decisions");
    expect(shown.indexOf('data-peer="mbp"')).toBeLessThan(shown.indexOf('data-testid="peer-coordinator"'));
    expect(shown.indexOf('data-testid="peer-coordinator"')).toBeLessThan(shown.indexOf('data-peer="devvm"'));
    expect(shown).toContain('afx peer coordinator');
  });

  it("shows a Tower's read grants, and nothing when it has none", () => {
    const withRead = render(
      { kind: 'ready', panel: panel({ towerName: 'ana-s-mbp', listing: listed, towers: [peer({ mayRead: [{ recipient: 'machine and agents' }, { recipient: 'decisions' }] })] as never }) },
      '',
    );
    expect(withRead).toContain('May read here: machine and agents, decisions');
    const without = render({ kind: 'ready', panel: panel({ towerName: 'ana-s-mbp', listing: listed, towers: [peer({})] as never }) }, '');
    expect(without).not.toContain('data-testid="peer-may-read"');
  });

  it('renders names and sentences as text, never markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const shown = render(
      {
        kind: 'ready',
        panel: panel({
          towerName: 'ana-s-mbp',
          listing: listed,
          coordinator: connected({ sentence: `The account's coordinator (now ${evil}) may message every architect here and read this Tower: by connecting to Codev Cloud.` }),
          towers: [peer({ name: evil, coordinator: true, asCoordinator: evil, mayRead: [{ recipient: evil }] })] as never,
        }),
      },
      '',
    );
    expect(shown).not.toContain('<img');
    expect(shown).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

// ===========================================================================
// Spec 2402: the sentence, and Turn off for this machine
// ===========================================================================

const REGISTRATION = { serverUrl: 'https://cloud.example', towerId: '01JSELF0000000000000000AAA' };
const TURN_OFF = 'To turn it off for this machine: afx peer coordinator deny';
const DEFAULT_SENTENCE = `The account's coordinator (now mbp) may message every architect here and read this Tower: by connecting to Codev Cloud. ${TURN_OFF}`;
const DENIED_SENTENCE =
  "The account's coordinator (now mbp) may not message or read this Tower: turned off at this machine on 2026-12-16 18:00 UTC. " +
  'A person at this machine turns it back on with: afx peer coordinator allow';

/** The coordinator as a connected Tower gives it while nobody answered. */
function connected(over: Partial<PeerCoordinatorResponse> = {}): PeerCoordinatorResponse {
  return {
    coordinator: { state: 'named', towerId: '01JMBP00000000000000000000', name: 'mbp' },
    listedAt: 1,
    registration: REGISTRATION,
    towerName: 'ana-s-mbp',
    remoteMessaging: 'on',
    access: { why: 'connecting', since: null },
    may: { message: 'every architect here', read: true, readDecisions: false },
    maySentence: 'may message every architect here and read this Tower',
    sentence: DEFAULT_SENTENCE,
    ...over,
  };
}
const DENIED = connected({
  access: { why: 'denied', since: Date.UTC(2026, 11, 16, 18, 0, 0) },
  may: { message: null, read: false, readDecisions: false },
  maySentence: 'may not message or read this Tower',
  sentence: DENIED_SENTENCE,
});
const listed = { fresh: true, refreshedAt: 1, problem: null, retryAfterSec: null };
const ready = (coordinator: PeerCoordinatorResponse | undefined, over: Partial<PeerPanelResponse> = {}): PanelState => ({
  kind: 'ready',
  panel: panel({ towerName: 'ana-s-mbp', remoteMessaging: 'on', listing: listed, coordinator: coordinator as PeerCoordinatorResponse, ...over }),
});
const CONTROL = 'data-testid="peers-coordinator-turn-off"';
const QUESTION =
  "Turn off the account's coordinator on this Tower? It will not be able to message or read this Tower. A person at this machine turns it back on with: <code>afx peer coordinator allow</code>";

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe("Spec 2402: the account's coordinator's sentence and Turn off for this machine", () => {
  it('the reminder is gone from the template', () => {
    expect(html).not.toContain('coordinatorReminder');
    expect(html).not.toContain('peers-coordinator-reminder');
  });

  it("says Tower's sentence, its commands in code, with Turn off for this machine, whether or not a coordinator is named", () => {
    for (const named of [connected().coordinator, { state: 'none' }, { state: 'not-said' }] as PeerCoordinatorResponse['coordinator'][]) {
      const shown = render(ready(connected({ coordinator: named })), '');
      expect(shown, named.state).toContain(
        'data-testid="peers-coordinator-sentence">The account&#39;s coordinator (now mbp) may message every architect here and read this Tower: by connecting to Codev Cloud. To turn it off for this machine: <code>afx peer coordinator deny</code></p>',
      );
      expect(shown, named.state).toContain(`${CONTROL} onclick="peersCoordinatorAsk(true)">Turn off for this machine</button>`);
    }
    // The switch note's command is in code too.
    const off = render(ready(connected({ remoteMessaging: 'off', sentence: `${DEFAULT_SENTENCE}. Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this` })), '');
    expect(off).toContain('turns it on with: <code>afx peer on --a-human-explicitly-approved-this</code>');
  });

  it('offers the control through Codev Cloud as well', () => {
    expect(render(ready(connected(), { viaTunnel: true }), '')).toContain(CONTROL);
  });

  it('no control on the coordinator itself, once turned off (the undo command said instead), or while not connected', () => {
    const self = render(ready(connected({ coordinator: { state: 'self' }, sentence: "This Tower is your account's coordinator." })), '');
    expect(self).toContain('data-testid="peers-coordinator-sentence">This Tower is your account&#39;s coordinator.</p>');
    expect(self).not.toContain(CONTROL);
    const denied = render(ready(DENIED), '');
    expect(denied).toContain('turns it back on with: <code>afx peer coordinator allow</code></p>');
    expect(denied).not.toContain(CONTROL);
    expect(denied).not.toContain('peers-coordinator-confirm');
    const unregistered = render(ready(UNREGISTERED), '');
    expect(unregistered).not.toContain('data-testid="peers-coordinator"');
  });

  it('a Tower older than the sentence sends no coordinator: nothing is shown, and the panel still draws', () => {
    const shown = render(ready(undefined, { towers: [] }), '');
    expect(shown).toContain('data-testid="peers-panel"');
    expect(shown).not.toContain('data-testid="peers-coordinator"');
  });

  it('asks once, inline, with Turn off and Cancel; Cancel closes it, and nothing is sent', () => {
    const shown = mount();
    shown.renderPeers(ready(connected()));
    shown.peersCoordinatorAsk(true);
    expect(shown.html()).toContain(QUESTION);
    expect(shown.html()).toContain('data-testid="peers-coordinator-confirm-off" onclick="peersCoordinatorTurnOff()">Turn off</button>');
    expect(shown.html()).toContain('data-testid="peers-coordinator-cancel" onclick="peersCoordinatorAsk(false)">Cancel</button>');
    expect(shown.html()).not.toContain(CONTROL);
    // The question stays open across the panel's own redraw.
    shown.renderPeers(ready(connected()));
    expect(shown.html()).toContain(QUESTION);
    shown.peersCoordinatorAsk(false);
    expect(shown.html()).not.toContain('peers-coordinator-confirm');
    expect(shown.html()).toContain(CONTROL);
  });

  it('Turn off sends one deny as JSON under the registration drawn with, redraws from the answer, and asks for the panel again', async () => {
    const sent: Array<{ url: string; init: RequestInit }> = [];
    const shown = mount(async (url, init) => {
      sent.push({ url, init });
      return answer(200, { answer: 'deny', changes: [], removed: [], releasedWaiting: 0, coordinator: DENIED });
    });
    shown.renderPeers(ready(connected()));
    shown.peersCoordinatorAsk(true);
    const before = shown.generation();
    await shown.peersCoordinatorTurnOff();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('./api/peer/coordinator');
    expect(sent[0].init.method).toBe('POST');
    expect(sent[0].init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(sent[0].init.body))).toEqual({ answer: 'deny', registration: REGISTRATION });
    expect(shown.html()).toContain('turned off at this machine on <span class="peers-time">2026-12-16 18:00 UTC</span>. A person at this machine turns it back on with: <code>afx peer coordinator allow</code>');
    expect(shown.html()).not.toContain(CONTROL);
    expect(shown.html()).not.toContain('peers-coordinator-confirm');
    expect(shown.generation()).toBe(before + 1);
    expect(shown.refreshes()).toBe(1);
  });

  it('a refusal is said in the route\'s words; a changed registration asks for a reload; no answer is not called a failure', async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [
        async () => answer(409, { error: 'NOT_CONNECTED', message: "This Tower is not connected to Codev Cloud: there is no account's coordinator to change here." }),
        'This Tower is not connected to Codev Cloud: there is no account&#39;s coordinator to change here.',
      ],
      [
        async () => answer(409, { error: 'REGISTRATION_CHANGED', message: 'The answer was given under a Codev Cloud registration this Tower does not hold now: nothing was changed.' }),
        'The answer was given under a Codev Cloud registration this Tower does not hold now: nothing was changed. Reload the page to see the account&#39;s coordinator as it is now.',
      ],
      [async () => new Response('oops', { status: 500 }), 'Tower answered 500.'],
      [
        async () => {
          throw new Error('Failed to fetch');
        },
        'No answer from Tower (Failed to fetch): reload the page to see whether the account&#39;s coordinator was turned off.',
      ],
      [
        async () => answer(200, { what: 'else' }),
        'Tower&#39;s answer was not in the expected form: reload the page to see whether the account&#39;s coordinator was turned off.',
      ],
    ];
    for (const [respond, said] of cases) {
      const shown = mount(respond);
      shown.renderPeers(ready(connected()));
      shown.peersCoordinatorAsk(true);
      await shown.peersCoordinatorTurnOff();
      expect(shown.html(), said).toContain(`data-testid="peers-coordinator-refusal" role="alert">${said}</p>`);
      // The control is offered again; the panel was not asked for again.
      expect(shown.html(), said).toContain(CONTROL);
      expect(shown.refreshes(), said).toBe(0);
    }
  });

  it('a panel drawn under another registration starts afresh: the question and a refusal are dropped', async () => {
    const shown = mount(async () => answer(409, { error: 'REGISTRATION_CHANGED', message: 'changed.' }));
    shown.renderPeers(ready(connected()));
    shown.peersCoordinatorAsk(true);
    await shown.peersCoordinatorTurnOff();
    expect(shown.html()).toContain('peers-coordinator-refusal');
    shown.renderPeers(ready(connected({ registration: { serverUrl: 'https://cloud.example', towerId: '01JSELFAGAIN000000000000AA' } })));
    expect(shown.html()).not.toContain('peers-coordinator-refusal');
    expect(shown.html()).toContain(CONTROL);
  });
});
