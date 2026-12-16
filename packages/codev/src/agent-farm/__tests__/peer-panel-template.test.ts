/**
 * Spec 1967, plan phase 13 (the architect's ruling on the Peers panel): the section is hidden on a
 * Tower with no Codev Cloud registration while remote messaging is off, and shown in every other
 * case. The template's own `peersPanelShown()` and `renderPeers()` are evaluated from
 * `templates/tower.html` with a stubbed `document`, as `pir-1914-ide-cloud-availability.test.ts`
 * does for `openIde()`. The browser check of the hidden side is `e2e/peers-panel.test.ts`.
 *
 * Spec 2045 (R14, R1): the panel is on the Machine tab, below its figures, and its two warnings
 * about this Tower (`peerWarnings()`) are also handed to the Overview's machine line.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { PeerPanelResponse } from '@cluesmith/codev-types';
import { COORDINATOR_MAY_NOTHING, coordinatorReminderText } from '../peer/coordinator-words.js';

const towerHtmlPath = path.resolve(import.meta.dirname, '../../../templates/tower.html');
const html = fs.readFileSync(towerHtmlPath, 'utf-8');

function fnSource(signature: string): string {
  const escaped = signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(`function ${escaped} \\{[\\s\\S]*?\\n    \\}`));
  expect(match, signature).not.toBeNull();
  return match![0];
}

function panel(over: Partial<PeerPanelResponse>): PeerPanelResponse {
  return {
    remoteMessaging: 'off',
    towerName: null,
    tunnel: 'down',
    relay: { state: 'unknown', why: null },
    listing: { fresh: false, refreshedAt: null, problem: 'not-connected', retryAfterSec: null },
    towers: [],
    clockSkewSince: null,
    coordinatorReminder: null,
    viaTunnel: false,
    ...over,
  };
}

const peersPanelShown = new Function(`${fnSource('peersPanelShown(panel)')}\nreturn peersPanelShown;`)() as (
  panel: PeerPanelResponse,
) => boolean;

/** The template's renderPeers() and the helpers it calls, against a stubbed container. */
function render(state: { kind: 'ready'; panel: PeerPanelResponse }, before: string): string {
  const container = { innerHTML: before };
  const document = { getElementById: (id: string) => (id === 'peers-container' ? container : null) };
  const helpers = [
    'escapeHtml(str)',
    'peerTime(epochMs)',
    'peerModeText(mode)',
    'peerMayMessage(tower)',
    'peerMayRead(tower)',
    'peerMarkText(mark)',
    'peerItsSwitch(state)',
    'renderPeerRow(tower)',
    'peersListingNote(panel)',
    'peersRelayNote(relay)',
    'peersCoordinatorReminder(panel)',
    'peersPanelShown(panel)',
    'peerWarnings(state)',
    'renderPeers(state)',
  ].map(fnSource);
  const run = new Function('document', `${helpers.join('\n')}\nreturn renderPeers;`)(document) as (s: typeof state) => void;
  run(state);
  return container.innerHTML;
}

describe('Spec 1967: when the Peers section is shown', () => {
  it('is hidden on a Tower with no Codev Cloud registration while remote messaging is off', () => {
    const unregisteredOff = panel({});
    expect(peersPanelShown(unregisteredOff)).toBe(false);
    // A section shown by an earlier answer goes away too.
    expect(render({ kind: 'ready', panel: unregisteredOff }, '<section data-testid="peers-panel"></section>')).toBe('');
  });

  it('is shown on a registered Tower with the switch off, and on an unregistered one with it on', () => {
    const registeredOff = panel({ towerName: 'ana-s-mbp', listing: { fresh: true, refreshedAt: 1, problem: null, retryAfterSec: null } });
    const unregisteredOn = panel({ remoteMessaging: 'on' });
    expect(peersPanelShown(registeredOff)).toBe(true);
    expect(peersPanelShown(unregisteredOn)).toBe(true);
    expect(render({ kind: 'ready', panel: registeredOff }, '')).toContain('data-testid="peers-panel"');
    const shownOn = render({ kind: 'ready', panel: unregisteredOn }, '');
    expect(shownOn).toContain('data-testid="peers-panel"');
    expect(shownOn).toContain('This Tower is not connected to Codev Cloud');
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

  it('shows the reminder, line by line, and nothing when there is none', () => {
    const reminder = "The account's coordinator (mbp) may not message or read this Tower.\nA person allows it on the Attention tab of this Tower's page, or with: afx peer coordinator allow";
    const shown = render({ kind: 'ready', panel: panel({ towerName: 'ana-s-mbp', listing: listed, coordinatorReminder: reminder }) }, '');
    expect(shown).toContain(
      'data-testid="peers-coordinator-reminder">The account&#39;s coordinator (mbp) may not message or read this Tower.<br>A person allows it on the Attention tab of this Tower&#39;s page, or with: <code>afx peer coordinator allow</code></p>',
    );
    expect(render({ kind: 'ready', panel: panel({ towerName: 'ana-s-mbp', listing: listed }) }, '')).not.toContain('peers-coordinator-reminder');
  });

  it('renders names and sentences as text, never markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const shown = render(
      {
        kind: 'ready',
        panel: panel({
          towerName: 'ana-s-mbp',
          listing: listed,
          coordinatorReminder: `The account's coordinator (${evil}) may not message or read this Tower.`,
          towers: [peer({ name: evil, coordinator: true, asCoordinator: evil, mayRead: [{ recipient: evil }] })] as never,
        }),
      },
      '',
    );
    expect(shown).not.toContain('<img');
    expect(shown).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe("Spec 2388: the Peers panel's note through Codev Cloud names the coordinator question's exception", () => {
  const registered = (over: Partial<PeerPanelResponse>) => panel({
    towerName: 'ana-s-mbp',
    tunnel: 'up',
    listing: { fresh: true, refreshedAt: 1, problem: null, retryAfterSec: null },
    ...over,
  });
  const EXCEPTION = "The account's coordinator question is the exception: answer it on the Attention tab.";

  it('through Codev Cloud, the note that turning on and granting are done at the machine says the question is answered on the Attention tab', () => {
    const shown = render({ kind: 'ready', panel: registered({ viaTunnel: true }) }, '');
    const note = shown.match(/<p class="peers-note" data-testid="peers-via-cloud">([\s\S]*?)<\/p>/);
    expect(note).not.toBeNull();
    expect(note![1]).toContain('Turning remote messaging on and granting a peer are not available through Codev Cloud');
    expect(note![1].endsWith(EXCEPTION)).toBe(true);
  });

  it('at the machine, nothing new', () => {
    const shown = render({ kind: 'ready', panel: registered({ viaTunnel: false }) }, '');
    expect(shown).not.toContain('peers-via-cloud');
    expect(shown).not.toContain('Attention tab');
  });

  it("the reminder's second line still ends in the command, shown in its code face, and names the Attention tab", () => {
    // Tower's own words, as `GET /api/peer/panel` carries them.
    const reminder = coordinatorReminderText('hub', COORDINATOR_MAY_NOTHING);
    const shown = render({ kind: 'ready', panel: registered({ coordinatorReminder: reminder }) }, '');
    expect(shown).toContain("A person allows it on the Attention tab of this Tower&#39;s page, or with: <code>afx peer coordinator allow</code>");
  });
});
