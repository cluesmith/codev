/**
 * Render-empty gate (Spec 1313, Phase 2) — classifier + profile tests.
 *
 * The fixture suite classifies REAL captured byte streams from claude 2.1.212 and
 * codex (captured under a PTY the same way the spike measured them; see
 * `codev/spikes/1265-poc/exp-g2-glite-prod-path.mjs`). Each fixture is the raw
 * PTY output for one screen state; the test pushes it through the production
 * `RingBuffer` and classifies the reconstruction — the exact
 * `ringBuffer.getAll().join('\n')` data path the live gate uses. Filenames encode
 * the expected verdict: `<app>-<state>.<clean|busy>.txt`.
 *
 * Synthetic ANSI cases pin the individual classifier branches deterministically;
 * `resolveProfile` cases pin the strict, fail-safe app-identity mapping.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import xtermHeadless from '@xterm/headless';
import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import { RingBuffer } from '../../terminal/ring-buffer.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { classifyScreen, classifyBuffer, composerRegionFingerprint, isLocated, locateComposerRegion } from '../servers/render-gate.js';
import type { RingSnapshot, GateProfile, GateVerdict } from '../servers/render-gate.js';
import { CLAUDE_PROFILE, CODEX_PROFILE, AGY_PROFILE, resolveProfile } from '../servers/gate-profiles.js';

// Default-imported for the same CJS-interop reason `render-gate.ts` documents (the named export
// is not statically analyzable); the negative control below builds its own throwaway terminal.
const { Terminal } = xtermHeadless;

const COLS = 110;
const ROWS = 32;
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const INV = '\x1b[7m'; // SGR-7 inverse (claude's software block cursor over the ghost's first char)
const INV_OFF = '\x1b[27m'; // SGR-27 inverse off
const PAL8 = '\x1b[38;5;8m'; // agy's placeholder gray
const PAL12 = '\x1b[38;5;12m'; // agy's marker / selected-option bright blue
const PAL4 = '\x1b[38;5;4m'; // agy's transcript echo of a submitted turn (`> <message>`)
const FG = '\x1b[39m'; // reset foreground to default

/**
 * Park the cursor at a 1-based row/col. agy's profile anchors its marker to the cursor
 * row (#1474), so a synthetic agy screen must place the cursor the way the real TUI does
 * — on the composer input row. Absolute positioning, so it is independent of how the
 * `RingBuffer` round-trip rewrites line endings.
 */
function cursorAt(row: number, col: number): string {
  return `\x1b[${row};${col}H`;
}

/** The app hides the cursor (DECTCEM): while it draws a frame, under most panels, and over its own drawn one. */
const HIDE_CURSOR = '\x1b[?25l';

/** Production data path: raw PTY bytes → RingBuffer.pushData → getAll().join('\n'). */
function snapshotFromRaw(raw: string, cols = COLS, rows = ROWS): RingSnapshot {
  const ring = new RingBuffer(1000);
  ring.pushData(raw);
  return { replay: ring.getAll().join('\n'), cols, rows };
}

/** Build a raw \r\n-terminated screen from lines. */
function screen(...lines: string[]): string {
  return lines.map((l) => l + '\r\n').join('');
}

const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/gate', import.meta.url));

/** The size a fixture was recorded at: a `-<cols>x<rows>` suffix names one other than 110x32. */
function sizeOf(name: string): [cols: number, rows: number] {
  const size = /-(\d+)x(\d+)\./.exec(name);
  return size ? [Number(size[1]), Number(size[2])] : [COLS, ROWS];
}

/** A fixture's bytes, through the production data path, at the size it was recorded at. */
function fixtureSnapshot(name: string): RingSnapshot {
  return snapshotFromRaw(readFileSync(`${FIXTURE_DIR}/${name}`, 'utf8'), ...sizeOf(name));
}

function profileForFixture(name: string): GateProfile {
  if (name.startsWith('codex')) return CODEX_PROFILE;
  if (name.startsWith('agy')) return AGY_PROFILE;
  return CLAUDE_PROFILE; // claude-* and the marker-less wrapper/boot fixture
}

describe('render-gate — real captured fixtures (Spec 1313)', () => {
  const fixtures = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.txt')).sort();

  it('the required states are all captured (claude+codex idle/draft/menu/picker, agy idle/bare-marker/draft/menu/trust/turn-echo/torn, wrapper/boot)', () => {
    for (const required of [
      'claude-idle.clean',
      'claude-draft.busy',
      'claude-menu.busy',
      'claude-picker.busy',
      'codex-idle.clean',
      'codex-draft.busy',
      'codex-menu.busy',
      'codex-picker.busy',
      // #1858 — codex-cli 0.167.2's capitalised status line (rows captured by another workspace).
      'codex1672-idle-80x24.clean',
      'codex1672-draft-80x24.busy',
      // #2427 — codex-cli 0.177.4 with a Tower frame left on its line (rows from a capture).
      'codex2427-stranded-frame-120x40.busy',
      'agy-idle.clean',
      'agy-draft.busy',
      'agy-trust.busy',
      // #1474 — the states that pin the tightened agy marker (all real captures).
      'agy-menu.busy',
      'agy-baremarker.clean',
      'agy-turn-echo.clean',
      'agy-torn-echo.busy',
      // #2015 — agy 1.5.x, which draws its composer in 24-bit colour (all real captures).
      'agy15-idle.clean',
      'agy15-baremarker.clean',
      'agy15-draft.busy',
      'agy15-menu.busy',
      'agy15-trust.busy',
      'agy15-turn-echo.clean',
      'agy15-torn-echo.busy',
      'wrapper-boot.busy',
    ]) {
      expect(fixtures.some((f) => f.startsWith(required))).toBe(true);
    }
  });

  // Issue #1664: the composer-region FINGERPRINT is bounded by the same `locateComposerRegion`
  // the classifier uses, so it must locate a region on exactly the screens the classifier calls
  // clean — for every profile, not just claude's, whose live TUI is the only one the #1664
  // acceptance harness drove. codex bounds its composer with a status line and agy with a rule,
  // so these captures are where those two region shapes are exercised.
  for (const name of fixtures.filter((f) => f.includes('.clean.'))) {
    it(`${name} → fingerprints a locatable composer region`, async () => {
      const profile = profileForFixture(name);
      const snapshot = fixtureSnapshot(name);
      const term = new Terminal({ cols: snapshot.cols, rows: snapshot.rows, allowProposedApi: true, scrollback: 2000 });
      try {
        await new Promise<void>((resolve) => term.write(snapshot.replay, resolve));
        const fingerprint = composerRegionFingerprint(term, snapshot.cols, snapshot.rows, profile);
        // A clean screen always yields one — a null here would hold every message to that app.
        expect(fingerprint).not.toBeNull();
        // …and it is a pure function of the rendered screen, so re-reading is identical.
        expect(composerRegionFingerprint(term, snapshot.cols, snapshot.rows, profile)).toBe(fingerprint);
      } finally {
        term.dispose();
      }
    });
  }

  it('a draft moves the fingerprint for every profile that captured one', async () => {
    // A `-<cols>x<rows>` size suffix may sit between the state and the verdict (#1858).
    const drafts = fixtures.filter((f) => /-draft(?:-\d+x\d+)?\.busy\./.test(f));
    // Without this the loop below is vacuous if the fixture naming ever drifts, and a test that
    // asserts nothing passes loudest.
    expect(drafts.length).toBeGreaterThanOrEqual(3); // claude, codex, agy
    for (const name of drafts) {
      const profile = profileForFixture(name);
      const idle = fixtures.find((f) => f.startsWith(`${name.split('-')[0]}-`) && /-idle(?:-\d+x\d+)?\.clean\./.test(f));
      expect(idle).toBeDefined();
      const fp = async (fixture: string): Promise<string | null> => {
        const snapshot = fixtureSnapshot(fixture);
        const term = new Terminal({ cols: snapshot.cols, rows: snapshot.rows, allowProposedApi: true, scrollback: 2000 });
        try {
          await new Promise<void>((resolve) => term.write(snapshot.replay, resolve));
          return composerRegionFingerprint(term, snapshot.cols, snapshot.rows, profile);
        } finally {
          term.dispose();
        }
      };
      expect(await fp(name)).not.toBe(await fp(idle as string));
    }
  });

  for (const name of fixtures) {
    const expectClean = name.includes('.clean.');
    it(`${name} → ${expectClean ? 'clean' : 'busy'}`, async () => {
      const verdict = await classifyScreen(fixtureSnapshot(name), profileForFixture(name));
      expect(verdict.clean).toBe(expectClean);
      if (!expectClean) expect(verdict.reason).toBe('busy');
    });
  }

  /**
   * #1474 — the tightened agy marker, asserted on REAL agy 1.1.13 captures. The filename
   * loop above already pins each verdict; these pin the *reason*, which is the whole point:
   * on every one of these screens the old text-only `/^> /` marker selected a row that is
   * not the composer (or missed the composer entirely), so the region it bounded was the
   * wrong region. Getting `busy` out of a mis-bounded region is luck, not a guarantee.
   */
  describe('agy marker anchors (#1474)', () => {
    const verdictFor = async (name: string) =>
      classifyScreen(snapshotFromRaw(readFileSync(`${FIXTURE_DIR}/${name}`, 'utf8')), AGY_PROFILE);

    it('the slash menu: the marker is the composer, NOT the menu selection row below it', async () => {
      // The menu's selected item renders `> /add-dir …` in palette-12 — the same glyph AND
      // the same color as the composer marker — and it sits BELOW the composer, so
      // last-match-wins picked it. Only the cursor row separates them. `user-text` here is
      // the `/` the user typed into the composer: the right region, counted correctly.
      expect(await verdictFor('agy-menu.busy.txt')).toMatchObject({ clean: false, detail: 'user-text' });
    });

    it('the trust dialog: no composer on screen at all ⇒ no-composer-marker', async () => {
      // Its selected `> Yes, I trust this folder` option is palette-12 too, but the cursor
      // is parked off that row. Held for the honest reason — there is no composer — rather
      // than by the incidental absence of a rule line beneath the option.
      expect(await verdictFor('agy-trust.busy.txt')).toMatchObject({ clean: false, detail: 'no-composer-marker' });
    });

    it('a torn mid-repaint frame: the palette-4 turn echo is never mistaken for a composer', async () => {
      // Real bytes, cut mid-repaint (the shape #1361 documents for the adopt seed): the
      // composer row is gone and the only `> ` row left is agy's echo of the submitted
      // message. That row must not become a marker — this is the false-CLEAN direction.
      expect(await verdictFor('agy-torn-echo.busy.txt')).toMatchObject({ clean: false, detail: 'no-composer-marker' });
    });

    it('a turn echo ABOVE an empty composer does not steal the marker (still clean)', async () => {
      // The companion to the torn case: when the composer IS on screen, an earlier `> `
      // echo must not shift the verdict. Guards against over-tightening into a false HOLD.
      expect(await verdictFor('agy-turn-echo.clean.txt')).toMatchObject({ clean: true, detail: 'empty' });
    });

    it('the bare `>` composer (no-hint mode) is recognized — closes a pre-existing false HOLD', async () => {
      // agy renders the empty composer as a bare `>` in its no-hint mode; right-trimmed
      // that is `">"`, which `/^> /` never matched, so EVERY message to an agy in that mode
      // was held forever. The marker's separator is now `\s|$`.
      expect(await verdictFor('agy-baremarker.clean.txt')).toMatchObject({ clean: true, detail: 'empty' });
    });
  });

  /**
   * Issue #2015 — REAL agy 1.5.20 captures. agy 1.5.x draws its composer glyph and idle hint in
   * 24-bit colour (`rgb(138,180,248)` / `rgb(154,160,166)`), where 1.1.13 used palette 12 / 8, so
   * a palette-only profile found no marker on any of these screens and held every message to an
   * agy 1.5.x agent forever. Each assertion pins the REASON, as the #1474 block above does.
   */
  describe('agy 1.5.x 24-bit colours (#2015)', () => {
    const verdictFor = async (name: string, profile: GateProfile = AGY_PROFILE) =>
      classifyScreen(snapshotFromRaw(readFileSync(`${FIXTURE_DIR}/${name}`, 'utf8')), profile);

    it('an idle composer, a bare-marker composer and an empty composer after a turn are clean', async () => {
      for (const name of ['agy15-idle.clean.txt', 'agy15-baremarker.clean.txt', 'agy15-turn-echo.clean.txt']) {
        expect(await verdictFor(name), name).toMatchObject({ clean: true, detail: 'empty' });
      }
    });

    it('the pre-#2015 palette-only anchors find no composer on those screens (the reported hold)', async () => {
      const paletteOnly: GateProfile = { ...AGY_PROFILE, markerFg: [{ palette: 12 }], placeholderFg: [{ palette: 8 }] };
      for (const name of ['agy15-idle.clean.txt', 'agy15-baremarker.clean.txt', 'agy15-turn-echo.clean.txt']) {
        expect(await verdictFor(name, paletteOnly), name).toMatchObject({ clean: false, detail: 'no-composer-marker' });
      }
    });

    it('the gray hint is placeholder only because the profile lists its RGB value', async () => {
      // With the marker found but the hint's colour unlisted, `Auto mode: …` counts as typed text.
      const markerOnly: GateProfile = { ...AGY_PROFILE, placeholderFg: [{ palette: 8 }] };
      expect(await verdictFor('agy15-idle.clean.txt', markerOnly)).toMatchObject({ clean: false, detail: 'user-text' });
    });

    it('a draft and the slash menu are busy, judged on the composer row', async () => {
      // The menu's selection cursor `> /add-dir` is the marker's exact colour and weight, and sits
      // below the composer; only the cursor-row anchor separates it, as on 1.1.13. `user-text` is
      // the `/` typed into the composer.
      expect(await verdictFor('agy15-draft.busy.txt')).toMatchObject({ clean: false, detail: 'user-text' });
      expect(await verdictFor('agy15-menu.busy.txt')).toMatchObject({ clean: false, detail: 'user-text' });
    });

    it('the trust dialog has no composer', async () => {
      expect(await verdictFor('agy15-trust.busy.txt')).toMatchObject({ clean: false, detail: 'no-composer-marker' });
    });

    it('a BOLD turn echo under the cursor is not the marker, and the weight is what rules it out', async () => {
      // agy mid-paint: the echo of the submitted turn is drawn with the cursor on its row and the
      // composer below not yet repainted. The echo glyph is the composer's colour on 1.5.x, so
      // colour cannot separate them (on 1.1.13 the echo was palette 4); it is bold, the composer
      // glyph is not. Strip `notBold` and the echo becomes the marker. The verdict is busy either
      // way here, because the echo's own text counts, but that is the occupancy layer, not the
      // anchor. This pins that the anchor itself is load-bearing.
      expect(await verdictFor('agy15-torn-echo.busy.txt')).toMatchObject({ clean: false, detail: 'no-composer-marker' });
      const weightBlind: GateProfile = {
        ...AGY_PROFILE,
        markerFg: [{ palette: 12 }, { rgb: [138, 180, 248] }],
      };
      expect(await verdictFor('agy15-torn-echo.busy.txt', weightBlind)).toMatchObject({ detail: 'user-text' });
    });
  });

  /**
   * #1858 — codex's status line, the row that bounds its composer from below, as real codex screens
   * draw it. From codex-cli 0.162.1 the model name is in capitals and the word after it is `medium`
   * or `default`, not `high:`, and the old lowercase-only pattern matched none of them: every
   * message to a codex agent held `no-region-end`, idle or not.
   */
  describe('codex status line (#1858)', () => {
    /** Where the composer was found on a fixture: its marker row and the row that ends it. */
    const locate = async (raw: string, cols: number, rows: number) => {
      const snapshot = snapshotFromRaw(raw, cols, rows);
      const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 2000 });
      try {
        await new Promise<void>((resolve) => term.write(snapshot.replay, resolve));
        const region = locateComposerRegion(term, rows, CODEX_PROFILE);
        return isLocated(region) ? { marker: region.lines[region.markerRow], end: region.lines[region.endRow] } : region;
      } finally {
        term.dispose();
      }
    };

    it('codex-cli 0.167.2, rows captured by another workspace: the idle composer is clean, bounded by `GPT-6.1-Sol default`', async () => {
      const name = 'codex1672-idle-80x24.clean.txt';
      expect(await classifyScreen(fixtureSnapshot(name), CODEX_PROFILE)).toEqual({ clean: true, detail: 'empty' });
      expect(await locate(readFileSync(`${FIXTURE_DIR}/${name}`, 'utf8'), 80, 24)).toEqual({
        marker: '› Ask Codex to do anything',
        end: '  GPT-6.1-Sol default · ~/x · ← for age…  ⚠ 1 warning · f2 to view',
      });
    });

    it('codex-cli 0.167.2, rows captured by another workspace: a draft holds as user-text, not no-region-end', async () => {
      expect(await classifyScreen(fixtureSnapshot('codex1672-draft-80x24.busy.txt'), CODEX_PROFILE)).toMatchObject({
        clean: false,
        detail: 'user-text',
      });
    });

    it("codex-cli 0.167.0, this repo's Spec 2041 capture: the ready prompt is clean, bounded by `GPT-6-Astra medium`", async () => {
      const raw = readFileSync(
        fileURLToPath(new URL('./fixtures/machine-manager-readiness/codex-prompt.ready.txt', import.meta.url)),
        'utf8',
      );
      expect(await classifyScreen(snapshotFromRaw(raw), CODEX_PROFILE)).toEqual({ clean: true, detail: 'empty' });
      const located = await locate(raw, COLS, ROWS);
      expect(located).toMatchObject({ marker: '› Ask Codex to do anything' });
      expect((located as { end: string }).end).toMatch(/^ {2}GPT-6-Astra medium · /);
    });

    it('codex-cli 0.146, the gate fixtures: the lowercase status line still bounds the composer', async () => {
      const located = await locate(readFileSync(`${FIXTURE_DIR}/codex-idle.clean.txt`, 'utf8'), COLS, ROWS);
      expect((located as { end: string }).end).toMatch(/^ {2}gpt-5\.6-sol max · /);
    });

    it("codex-cli 0.167.2, reported by the same workspace: a status line set to start with the cwd still bounds it (only the row's start was passed on)", async () => {
      const raw = `\x1b[H\x1b[2J${BOLD}›${RESET} ${DIM}Ask Codex to do anything${RESET}\r\n \r\n  ~/x`;
      expect(await classifyScreen(snapshotFromRaw(raw, 80, 24), CODEX_PROFILE)).toEqual({ clean: true, detail: 'empty' });
    });

    it('no looser than a real status line: an indented `HIGH:` row, or the word `GPT`, bounds nothing', async () => {
      // `high:` came from the spike classifier and was never seen in capitals, and every recorded
      // model name is `gpt-…`. Either widening would admit text no real status line has shown,
      // which in a draft is the false-clean direction.
      for (const row of ['  HIGH: on', '  GPT is the model I mean']) {
        const raw = `${BOLD}›${RESET} ${DIM}Ask Codex to do anything${RESET}\r\n${row}`;
        expect(await classifyScreen(snapshotFromRaw(raw), CODEX_PROFILE)).toMatchObject({ clean: false, detail: 'no-region-end' });
      }
    });
  });

  it('a marker-less screen is busy under BOTH profiles (wrapper/boot is app-agnostic)', async () => {
    const raw = readFileSync(`${FIXTURE_DIR}/wrapper-boot.busy.txt`, 'utf8');
    const snap = snapshotFromRaw(raw);
    expect((await classifyScreen(snap, CLAUDE_PROFILE)).detail).toBe('no-composer-marker');
    expect((await classifyScreen(snap, CODEX_PROFILE)).clean).toBe(false);
  });
});

describe('render-gate — synthetic branch coverage (Spec 1313)', () => {
  it('marker + dim placeholder only → clean', async () => {
    const snap = snapshotFromRaw(screen(`❯ ${DIM}Try "refactor doctor.ts"${RESET}`, '──────────────────────'));
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('marker + normal-intensity user text → busy (user-text)', async () => {
    const snap = snapshotFromRaw(screen(`❯ ${RESET}deploy the hotfix to prod`, '──────') + cursorAt(1, 28));
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.reason).toBe('busy');
    expect(v.detail).toBe('user-text');
  });

  it('an echoed command above a panel is no typed text, on the one app measured to draw one (Issue #2310)', async () => {
    const echoed = (marker: string): RingSnapshot =>
      snapshotFromRaw(screen(`${marker} /config`, '──────', '  Theme', '  esc to close') + cursorAt(3, 3));
    expect(await classifyScreen(echoed('❯'), CLAUDE_PROFILE)).toEqual({ clean: false, reason: 'busy', detail: 'no-composer-marker' });
    expect(await classifyScreen(echoed('›'), CODEX_PROFILE)).toEqual({ clean: false, reason: 'busy', detail: 'user-text', inputBoxText: '/config' });
  });

  it('the panel rules name a hold and never make one: an empty box stays clean whatever is under it (Issue #2310)', async () => {
    // A panel's footer on the last row, and the cursor shown outside the box: both rules' conditions hold.
    const empty = snapshotFromRaw(screen('❯ ', '──────', '  Theme', '  esc to close') + cursorAt(3, 3));
    expect(await classifyScreen(empty, CLAUDE_PROFILE)).toEqual({ clean: true, detail: 'empty' });
  });

  it('a single normal char among dim placeholder flips clean → busy', async () => {
    const clean = snapshotFromRaw(screen(`❯ ${DIM}placeholder text here${RESET}`, '──────'));
    const dirty = snapshotFromRaw(screen(`❯ ${DIM}placeholder ${RESET}x${DIM} here${RESET}`, '──────'));
    expect((await classifyScreen(clean, CLAUDE_PROFILE)).clean).toBe(true);
    expect((await classifyScreen(dirty, CLAUDE_PROFILE)).clean).toBe(false);
  });

  it('codex-style bold/colored marker + dim placeholder → clean; region ends at the status line', async () => {
    const snap = snapshotFromRaw(screen(
      `${BOLD}›${RESET} ${DIM}Explain this codebase${RESET}`,
      '  gpt-5.6-sol   high: on   ~/repo',
      'this normal text is BELOW the status line and must NOT count',
    ));
    expect((await classifyScreen(snap, CODEX_PROFILE)).clean).toBe(true);
  });

  it('no composer marker → busy (no-composer-marker), never a false clean', async () => {
    const snap = snapshotFromRaw(screen('builder@host:~/repo$ ', 'Press Enter to relaunch'));
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.detail).toBe('no-composer-marker');
  });

  it('marker + NO region-end boundary, only dim/empty below → busy (no-region-end; closes a latent false-CLEAN)', async () => {
    // Spec 1313 D1 hardening. Previously an unbounded region scanned to lines.length;
    // with only dim/empty rows below (no rule/status line to bound the composer) it
    // counted 0 user cells and returned CLEAN — a false-clean on a partial/mid-repaint
    // frame. Now a missing lower bound is indeterminate ⇒ hold. (Marker + dim below,
    // NO `─────` rule.)
    const snap = snapshotFromRaw(screen(`❯ ${DIM}Try "refactor doctor.ts"${RESET}`, `${DIM}dim tail, no rule line${RESET}`));
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.detail).toBe('no-region-end');
  });

  it('agy: `> ` marker + palette-8 (gray) hint → clean; default-fg draft → busy', async () => {
    // agy de-emphasizes its idle hint with a FOREGROUND COLOR (palette-8), not
    // SGR-dim — so the placeholder rule is color-keyed for agy (placeholderFg).
    // The cursor sits on the composer row, as the real TUI leaves it (#1474).
    const idle = snapshotFromRaw(
      screen(`${PAL12}>${FG} ${PAL8}Accept-edits mode: file edits auto-approved${FG}`, '──────') + cursorAt(1, 3)
    );
    const draft = snapshotFromRaw(screen(`${PAL12}>${FG} review the mailbox change`, '──────') + cursorAt(1, 28));
    expect((await classifyScreen(idle, AGY_PROFILE)).clean).toBe(true);
    expect((await classifyScreen(draft, AGY_PROFILE)).clean).toBe(false);
  });

  it('agy: the marker must be the CURSOR row — an identical `> ` row elsewhere is not a composer (#1474)', async () => {
    // Same bytes as the clean idle screen above, with the cursor parked off the marker row
    // (a menu selection cursor, a dialog option, a mid-repaint frame). No row qualifies as
    // the composer, so the gate holds instead of bounding a region around a row that merely
    // looks like a prompt.
    const parked = snapshotFromRaw(
      screen(`${PAL12}>${FG} ${PAL8}Accept-edits mode: file edits auto-approved${FG}`, '──────') + cursorAt(2, 1)
    );
    expect(await classifyScreen(parked, AGY_PROFILE)).toMatchObject({ clean: false, detail: 'no-composer-marker' });
  });

  it('agy: the marker GLYPH must render in the profile palette — a palette-4 turn echo is not a composer (#1474)', async () => {
    // agy echoes each submitted message into the transcript as `> <message>` in palette-4.
    // Even with the cursor on that row, the marker's own color rules it out.
    const echo = snapshotFromRaw(screen(`${PAL4}> deploy the hotfix${FG}`, '──────') + cursorAt(1, 3));
    expect(await classifyScreen(echo, AGY_PROFILE)).toMatchObject({ clean: false, detail: 'no-composer-marker' });
  });

  it('agy: a palette entry and an RGB entry never stand in for each other (#2015)', async () => {
    // xterm reports palette 12 and rgb(0,0,12) with the same getFgColor() value (12); only the
    // colour MODE tells them apart. A glyph in rgb(0,0,12) is neither of AGY_PROFILE's entries.
    const rgbTwelve = snapshotFromRaw(screen(`\x1b[38;2;0;0;12m>${FG} ${PAL8}Auto mode${FG}`, '──────') + cursorAt(1, 3));
    expect(await classifyScreen(rgbTwelve, AGY_PROFILE)).toMatchObject({ clean: false, detail: 'no-composer-marker' });
  });

  it('agy: a bare `>` composer (no-hint mode) is a marker — the separator is `\\s|$`, not a literal space (#1474)', async () => {
    const bare = snapshotFromRaw(screen(`${PAL12}>${FG}`, '──────') + cursorAt(1, 3));
    expect(await classifyScreen(bare, AGY_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('the agy anchors are per-profile data — claude/codex are unchanged by cursor position (#1474)', async () => {
    // CLAUDE_PROFILE/CODEX_PROFILE set neither anchor, so an idle claude composer stays
    // clean with the cursor anywhere. Pins that the tightening did not leak into the
    // profiles measured against the other two TUIs.
    const parked = snapshotFromRaw(screen(`❯ ${DIM}Try "refactor doctor.ts"${RESET}`, '──────') + cursorAt(2, 1));
    expect((await classifyScreen(parked, CLAUDE_PROFILE)).clean).toBe(true);
  });

  it('agy: only palette-8 is placeholder — a non-gray (palette-12) option still counts (trust-dialog guard)', async () => {
    // The trust dialog's selected `> Yes, I trust this folder` renders palette-12,
    // NOT gray — so it must count as occupancy (busy), else a blind Enter would
    // confirm a filesystem-trust decision. Pins that the color rule ignores ONLY
    // the profile's placeholder palette, not every non-default color. A rule line
    // bounds the region so the color-counting branch runs and palette-12 is the sole
    // occupancy signal. (Dual protection: a real dialog with NO rule below fails safe
    // the OTHER way — via the no-region-end guard — also busy, never a blind confirm.)
    // The cursor is placed ON the option row deliberately (#1474): that is the one shape
    // the marker anchors CANNOT reject — the option is palette-12, like the composer marker
    // — so this pins the layer that still catches it, the occupancy count.
    const trust = snapshotFromRaw(
      screen(`${PAL12}>${FG} ${PAL12}Yes, I trust this folder${FG}`, '──────') + cursorAt(1, 3)
    );
    const v = await classifyScreen(trust, AGY_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.detail).toBe('user-text');
  });

  it('an empty replay is busy (a session with no output is not a verified-empty prompt)', async () => {
    expect((await classifyScreen(snapshotFromRaw(''), CLAUDE_PROFILE)).clean).toBe(false);
  });
});

describe('render-gate — whole-ring render at any size (Spec 1313 D2 + over-ceiling removal)', () => {
  it('renders a realistic large (~4MB) ring WHOLE (no tail slice, no size cap)', async () => {
    // The D2 fix renders the whole coherent ring (no 1MB tail slice). Build ~4MB of
    // newline-free filler so it lands in the ring's unbounded `partial` (the claude
    // full-screen-TUI shape, #1047) rather than being truncated by the 1000-line cap;
    // a busy composer tail follows. The whole ring renders (no slice, no size cap) — the
    // real steady-state path (largest real capture ≈ 3MB).
    // (This test carried a wall-clock budget until #1471; the classifier's COST is now
    // pinned deterministically by the op-count suite below, which measures the production
    // mirror path rather than this transient one. What survives here is the correctness
    // half: a 4MB ring renders whole and classifies its busy tail.)
    const filler = 'x'.repeat(4 * 1024 * 1024);
    const raw = filler + '\r\n' + screen('❯ occupied prompt tail', '──────');
    const snap = snapshotFromRaw(raw);
    expect(snap.replay.length).toBeGreaterThan(4 * 1024 * 1024);

    const verdict = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(verdict.clean).toBe(false); // the tail is a busy prompt
  });

  it('renders a ring ABOVE the old over-ceiling WHOLE and classifies its empty composer CLEAN', async () => {
    // The removed `over-ceiling` hold used to reject any ring past a fixed 8M-unit size
    // UNRENDERED → a permanent delivery outage for the busiest agents (a live ~14M-unit
    // empty-composer terminal was stuck until relaunch). Now the whole ring renders at any
    // size: a >8M-unit #1047 basin (newline-free filler in the partial — the claude
    // alt-screen shape) that ENDS in a clean empty composer classifies CLEAN and delivers.
    // Deliberately past the old ceiling — this is exactly the regression the change fixes.
    const filler = 'x'.repeat(9 * 1024 * 1024);
    const raw = filler + '\r\n' + screen(`❯ ${DIM}Try "refactor doctor.ts"${RESET}`, '──────────────────────');
    const snap = snapshotFromRaw(raw);
    expect(snap.replay.length).toBeGreaterThan(8 * 1024 * 1024); // past the removed 8M ceiling
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(true);
    expect(v.detail).toBe('empty');
  });
});

describe('render-gate — real >1MB captures render WHOLE (Spec 1313 D2 root fix)', () => {
  // Real claude ring captures (gzipped; cols×rows as captured). The false-`busy` was
  // a capReplay slice artifact: the WHOLE render classifies CLEAN, but the old 1MB
  // tail slice tore the alt-screen frame → BUSY. Source: codev/spir-1313-captures.
  const load = (name: string) => gunzipSync(readFileSync(`${FIXTURE_DIR}/${name}`)).toString('utf8');
  const CAP_1MB = 1024 * 1024;

  for (const { file, cols, rows } of [
    { file: 'claude-bgtask-empty.replay.bin.gz', cols: 139, rows: 65 }, // field "monitor→busy" ring (region-spill)
    { file: 'claude-bigring-empty.replay.bin.gz', cols: 139, rows: 65 }, // field "empty held; ↑↓ delivers" ring (marker-loss)
  ]) {
    it(`${file}: WHOLE → CLEAN, but a 1MB tail slice → BUSY (proves the fix, not a big-ring rubber-stamp)`, async () => {
      const whole = load(file);
      expect(whole.length).toBeGreaterThan(CAP_1MB);
      // The fix: the real gate renders the whole ring → CLEAN. Regression guard — this
      // fails if any tail cap ≤ the ring size is reintroduced.
      expect((await classifyScreen({ replay: whole, cols, rows }, CLAUDE_PROFILE)).clean).toBe(true);
      // Honesty: the OLD 1MB-cap slice genuinely tears (marker/rule lost) → BUSY, so
      // the fixture exercises the artifact rather than just being a clean big ring.
      const oldCapSlice = whole.slice(whole.length - CAP_1MB);
      expect((await classifyScreen({ replay: oldCapSlice, cols, rows }, CLAUDE_PROFILE)).clean).toBe(false);
    });
  }

  it('claude-justover-cap (1.07MB): CLEAN whole AND under a 1MB slice (negative control — the fix does NOT blindly clean big rings)', async () => {
    const whole = load('claude-justover-cap.replay.bin.gz');
    expect(whole.length).toBeGreaterThan(CAP_1MB);
    expect((await classifyScreen({ replay: whole, cols: 139, rows: 65 }, CLAUDE_PROFILE)).clean).toBe(true);
    expect((await classifyScreen({ replay: whole.slice(whole.length - CAP_1MB), cols: 139, rows: 65 }, CLAUDE_PROFILE)).clean).toBe(true);
  });

  it('claude-smallring-idle (6KB, 139×63): CLEAN (small-ring idle baseline — no regression)', async () => {
    const whole = load('claude-smallring-idle.replay.bin.gz');
    expect((await classifyScreen({ replay: whole, cols: 139, rows: 63 }, CLAUDE_PROFILE)).clean).toBe(true);
  });
});

describe('render-gate — PRODUCTION data path: capped ring TEARS, persistent mirror does NOT (Spec 1313 round 2)', () => {
  // The merge-blocker this round fixes. The whole-capture tests above feed classifyScreen the raw
  // capture DIRECTLY, which masks #1205: in production the gate saw the capture only AFTER it went
  // through a RingBuffer whose 2 MiB partial cap TORE the newline-free alt-screen frame. This suite
  // drives the real production data path — the same chunked dual-feed PtySession.onPtyData does
  // (ring + mirror together) — and asserts the split: the capped ring reconstruction classifies
  // BUSY (the resurrected outage), while the persistent bounded mirror classifies CLEAN (the fix).
  // Architect field repro of the tear: bgtask 2,794,991→1,680,872 chars via the ring; bigring
  // 2,991,283→1,877,164. Both empty-composer idle screens, so the TRUTH is CLEAN.
  const loadGz = (name: string) => gunzipSync(readFileSync(`${FIXTURE_DIR}/${name}`)).toString('utf8');
  const CHUNK = 64 * 1024; // PTY output arrives in chunks; 64 KiB matches the architect's repro feed

  for (const { file, cols, rows } of [
    { file: 'claude-bgtask-empty.replay.bin.gz', cols: 139, rows: 65 },
    { file: 'claude-bigring-empty.replay.bin.gz', cols: 139, rows: 65 },
  ]) {
    it(`${file}: real default RingBuffer → BUSY (torn), persistent mirror → CLEAN (proves the round-2 fix)`, async () => {
      const capture = loadGz(file);
      expect(capture.length).toBeGreaterThan(2 * 1024 * 1024); // crosses the #1205 partial cap

      // Feed the capture through BOTH objects exactly as PtySession.onPtyData does: chunked, with
      // the ring and the mirror fed the SAME bytes in lockstep. This is the real production path,
      // not the direct classifyScreen feed the whole-capture tests use.
      const ring = new RingBuffer(1000); // DEFAULT 2 MiB partial cap — the production config
      const screen = new SessionScreen(cols, rows);
      for (let i = 0; i < capture.length; i += CHUNK) {
        const chunk = capture.slice(i, i + CHUNK);
        ring.pushData(chunk);
        screen.feed(chunk);
      }

      // The capped ring genuinely tears (partial trimmed below the whole frame) → the OLD whole-ring
      // gate goes BUSY. This is the regression guard: it fails if #1205's cap is ever reverted OR if
      // the fixture stops crossing the cap.
      expect(ring.getAll().join('\n').length).toBeLessThan(capture.length); // front dropped by the trim
      const ringVerdict = await classifyScreen({ replay: ring.getAll().join('\n'), cols, rows }, CLAUDE_PROFILE);
      expect(ringVerdict.clean).toBe(false);

      // The persistent mirror folded the same bytes into a BOUNDED screen whose viewport is the real
      // current screen → CLEAN. This is the fix: the delivery outage is gone for the busiest agents.
      const { term } = await screen.read();
      expect(classifyBuffer(term, cols, rows, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
      screen.dispose();
    });
  }

  /**
   * agy path-parity (#1474). The agy anchors are the first classifier input that depends on
   * CURSOR STATE rather than on cell text/attributes, and the cursor is the one thing the two
   * gate paths could plausibly disagree about: the transient path renders a replay into a
   * THROWAWAY terminal, while production reads a LONG-LIVED mirror fed the byte stream
   * incrementally. Same bytes, same verdict — asserted per fixture, so a future divergence
   * (a mirror that resizes, reseeds, or scrolls the cursor out of the viewport) fails here
   * rather than silently in delivery.
   *
   * Each fixture is fed twice: once in production-sized chunks, and once in 7-byte chunks that
   * deliberately SPLIT escape sequences across `feed()` calls — the cursor-positioning CSI
   * (`ESC[<row>;<col>H`, and the relative `ESC[2A`/`ESC[2C` agy actually emits) is exactly what
   * a torn chunk boundary would corrupt, and a mis-parsed cursor is now a verdict change.
   */
  for (const name of readdirSync(FIXTURE_DIR).filter((f) => f.startsWith('agy') && f.endsWith('.txt')).sort()) {
    it(`${name}: persistent mirror agrees with the transient path (agy cursor-state parity)`, async () => {
      const raw = readFileSync(`${FIXTURE_DIR}/${name}`, 'utf8');
      const expected = await classifyScreen(snapshotFromRaw(raw), AGY_PROFILE);
      expect(expected.clean).toBe(name.includes('.clean.')); // the transient path is itself correct

      for (const chunkSize of [CHUNK, 7]) {
        const screen = new SessionScreen(COLS, ROWS);
        for (let i = 0; i < raw.length; i += chunkSize) screen.feed(raw.slice(i, i + chunkSize));
        const { term } = await screen.read();
        expect(classifyBuffer(term, COLS, ROWS, AGY_PROFILE), `chunkSize=${chunkSize}`).toEqual(expected);
        screen.dispose();
      }
    });
  }
});

describe('render-gate — the cursor row is viewport-relative, not baseY-relative (#1474 review)', () => {
  /**
   * xterm's `cursorY` is relative to `baseY`, while `screenLines`/`markerRow` index from
   * `viewportY`. Those coincide only while the viewport sits at the bottom of the scrollback,
   * which is every case the mirror produces today — so reading `cursorY` as if it were
   * viewport-relative was correct by coincidence, not by contract. Since the agy anchors made
   * the cursor row the thing that gates delivery, the coincidence became load-bearing.
   *
   * This is the failure it permitted, measured rather than argued: scroll the viewport up, and
   * the unconverted row lands on a STALE composer still sitting in scrollback — an empty one,
   * with its rule beneath it, so the region bounds and classifies `empty`. CLEAN, on a screen
   * whose live composer is off-view holding a half-typed draft. That is a delivery onto a busy
   * terminal, the exact corruption the mailbox-first design exists to rule out.
   */
  const STALE_ROW = 18; // where the stale, EMPTY composer sits in history
  const CURSOR_ROW = 8; // 1-based; the live cursor, parked above the fold
  const SCROLL_BACK = 4; // viewport lifted off the bottom

  /** Raw PTY bytes for a session whose live composer is busy and whose history holds a stale one. */
  function scrolledBackMirror(): string {
    const lines: string[] = [];
    for (let i = 0; i < 44; i++) lines.push(`transcript line ${i}`);
    // A stale composer + its rule, scrolled into history: empty, palette-12 marker,
    // indistinguishable from a live one by text and attributes alone.
    lines[STALE_ROW] = `${PAL12}>${FG} ${PAL8}Accept-edits mode: file edits auto-approved${FG}`;
    lines[STALE_ROW + 1] = '──────────';
    // The LIVE composer at the bottom, holding user text — the screen must classify busy.
    lines.push(`${PAL12}>${FG} half-typed draft`, '──────────');
    return lines.map((l) => l + '\r\n').join('') + cursorAt(CURSOR_ROW, 3);
  }

  it('a scrolled-back viewport holds instead of anchoring to a stale composer in scrollback', async () => {
    const screenMirror = new SessionScreen(COLS, ROWS);
    screenMirror.feed(scrolledBackMirror());
    const { term } = await screenMirror.read();
    term.scrollLines(-SCROLL_BACK);
    const buf = term.buffer.active;

    // The rigging is only meaningful while the viewport is genuinely off the bottom and the
    // two conventions disagree — pin that, so a future xterm change fails here loudly rather
    // than turning the assertion below into a tautology.
    expect(buf.viewportY).toBeLessThan(buf.baseY);
    const unconverted = buf.cursorY;
    const converted = buf.baseY + buf.cursorY - buf.viewportY;
    expect(converted).not.toBe(unconverted);

    // And the row the OLD reading would have anchored to really is a marker+rule pair — i.e.
    // this test would have produced a false CLEAN, not merely a different row index.
    const rowText = (i: number) => buf.getLine(buf.viewportY + i)?.translateToString(true).trimEnd() ?? '';
    expect(rowText(unconverted)).toMatch(/^> /);
    expect(rowText(unconverted + 1)).toMatch(/^─/);

    expect(classifyBuffer(term, COLS, ROWS, AGY_PROFILE)).toEqual({
      clean: false,
      reason: 'busy',
      detail: 'no-composer-marker',
    });
    screenMirror.dispose();
  });
});

describe('render-gate — deterministic op count: one classify is O(viewport), not O(ring size) (#1471)', () => {
  // Replaces the wall-clock budget this file used to assert on the whole-ring render. A timing
  // bound measures the MACHINE, not the algorithm: the identical code that best-of-5'd well under
  // the 250ms local ceiling on an idle box measured 391.7ms pinned to one contended core. So the
  // bound either flakes on a loaded runner or gets loosened until it no longer catches the
  // regression it exists for (its history: 75ms → 250 → a CI-aware 800).
  //
  // The cost property the gate actually guarantees post round-2 is algorithmic, and it belongs to
  // the PRODUCTION path: classification reads the session's persistent bounded `SessionScreen`
  // mirror, so one classify touches a viewport (rows × cols cells) and nothing else, however much
  // output the session has produced. Counting the classifier's buffer reads pins exactly that — in
  // integers, which cannot flake.

  const CHUNK = 64 * 1024; // PTY output arrives in chunks; matches the production feed above
  const GATE_COLS = 139;
  const GATE_ROWS = 65;

  /** The work one classify does: buffer reads, plus any bytes it parses (it must parse none). */
  interface OpCounts {
    lineReads: number;
    cellReads: number;
    bytesParsed: number;
  }

  type MirrorLine = NonNullable<ReturnType<HeadlessTerminal['buffer']['active']['getLine']>>;
  type MirrorCell = Parameters<MirrorLine['getCell']>[1];

  /** Delegate a property to `target` with `this` bound to it — xterm's are prototype accessors. */
  function passthrough<T extends object>(target: T, prop: string | symbol): unknown {
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? (value as (...args: never[]) => unknown).bind(target) : value;
  }

  function countingLine(line: MirrorLine, ops: OpCounts): MirrorLine {
    return new Proxy(line, {
      get(target, prop) {
        if (prop !== 'getCell') return passthrough(target, prop);
        return (col: number, cell?: MirrorCell) => {
          ops.cellReads++;
          return target.getCell(col, cell);
        };
      },
    });
  }

  /**
   * A read-counting facade over a live terminal. `classifyBuffer` takes the terminal as a parameter
   * and only READS it, so the test can hand it this proxy and count the work the REAL classifier
   * does — no production instrumentation, nothing stubbed out from under the code under test.
   */
  function countingTerm(term: HeadlessTerminal, ops: OpCounts): HeadlessTerminal {
    // Resolved per access rather than captured, so the facade follows a normal→alternate buffer
    // switch the way the classifier's own `term.buffer.active` read does.
    const countingBuffer = (buffer: HeadlessTerminal['buffer']['active']) =>
      new Proxy(buffer, {
        get(target, prop) {
          if (prop !== 'getLine') return passthrough(target, prop);
          return (y: number) => {
            ops.lineReads++;
            const line = target.getLine(y);
            return line && countingLine(line, ops);
          };
        },
      });
    return new Proxy(term, {
      get(target, prop) {
        if (prop === 'write') {
          return (data: string, cb?: () => void) => {
            ops.bytesParsed += data.length; // a classify re-parsing its input would show up here
            return target.write(data, cb);
          };
        }
        if (prop !== 'buffer') return passthrough(target, prop);
        return new Proxy(target.buffer, {
          get: (bufTarget, bufProp) =>
            bufProp === 'active' ? countingBuffer(bufTarget.active) : passthrough(bufTarget, bufProp),
        });
      },
    });
  }

  /** Feed a stream into a persistent mirror exactly as `PtySession.onPtyData` does: chunked. */
  function mirrorOf(raw: string): SessionScreen {
    const mirror = new SessionScreen(GATE_COLS, GATE_ROWS);
    for (let i = 0; i < raw.length; i += CHUNK) mirror.feed(raw.slice(i, i + CHUNK));
    return mirror;
  }

  /**
   * The production classify with its ops counted. This is `classifyAgentScreen`'s body
   * (`mailbox-wiring.ts`) — `screen.read()` → `classifyBuffer` — inlined because the facade has to
   * sit between those two calls. So this suite pins the ALGORITHM's cost, not the call-site wiring;
   * that the gate reads the mirror rather than the ring is covered by the "PRODUCTION data path"
   * suite above.
   */
  async function classifyCounted(mirror: SessionScreen): Promise<{ verdict: GateVerdict; ops: OpCounts }> {
    const { term, cols, rows } = await mirror.read();
    const ops: OpCounts = { lineReads: 0, cellReads: 0, bytesParsed: 0 };
    const verdict = classifyBuffer(countingTerm(term, ops), cols, rows, CLAUDE_PROFILE);
    return { verdict, ops };
  }

  // A full repaint (ED2 + cursor home) into an idle claude composer. Both streams below END in
  // this, so the two mirrors hold the SAME final screen and differ only in the history behind it —
  // which is the whole point: identical screen ⇒ identical work, whatever the ring did.
  const IDLE_REPAINT = '\x1b[2J\x1b[H' + screen(`❯ ${DIM}Try "refactor doctor.ts"${RESET}`, '──────────────────────');
  const HUGE_HISTORY = 'x'.repeat(4 * 1024 * 1024) + '\r\n' + IDLE_REPAINT;

  it('4 MB of history and ~200 bytes of history cost byte-identical work (the wall clock cannot say this)', async () => {
    const tiny = mirrorOf(IDLE_REPAINT);
    const huge = mirrorOf(HUGE_HISTORY);
    try {
      const small = await classifyCounted(tiny);
      const big = await classifyCounted(huge);

      expect(small.verdict).toMatchObject({ clean: true, detail: 'empty' });
      expect(big.verdict).toEqual(small.verdict); // same screen ⇒ same verdict
      // The replacement assertion: 20000× the history, exactly the same classifier work.
      expect(big.ops).toEqual(small.ops);
    } finally {
      tiny.dispose();
      huge.dispose();
    }
  });

  it('one classify reads at most one viewport and parses nothing', async () => {
    // The hard geometric bound. `screenLines` reads `rows` lines; the composer scan re-reads only
    // the region rows and at most `cols` cells each. A regression that walked scrollback or
    // re-rendered history — the failure the old timing bound was there to catch — blows both.
    //
    // Note `cols × rows` is the EXACT worst case (region rows × cols, plus the ghost-tail
    // look-ahead's second pass over one row), not a loose ceiling: a future second per-cell
    // look-ahead would trip it with no O(history) regression involved. That is deliberate — such a
    // change doubles the gate's per-check work and deserves a decision, not a silent pass.
    const mirror = mirrorOf(HUGE_HISTORY);
    try {
      const { verdict, ops } = await classifyCounted(mirror);
      expect(verdict.clean).toBe(true);
      expect(ops.lineReads).toBeLessThanOrEqual(GATE_ROWS * 2);
      expect(ops.cellReads).toBeLessThanOrEqual(GATE_COLS * GATE_ROWS);
      expect(ops.bytesParsed).toBe(0); // classification READS a parsed screen; it never re-renders
    } finally {
      mirror.dispose();
    }
  });

  it('repeated classifies of a static screen cost the same each time (no accumulation)', async () => {
    // The backstop re-checks every held agent on a timer, so per-classify cost must be flat in the
    // number of checks as well as in ring size. (The delivery path additionally memoizes the
    // verdict per `ringToken`; this pins the underlying classify, memo or no memo.)
    const mirror = mirrorOf(HUGE_HISTORY);
    try {
      const first = await classifyCounted(mirror);
      const second = await classifyCounted(mirror);
      const third = await classifyCounted(mirror);
      expect(second.ops).toEqual(first.ops);
      expect(third.ops).toEqual(first.ops);
    } finally {
      mirror.dispose();
    }
  });

  // Sized, not a hang guard (#1944): this parses the ~4 MB ring through xterm twice. CI runs it under
  // V8 coverage (`--coverage`), which costs about 4x more on Node 22 than on Node 20. Measured on
  // ubuntu-latest: Node 22 with coverage 4.1-6.0 s (it hit the default 5 s limit on four of ten
  // branch runs), Node 20 with coverage 1.0-2.4 s, and about 0.25 s on either Node without
  // coverage. It asserts op counts, not wall-clock time.
  it('negative control: the retired whole-ring path re-parses the WHOLE ring on EVERY classify', async () => {
    // Honesty check — the op count above is only meaningful if it can tell the two cost models
    // apart. Classify the same screen TWICE the pre-round-2 way: a throwaway terminal fed the whole
    // replay per classify, which is what `classifyScreen` still does for the fixture suite. Same
    // verdict and the same per-classify cell reads as the mirror, but ~4 MB parsed EVERY time
    // instead of zero — and that gap is what the wall-clock budget was proxying for, now asserted
    // directly. Two rounds, not one, so "per classify" is exercised rather than inferred.
    const mirror = mirrorOf(HUGE_HISTORY);
    const viaMirror = await classifyCounted(mirror);
    mirror.dispose();

    const ops: OpCounts = { lineReads: 0, cellReads: 0, bytesParsed: 0 };
    const ROUNDS = 2;
    for (let i = 0; i < ROUNDS; i++) {
      const term = new Terminal({ cols: GATE_COLS, rows: GATE_ROWS, allowProposedApi: true, scrollback: 2000 });
      try {
        const counting = countingTerm(term, ops);
        await new Promise<void>((resolve) => counting.write(HUGE_HISTORY, resolve));
        expect(classifyBuffer(counting, GATE_COLS, GATE_ROWS, CLAUDE_PROFILE)).toEqual(viaMirror.verdict);
      } finally {
        term.dispose();
      }
    }

    // The screen work is identical — it is the same screen — so the ONLY difference between the two
    // cost models is the re-parse, and it scales with the number of classifies, not the viewport.
    expect(ops.cellReads).toBe(viaMirror.ops.cellReads * ROUNDS);
    expect(viaMirror.ops.bytesParsed).toBe(0);
    expect(ops.bytesParsed).toBe(HUGE_HISTORY.length * ROUNDS);
    expect(ops.bytesParsed).toBeGreaterThan(8 * 1024 * 1024);
  }, 20_000);
});

describe('render-gate — claude suggested-command ghost (Spec 1313 render-gate hardening)', () => {
  // Live-found 2026-08-06 (PR #1330 architect integration test). An IDLE claude composer
  // paints a *suggested-command ghost* when the agent's own last reply mentioned a runnable
  // command. The ghost's first character doubles as the software block cursor: rendered SGR-7
  // INVERSE at normal intensity while the rest of the ghost is SGR-2 dim
  // (`❯ ␛[7ma␛[27m␛[2mfx cleanup…␛[22m`). The universal dim rule skipped the ghost body but
  // COUNTED the lone inverse cursor cell → `user-text`/`busy` FOREVER while the composer was
  // genuinely empty, so mail to an idle (unattended) agent was never delivered. classifyScreen
  // now exempts exactly that cell (inverse + non-dim + at the cursor + dim/empty tail).
  const loadGz = (name: string) => gunzipSync(readFileSync(`${FIXTURE_DIR}/${name}`)).toString('utf8');

  it('the real captured ghost ring (claude 2.1.220, 139×63) → CLEAN (pre-fix was busy/user-text with 1 counted cell)', async () => {
    // Captured live from a stuck main-architect terminal whose mail held on `busy` while the
    // composer was visibly empty (held mailbox row a21b6c64). The only would-be-counted cell is
    // the inverse block cursor over the ghost's first char; every other ghost cell is dim. The
    // whole ring renders (0.09 MB — nowhere near any size concern); the fix is the cursor-cell
    // exemption, not a slice change.
    const whole = loadGz('claude-ghost-suggestion-empty.replay.bin.gz');
    const v = await classifyScreen({ replay: whole, cols: 139, rows: 63 }, CLAUDE_PROFILE);
    expect(v).toMatchObject({ clean: true, detail: 'empty' });
  });

  // The exemption keys off the headless cursor cell, so these synthetic cases must leave the
  // cursor ON the composer marker row — `screen()` alone parks it on the line below. A trailing
  // CUP (`ESC[row;colH`, 1-based) parks it precisely; it rides through the RingBuffer as the
  // partial, exactly as the production `getAll().join('\n')` path would carry it.
  const withCursor = (row: number, col: number, ...lines: string[]) =>
    snapshotFromRaw(screen(...lines) + `\x1b[${row};${col}H`);

  it('the ghost signature (inverse non-dim cursor char + dim tail) → clean', async () => {
    const snap = withCursor(1, 3, `❯ ${INV}a${INV_OFF}${DIM}fx cleanup -p task-VdfD${RESET}`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('an inverse cursor char with REAL (non-dim) text following → busy (no new corruption vector; NOT a blanket inverse skip)', async () => {
    // The cursor sits (inverse) on the first char of a real multi-char draft. The dim-tail test
    // fails — the following text is normal-intensity — so the cell is NOT exempted and every
    // draft cell counts. This is the guard the finding demands: the exemption cannot false-clean
    // a real draft, and an inverse selection over real text keeps every other cell counted.
    const snap = withCursor(1, 3, `❯ ${INV}d${INV_OFF}eploy the hotfix`, '──────────');
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.detail).toBe('user-text');
  });

  it('an inverse non-dim cursor char with an EMPTY tail → busy (a lone inverse cell is not a ghost)', async () => {
    // Codex CMAP (2026-08-06): the exemption must require POSITIVE ghost evidence — at least one
    // dim suggestion-body cell after the cursor. A 1-char draft with the cursor parked on its
    // only char renders as a lone inverse cell with an empty tail; without the positive-evidence
    // rule it would false-clean (the documented "residual" was actually a spec violation —
    // no-new-corruption-vector / fail-toward-hold). An empty tail now stays busy. Genuine ghosts
    // always carry a multi-char dim command body (the real fixture's tail is 23 dim cells).
    const snap = withCursor(1, 3, `❯ ${INV}x${INV_OFF}`, '──────────');
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.detail).toBe('user-text');
  });

  it('a real draft with the inverse block cursor on trailing whitespace → busy (claude never inverse-renders typed text)', async () => {
    // Models claude's ACTUAL real-draft rendering (measured live, task-vdfd draft "dfsd"): typed
    // characters are non-inverse and the inverse block cursor rests on the empty cell past them.
    // The whitespace cursor cell is skipped as whitespace (the exemption never even evaluates);
    // the typed cells count → busy. The sole accepted residual is a 1-char draft with the cursor
    // relocated onto its only char — documented in the review's Technical Debt.
    const snap = withCursor(1, 14, `❯ deploy prod${INV} ${INV_OFF}`, '──────────');
    const v = await classifyScreen(snap, CLAUDE_PROFILE);
    expect(v.clean).toBe(false);
    expect(v.detail).toBe('user-text');
  });

  it('cross-app: a codex-style ghost of the same signature → clean (the exemption is profile-agnostic)', async () => {
    // Measured live (task-shxz), codex renders its OWN suggestion ghost ("Write tests for
    // @filename") WHOLLY dim — already clean via the dim rule, never hit by this bug. But the
    // exemption is generic, so were codex to adopt claude's inverse-cursor rendering it is handled
    // identically. Pins that generality without committing a live builder capture.
    const snap = withCursor(1, 3, `${BOLD}›${RESET} ${INV}W${INV_OFF}${DIM}rite tests for @filename${RESET}`, '  gpt-5.6-sol   high: on   ~/repo');
    expect(await classifyScreen(snap, CODEX_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });
});

describe('render-gate — the ghost cursor under Windows ConPTY (Spec 1658, M15)', () => {
  // Under ConPTY claude hides the hardware cursor while it draws its own (an inverse cell over a
  // dim suggestion), and ConPTY's repaints park that hidden cursor at the end of the last row.
  // The position anchor never matches there, so the exemption also accepts the composer's first
  // input cell (after the marker and its one space). The narrowness is unchanged: inverse at
  // normal intensity and a positive dim tail, so every case below with real text still holds.
  const loadGz = (name: string) => gunzipSync(readFileSync(`${FIXTURE_DIR}/${name}`)).toString('utf8');
  // Cursor hidden and parked far from the composer, where ConPTY leaves it (row 3 is the last row here).
  const parked = (...lines: string[]) => snapshotFromRaw(screen(...lines) + HIDE_CURSOR + cursorAt(3, 40));

  it('the real ConPTY capture (claude 2.1.326, 120×40, owner machine) → clean', async () => {
    // `❯ ␛[7mT␛[2m␛[27mry "how does <filepath> work?"␛[22m`, hardware cursor at (39, 119).
    const replay = loadGz('claude-conpty-ghost-idle.replay.bin.gz');
    const v = await classifyScreen({ replay, cols: 120, rows: 40 }, CLAUDE_PROFILE);
    expect(v).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('the ghost signature at the first input cell, cursor elsewhere → clean', async () => {
    const snap = parked(`❯ ${INV}T${INV_OFF}${DIM}ry "how does <filepath> work?"${RESET}`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('an inverse first input cell followed by NON-dim text, cursor elsewhere → busy', async () => {
    const snap = parked(`❯ ${INV}d${INV_OFF}eploy the hotfix`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });

  it('a 1-char draft rendered inverse at the first input cell with NO dim tail, cursor elsewhere → busy', async () => {
    const snap = parked(`❯ ${INV}x${INV_OFF}`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });

  it('a real draft with the software cursor past the typed text, cursor elsewhere → busy', async () => {
    const snap = parked(`❯ review the mailbox change${INV} ${INV_OFF}`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });

  it('the ghost signature NOT at the first input cell, cursor elsewhere → busy (only that one cell is anchored)', async () => {
    const snap = parked(`❯  ${INV}a${INV_OFF}${DIM}fx cleanup${RESET}`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });
});

describe("render-gate — claude's ASCII-fallback composer marker (Issue #1920)", () => {
  // claude draws `>` instead of `❯` when its env names no Unicode-capable terminal (no TERM,
  // WT_SESSION, TERM_PROGRAM…), which is how every architect launched straight into ConPTY ran.
  // The old pattern found no marker on those idle screens and held their mail permanently. In
  // fallback mode the pointer is followed by U+00A0, not U+0020 (measured, claude 2.1.327).
  const NBSP = '\u00a0';
  const OLD_CLAUDE_MARKER = /^[❯›]/;
  const loadGz = (name: string) => gunzipSync(readFileSync(`${FIXTURE_DIR}/${name}`)).toString('utf8');
  const parked = (...lines: string[]) => snapshotFromRaw(screen(...lines) + HIDE_CURSOR + cursorAt(3, 40));

  it('the M15 ghost screen with ASCII markers (real ConPTY bytes, marker glyph swapped) → clean; the old pattern held it', async () => {
    // Derived from claude-conpty-ghost-idle.replay.bin.gz by replacing each `❯` with `>` and
    // touching nothing else: claude's software cursor (inverse `T` over a dim suggestion) at the
    // first input cell, the hidden hardware cursor parked at the end of the last row. The
    // first-input-cell anchor was only measured on a `❯` screen; this pins it on a `>` one.
    const replay = loadGz('claude-conpty-ghost-idle-ascii.replay.bin.gz');
    expect(await classifyScreen({ replay, cols: 120, rows: 40 }, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
    const oldProfile = { ...CLAUDE_PROFILE, markerPattern: OLD_CLAUDE_MARKER };
    expect(await classifyScreen({ replay, cols: 120, rows: 40 }, oldProfile)).toMatchObject({
      clean: false,
      detail: 'no-composer-marker',
    });
  });

  it('an idle ASCII composer (NBSP after the marker, dim suggestion) → clean', async () => {
    const snap = snapshotFromRaw(screen('──────────', `>${NBSP}${DIM}Try "how do I log an error?"${RESET}`, '──────────'));
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('an empty ASCII composer with a plain space, or the marker alone → clean', async () => {
    for (const row of ['> ', '>']) {
      const snap = snapshotFromRaw(screen('──────────', row, '──────────'));
      expect(await classifyScreen(snap, CLAUDE_PROFILE), JSON.stringify(row)).toMatchObject({ clean: true, detail: 'empty' });
    }
  });

  it('typed text in an ASCII composer → busy (user-text)', async () => {
    const snap = snapshotFromRaw(screen('──────────', `>${NBSP}review the mailbox change`, '──────────') + cursorAt(2, 28));
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });

  it('the echo of a submitted turn above an empty composer → clean, judged on the composer, not the echo', async () => {
    const snap = snapshotFromRaw(
      screen(`>${NBSP}yes file the two issues`, '', '● Both issues are filed.', '──────────', `>${NBSP}`, '──────────'),
    );
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('an ASCII picker (`> 1. Yes` cursor over normal-intensity items) → busy, never a false clean', async () => {
    const snap = snapshotFromRaw(screen(`>${NBSP}1. Yes`, '  2. No', '──────────') + HIDE_CURSOR);
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });

  it('the ghost signature at the first input cell of an ASCII composer, cursor parked elsewhere → clean', async () => {
    const snap = parked(`>${NBSP}${INV}T${INV_OFF}${DIM}ry "how does <filepath> work?"${RESET}`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: true, detail: 'empty' });
  });

  it('an inverse first input cell followed by NON-dim text in an ASCII composer → busy', async () => {
    const snap = parked(`>${NBSP}${INV}d${INV_OFF}eploy the hotfix`, '──────────');
    expect(await classifyScreen(snap, CLAUDE_PROFILE)).toMatchObject({ clean: false, detail: 'user-text' });
  });

  it('`>` not followed by a space (`>>`, `>foo`) is not a marker → no-composer-marker', async () => {
    for (const row of ['>> quoted', '>foo']) {
      const snap = snapshotFromRaw(screen('──────────', row, '──────────'));
      expect(await classifyScreen(snap, CLAUDE_PROFILE), row).toMatchObject({ clean: false, detail: 'no-composer-marker' });
    }
  });

  it('codex keeps its own pattern: an ASCII `>` composer is not a codex marker', async () => {
    const snap = snapshotFromRaw(screen(`>${NBSP}`, '  gpt-5.6-sol   high: on   ~/repo'));
    expect(await classifyScreen(snap, CODEX_PROFILE)).toMatchObject({ clean: false, detail: 'no-composer-marker' });
  });
});

describe('queuesInputMidTurn — the mid-turn delivery licence (Issue #1664)', () => {
  // Pins each shipped profile's value and, just as importantly, WHERE it came from. Two of the
  // three were established by driving the real TUI through the acceptance harness; agy's was set
  // by owner ruling on 2026-09-09 and is UNMEASURED. A test cannot verify a ruling, but it can
  // stop the value being changed by accident and keep the provenance next to the assertion.

  it('claude and codex carry it, from measurement', () => {
    // claude 2.1.266: 100 delivering trials, 0 head-loss. codex-cli 0.153.4: 20/20 intact and
    // submitted. Evidence: codev/evidence/1664-streaming-delivery/.
    expect(CLAUDE_PROFILE.queuesInputMidTurn).toBe(true);
    expect(CODEX_PROFILE.queuesInputMidTurn).toBe(true);
  });

  it('agy carries it by owner ruling, not measurement', () => {
    // The owner's call (2026-09-09) is that mid-turn delivery is universal and only human input
    // holds mail. Nothing in this repository measures agy's behaviour under a mid-turn write; if
    // it drops such input, a delivery strands in its composer as `user-text` and later messages
    // queue behind it until a human clears the line. Settling it is a harness run:
    // `--harness agy --scenario streaming --assume-queues-input`.
    expect(AGY_PROFILE.queuesInputMidTurn).toBe(true);
  });
});

describe('resolveProfile — strict, fail-safe app identity (Spec 1313)', () => {
  it('a claude launch resolves to the claude profile', () => {
    expect(resolveProfile({ command: 'claude', args: ['--dangerously-skip-permissions'] })?.app).toBe('claude');
  });

  it('a full-path codex launch resolves to the codex profile', () => {
    expect(resolveProfile({ command: '/home/u/.nvm/bin/codex', args: ['-c', 'foo=bar'] })?.app).toBe('codex');
  });

  it('agy resolves to the agy profile — NOT claude (Phase 3 measured; constraint 10: no claude fallback)', () => {
    expect(resolveProfile({ command: 'agy' })?.app).toBe('agy');
    expect(resolveProfile({ command: '/usr/local/bin/antigravity', label: 'main' })?.app).toBe('agy');
  });

  it('a wrapped builder launch (bash .builder-start.sh) resolves to null (fail-safe, deferred to Phase 4)', () => {
    expect(resolveProfile({ command: 'bash', args: ['.builder-start.sh'], label: 'spir-1313' })).toBeNull();
  });

  it('an unmeasured but known harness (gemini/opencode) resolves to null (no profile yet)', () => {
    expect(resolveProfile({ command: 'gemini' })).toBeNull();
    expect(resolveProfile({ command: 'opencode' })).toBeNull();
  });
});

/**
 * Issue #1482 — the classifier IS dimension-sensitive, and that is why the dimensions have to
 * be right.
 *
 * This suite changes no behaviour; it is the executable statement of the premise the rest of
 * #1482 rests on. The gate renders a byte stream into a headless terminal at a given geometry
 * and looks for a composer marker with a bounding rule beneath it. Wrap the same bytes at a
 * different width and the composer's rule lands on a different row — or the marker line is
 * split — and a screen that classifies CLEAN at its true size classifies BUSY at a size a few
 * columns off. Nothing recovers from that on its own: the row holds `busy` forever.
 *
 * Two things follow, and both are deliberate:
 *   - The fix is NOT to make the classifier tolerant. Widening the search for a region end is
 *     how status chrome below the composer gets counted as user text, or worse, how an
 *     unbounded region returns a false CLEAN — the corruption direction the whole gate exists
 *     to prevent. Fail-toward-hold stays.
 *   - The fix is to keep Tower's dimensions equal to the process's, which is what the resize
 *     and attach-reconciliation changes in this issue do.
 *
 * If a future change makes this test fail because the verdicts no longer differ, that is worth
 * reading carefully: either the classifier became dimension-insensitive (check what it gave up
 * to get there) or this fixture stopped exercising the boundary.
 *
 * Uses the already-committed 6 KB `claude-smallring-idle` capture at its true 139×63 — no new
 * fixture, and nothing copied out of the (uncommitted, multi-MB) capture rig.
 */
describe('render-gate — dimension sensitivity (Issue #1482)', () => {
  const load = (name: string) => gunzipSync(readFileSync(`${FIXTURE_DIR}/${name}`)).toString('utf8');
  const TRUE_COLS = 139;
  const TRUE_ROWS = 63;

  it('classifies CLEAN at the geometry it was captured at', async () => {
    const replay = load('claude-smallring-idle.replay.bin.gz');
    const verdict = await classifyScreen(
      { replay, cols: TRUE_COLS, rows: TRUE_ROWS },
      CLAUDE_PROFILE
    );
    expect(verdict.clean).toBe(true);
    expect(verdict.detail).toBe('empty');
  });

  it('a FOUR-column disagreement flips the same bytes to an indefinite busy', async () => {
    // The measured axis in this issue's refinement: today's captures are column-sensitive.
    // Swept over this fixture at rows 61/63/65 and columns 131/135/139/143 — at the true 63
    // rows, 139 and 143 classify CLEAN while 135 and 131 both classify `busy:no-region-end`.
    // Four columns. That is well inside what a dropped resize, or a dimension restored from
    // the database after a Tower restart, can produce — and `no-region-end` never clears on
    // its own, so every message to that agent would hold forever.
    const replay = load('claude-smallring-idle.replay.bin.gz');
    const narrower = await classifyScreen(
      { replay, cols: TRUE_COLS - 4, rows: TRUE_ROWS },
      CLAUDE_PROFILE
    );
    expect(narrower.clean).toBe(false);
    expect(narrower.reason).toBe('busy');
    expect(narrower.detail).toBe('no-region-end');

    // It fails in the SAFE direction — a geometry the gate cannot trust never yields a false
    // CLEAN, only a hold. That is the invariant the fix must not trade away.
    const verdicts = await Promise.all(
      [TRUE_COLS - 8, TRUE_COLS - 4].map((cols) =>
        classifyScreen({ replay, cols, rows: TRUE_ROWS }, CLAUDE_PROFILE)
      )
    );
    for (const v of verdicts) expect(v.reason).toBe('busy');
  });

  it('a badly wrong geometry loses the composer entirely', async () => {
    // 80x24 is the classic default a session falls back to when nothing negotiated a size.
    const replay = load('claude-smallring-idle.replay.bin.gz');
    const verdict = await classifyScreen({ replay, cols: 80, rows: 24 }, CLAUDE_PROFILE);
    expect(verdict.clean).toBe(false);
    // Held, and held for a reason a human can now READ off the row — which is what the first
    // phase of this issue added. Before it, this and a human mid-draft were both just `busy`.
    expect(['no-composer-marker', 'no-region-end', 'user-text']).toContain(verdict.detail);
  });
});
