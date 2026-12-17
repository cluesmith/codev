/**
 * Spec 2104 (F1, #2047): Claude Code's first-run screens, named.
 *
 * Driven by live recordings (`fixtures/first-run/`): Claude Code 2.1.340, run signed out in a
 * scratch home (HOME and CLAUDE_CONFIG_DIR both scratch, autoupdate off), on a pty that was sent
 * no key, each at 110x32 and at Tower's default 80x24 (the `-80x24` files). The folder-trust path
 * was replaced with a neutral one; nothing else was changed. The sign-in screen is the one `/login`
 * draws (given as a launch argument, not typed): onboarding's own sign-in step comes only after a
 * key on its theme screen. Each recording is rendered, at the size it was recorded, into the same
 * `SessionScreen` mirror Tower keeps for a terminal and read by the production readers, the render
 * gate's verdict (`classifyAgentScreen`) and the Machine Manager's readiness (`readScreenReadiness`).
 *
 * The negatives are never named: a signed-out Claude Code at its composer (recorded), and a
 * transcript quoting the trust question (written, `.written.` in its name: recording one would take
 * a model call).
 *
 * Then the words on each surface the server builds: the mail hold detail through `formatVerdict`,
 * the Machine Manager's not-ready reason and hold note, and the held-mail notices. `afx status` and
 * `afx manager status` are in `spec-2104-first-run-cli.test.ts`; `afx machine` and `GET /api/machine` in
 * `spec-2041-machine-status.test.ts`; the Machine Manager's state in `spec-2041-machine-manager-controls.test.ts`;
 * the page in `apps/web/__tests__/MachineManagerPane.test.tsx` and, at 360 px, in
 * `e2e/spec-2104-first-run-pane.test.ts`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FIRST_RUN_SCREENS,
  firstRunGateDetail,
  firstRunScreenWords,
  formatVerdict,
  isUnverifiableVerdict,
  type FirstRunScreen,
} from '@cluesmith/codev-sdk/hold-verdict';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { SessionScreen } from '../../terminal/session-screen.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { recognizeFirstRunScreen } from '../servers/first-run-screens.js';
import { classifyAgentScreen, formatOwnerNoticeBody, formatMachineManagerNoticeBody } from '../servers/mailbox-wiring.js';
import { AGY_PROFILE, CLAUDE_PROFILE, CODEX_PROFILE } from '../servers/gate-profiles.js';
import { notReadyReason, readScreenReadiness } from '../servers/machine-manager.js';
import { machineManagerHoldNote } from '../servers/machine-manager-presence.js';
import { STUB_SCREENS } from './helpers/machine-manager-stub-screens.mjs';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue, heldSummaryForWorkspace, setHeldVerdict } from '../db/mailbox.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'first-run');
const READINESS_FIXTURES = path.join(import.meta.dirname, 'fixtures', 'machine-manager-readiness');
const SIZES = [[110, 32], [80, 24]] as const;

/** Each recorded screen, and the screen it is. */
const RECORDED: Record<string, FirstRunScreen> = {
  'claude-folder-trust.txt': 'folder-trust',
  'claude-folder-trust-80x24.txt': 'folder-trust',
  'claude-onboarding.txt': 'onboarding',
  'claude-onboarding-80x24.txt': 'onboarding',
  'claude-bypass-permissions-warning.txt': 'bypass-permissions-warning',
  'claude-bypass-permissions-warning-80x24.txt': 'bypass-permissions-warning',
  'claude-sign-in.txt': 'sign-in',
  'claude-sign-in-80x24.txt': 'sign-in',
};

/** The size a fixture was recorded at: `-<cols>x<rows>` in its name, else 110x32. */
function recordedSize(name: string): readonly [number, number] {
  const size = /-(\d+)x(\d+)\./.exec(name);
  return size ? [Number(size[1]), Number(size[2])] : [110, 32];
}

function fixture(name: string, dir = FIXTURES): string {
  return fs.readFileSync(path.join(dir, name), 'utf8');
}

function mirrorOf(raw: string, cols: number, rows: number): SessionScreen {
  const screen = new SessionScreen(cols, rows);
  screen.feed(raw);
  return screen;
}

/** A stand-in for the live session: only its screen mirror is read. */
function sessionShowing(raw: string, cols: number, rows: number): PtySession {
  return { gateScreen: mirrorOf(raw, cols, rows) } as unknown as PtySession;
}

/** The rendered viewport, one line per row, as the render gate reads it. */
async function viewportText(raw: string, cols: number, rows: number): Promise<string> {
  const { term } = await mirrorOf(raw, cols, rows).read();
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) lines.push(buf.getLine(buf.viewportY + i)?.translateToString(true) ?? '');
  return lines.join('\n');
}

describe('Spec 2104 F1 — each recorded Claude Code screen is named, the negatives are not', () => {
  it('the fixtures are the four screens at two sizes and two negatives', () => {
    expect(fs.readdirSync(FIXTURES).sort()).toEqual([
      ...Object.keys(RECORDED),
      'claude-quoted-trust.written.negative.txt',
      'claude-signed-out-composer.negative.txt',
    ].sort());
  });

  it('the fixtures carry no machine path or account', () => {
    for (const name of fs.readdirSync(FIXTURES)) {
      const text = fixture(name);
      expect(text, name).not.toMatch(/\/Users\/|\/home\/[a-z]|claude-501|@[a-z0-9-]+\.[a-z]{2,}/i);
    }
  });

  for (const [name, screen] of Object.entries(RECORDED)) {
    const [cols, rows] = recordedSize(name);
    it(`${name} (recorded at ${cols}x${rows}): the recognizer, the gate's detail and the readiness reading all name ${screen}`, async () => {
      const raw = fixture(name);
      expect(recognizeFirstRunScreen('claude', await viewportText(raw, cols, rows))).toBe(screen);
      const verdict = await classifyAgentScreen(sessionShowing(raw, cols, rows), CLAUDE_PROFILE);
      expect(verdict).toEqual({ clean: false, reason: 'busy', detail: firstRunGateDetail(screen) });
      expect(await readScreenReadiness(sessionShowing(raw, cols, rows), CLAUDE_PROFILE)).toEqual({ kind: 'not-ready', screen });
    });
  }

  // Spec 2041's recordings, of Claude Code 2.1.334: an older version's screens read the same.
  for (const [name, screen] of [['claude-trust.not-ready.txt', 'folder-trust'], ['claude-firstrun.not-ready.txt', 'onboarding']] as const) {
    it(`Spec 2041's ${name} (an older Claude Code) names ${screen}`, async () => {
      const raw = fixture(name, READINESS_FIXTURES);
      expect(await readScreenReadiness(sessionShowing(raw, 110, 32), CLAUDE_PROFILE)).toEqual({ kind: 'not-ready', screen });
    });
  }

  it('a signed-out Claude Code at its composer (recorded) is a ready prompt, never the sign-in screen', async () => {
    const raw = fixture('claude-signed-out-composer.negative.txt');
    expect(recognizeFirstRunScreen('claude', await viewportText(raw, 110, 32))).toBeNull();
    expect(await readScreenReadiness(sessionShowing(raw, 110, 32), CLAUDE_PROFILE)).toEqual({ kind: 'ready' });
  });

  it("Spec 2041's recorded ready prompt is never a first-run screen", async () => {
    const raw = fixture('claude-prompt.ready.txt', READINESS_FIXTURES);
    expect(recognizeFirstRunScreen('claude', await viewportText(raw, 110, 32))).toBeNull();
  });

  for (const [cols, rows] of SIZES) {
    it(`a transcript quoting the trust question at ${cols}x${rows} is held as user text, not named`, async () => {
      const raw = fixture('claude-quoted-trust.written.negative.txt');
      // Every line of the question is on screen; the composer and status line below it are not the dialog's.
      const text = await viewportText(raw, cols, rows);
      expect(text).toContain('Quick safety check: Is this a project you created or one you trust?');
      expect(text).toContain('Yes, I trust this folder');
      expect(recognizeFirstRunScreen('claude', text)).toBeNull();
      expect(await classifyAgentScreen(sessionShowing(raw, cols, rows), CLAUDE_PROFILE)).toEqual({ clean: false, reason: 'busy', detail: 'user-text', inputBoxText: 'thanks, I answered it' });
      expect(await readScreenReadiness(sessionShowing(raw, cols, rows), CLAUDE_PROFILE)).toEqual({ kind: 'not-ready', screen: null });
    });
  }
});

describe('Spec 2104 F1 — the recognizer identifies positively, and only Claude Code', () => {
  const trust = [
    ' Quick safety check: Is this a project you created or one you trust?',
    '',
    ' ❯ Yes, I trust this folder',
    '   No, exit',
    '',
    ' Enter to confirm · Esc to cancel',
  ];

  it('the whole dialog is named', () => {
    expect(recognizeFirstRunScreen('claude', trust.join('\n'))).toBe('folder-trust');
  });

  it('one distinctive line is never enough', () => {
    expect(recognizeFirstRunScreen('claude', [trust[0], trust[5]].join('\n'))).toBeNull();
    expect(recognizeFirstRunScreen('claude', [trust[2], trust[3], trust[5]].join('\n'))).toBeNull();
    expect(recognizeFirstRunScreen('claude', ' Select login method:\n')).toBeNull();
    expect(recognizeFirstRunScreen('claude', ' WARNING: Claude Code running in Bypass Permissions mode\n ❯ 1. No, exit\n')).toBeNull();
  });

  it('a line that only contains an answer is not that answer', () => {
    const quoted = [trust[0], '', ' ❯ "Yes, I trust this folder" was the default', '   No, exit', '', trust[5]];
    expect(recognizeFirstRunScreen('claude', quoted.join('\n'))).toBeNull();
  });

  it('the dialog must end the screen: text after it is not the dialog', () => {
    expect(recognizeFirstRunScreen('claude', [...trust, '', '❯ hello'].join('\n'))).toBeNull();
  });

  it('a boxed dialog (borders either side of each line) is named too', () => {
    const boxed = ['╭────────╮', ...trust.map((line) => `│ ${line.padEnd(72)} │`), '╰────────╯'];
    // The box's bottom edge ends the screen, so the footer moves inside it.
    expect(recognizeFirstRunScreen('claude', boxed.slice(0, -1).join('\n'))).toBe('folder-trust');
  });

  it('every other harness, and an empty screen, is never named', () => {
    for (const harness of ['codex', 'agy', 'opencode', 'gemini', '']) {
      expect(recognizeFirstRunScreen(harness, trust.join('\n')), harness).toBeNull();
    }
    expect(recognizeFirstRunScreen('claude', '')).toBeNull();
    expect(recognizeFirstRunScreen('claude', '\n\n   \n')).toBeNull();
  });

  it("Codex's recorded sign-in screen keeps today's wording: no first-run detail, no screen", async () => {
    const raw = fixture('codex-signin.not-ready.txt', READINESS_FIXTURES);
    const verdict = await classifyAgentScreen(sessionShowing(raw, 110, 32), CODEX_PROFILE);
    expect(verdict.detail).not.toMatch(/^(first-run:|sign-in$)/);
    expect(await readScreenReadiness(sessionShowing(raw, 110, 32), CODEX_PROFILE)).toEqual({ kind: 'not-ready', screen: null });
  });

  it("a Claude Code screen read under another harness's profile is not named", async () => {
    const raw = fixture('claude-folder-trust.txt');
    for (const profile of [CODEX_PROFILE, AGY_PROFILE]) {
      const verdict = await classifyAgentScreen(sessionShowing(raw, 110, 32), profile);
      expect(verdict.clean, profile.app).toBe(false);
      expect(verdict.detail, profile.app).not.toMatch(/^(first-run:|sign-in$)/);
    }
  });

  it("the stub Machine Manager's named screens are named, and its unworded trust screen is not", async () => {
    const named: Record<string, FirstRunScreen | null> = { 'folder-trust': 'folder-trust', onboarding: 'onboarding', 'sign-in': 'sign-in', trust: null };
    for (const [name, screen] of Object.entries(named)) {
      const raw = STUB_SCREENS[name as keyof typeof STUB_SCREENS];
      expect(await readScreenReadiness(sessionShowing(raw, 80, 24), CLAUDE_PROFILE), name).toEqual({ kind: 'not-ready', screen });
    }
  });
});

describe('Spec 2104 F1 — the words', () => {
  const WORDS: Record<FirstRunScreen, string> = {
    'folder-trust': 'waiting for your answer in its terminal: Claude Code asks whether to trust this folder',
    onboarding: "waiting for your answer in its terminal: Claude Code's first-run setup asks you to choose its theme",
    'bypass-permissions-warning': 'waiting for your answer in its terminal: Claude Code asks you to accept its bypass-permissions warning',
    'sign-in': 'waiting for you to sign in',
  };

  it('each screen has its words, and they are the hold reason on mail to that agent (formatVerdict)', () => {
    expect([...FIRST_RUN_SCREENS].sort()).toEqual(Object.keys(WORDS).sort());
    for (const screen of FIRST_RUN_SCREENS) {
      expect(firstRunScreenWords(screen)).toBe(WORDS[screen]);
      expect(formatVerdict('busy', firstRunGateDetail(screen))).toBe(WORDS[screen]);
      expect(isUnverifiableVerdict('busy', firstRunGateDetail(screen))).toBe(false);
    }
  });

  it("every other hold keeps today's wording", () => {
    expect(formatVerdict('busy', 'no-composer-marker')).toBe('busy:no-composer-marker');
    expect(formatVerdict('busy', 'user-text')).toBe('busy:user-text');
    expect(formatVerdict('no-live-pty', null)).toBe('no-live-pty');
  });

  it("the Machine Manager's not-ready reason names the screen and how to answer it; an unnamed screen keeps today's reason", () => {
    expect(notReadyReason(45_000, 'folder-trust')).toBe(
      `${WORDS['folder-trust']}. Run \`afx manager attach\` to answer it, or answer it in its pane on Tower's page`,
    );
    expect(notReadyReason(45_000, 'sign-in')).toMatch(/^waiting for you to sign in\. Run `afx manager attach`/);
    expect(notReadyReason(45_000, null)).toBe(notReadyReason(45_000));
    expect(notReadyReason(45_000)).toContain('has not reached its ready prompt within 45 s');
  });

  it("the hold note beside mail to a Machine Manager at a named screen carries the words", () => {
    const state: MachineManagerState = {
      state: 'not-ready', harness: 'claude', reason: notReadyReason(45_000, 'onboarding'), firstRunScreen: 'onboarding',
      readinessKnown: true, address: 'manager', since: '2026-12-08T00:00:00.000Z', terminalId: 'sm-1',
    };
    expect(machineManagerHoldNote(state)).toBe(
      `The Machine Manager is not ready: ${state.reason}. Messages to it are delivered once it reaches its ready prompt.`,
    );
  });

  it('the held-mail notice to an owner names the screen and the person as the remedy, never a command that writes to it', () => {
    const body = formatOwnerNoticeBody({
      workspacePath: '/srv/first-run-fixture/workspace', toAgent: 'builder-spir-1', reason: 'busy',
      detail: 'first-run:folder-trust', ageMs: 10 * 60_000, heldCount: 2, streak: 3,
    } as Parameters<typeof formatOwnerNoticeBody>[0]);
    expect(body).toContain(`(${WORDS['folder-trust']}, re-confirmed across 3 consecutive gate checks)`);
    expect(body).toContain('Only a person can answer that, in its terminal');
    expect(body).not.toMatch(/afx (interrupt|send)/);
    expect(body).not.toContain('REPAINTED');
  });

  it('the held-mail notice to a sender of the Machine Manager names the screen', () => {
    const body = formatMachineManagerNoticeBody({ reason: 'busy', detail: 'sign-in', streak: 1, heldCount: 1, ageMs: 60_000 }, null);
    expect(body).toContain(`(${WORDS['sign-in']})`);
    expect(body).toContain('A person answers that in its terminal (`afx manager attach`)');
    expect(body).not.toContain('Its prompt is in use');
  });
});

describe("Spec 2104 F1 — the held summary carries each agent's newest gate detail (afx status reads it)", () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-first-run-'));
    db = new Database(path.join(dir, 'global.db'));
    db.exec(GLOBAL_SCHEMA);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function held(toAgent: string, at: number): string {
    return enqueue(db, { workspacePath: '/ws', toAgent, body: 'b', formattedMessage: 'b', reason: 'busy' }, at).id;
  }

  it("names the detail of each agent's most recently updated held row, and null when it has none", () => {
    const first = held('builder-a', 1_000);
    const second = held('builder-a', 2_000);
    setHeldVerdict(db, first, 'busy', 'user-text', 3_000);
    setHeldVerdict(db, second, 'busy', 'first-run:folder-trust', 4_000);
    held('main', 5_000);
    const architectRow = held('main', 6_000);
    setHeldVerdict(db, architectRow, 'busy', 'sign-in', 7_000);
    held('builder-b', 8_000);

    const summary = heldSummaryForWorkspace(db, '/ws', 10_000);
    const byAgent = Object.fromEntries(summary.byAgent.map((a) => [a.toAgent, a]));
    expect(byAgent['builder-a']).toMatchObject({ count: 2, latestDetail: 'first-run:folder-trust' });
    expect(byAgent.main).toMatchObject({ count: 2, latestDetail: 'sign-in' });
    expect(byAgent['builder-b']).toMatchObject({ count: 1, latestDetail: null });
    expect(summary.total).toBe(5);

    // The person answers; the gate's next reading of builder-a's screen is a draft.
    setHeldVerdict(db, first, 'busy', 'user-text', 11_000);
    setHeldVerdict(db, second, 'busy', 'user-text', 11_000);
    expect(heldSummaryForWorkspace(db, '/ws', 12_000).byAgent.find((a) => a.toAgent === 'builder-a')?.latestDetail).toBe('user-text');
  });
});
