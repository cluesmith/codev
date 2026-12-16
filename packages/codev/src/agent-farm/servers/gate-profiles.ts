/**
 * Render-gate classifier profiles (Spec 1313, Phase 2).
 *
 * A profile tells {@link classifyScreen} how to find and bound a given app's
 * composer. Profiles are per-app *data* by design (spike constraint 9): a TUI
 * layout change is a profile drift the smoke suite catches, never a silent
 * misdelivery — an unmatched marker classifies NOT clean.
 *
 * Measured apps have a profile: claude, codex (spike g2), and agy (Spec 1313
 * Phase 3 measurement — its own marker `> ` and a color-keyed placeholder rule,
 * because agy renders its idle hint in gray, not SGR-dim). Everything
 * else — gemini, opencode, an unknown binary, or a launch we can't identify —
 * resolves to `null`, and the caller holds the message with reason `no-profile`.
 * This is the strict app-identity table the spike mandates (constraint 10): we
 * deliberately do NOT reuse `resolveHarness`, whose claude fallback would make an
 * agy terminal masquerade as claude and receive claude's (wrong) profile — a
 * correctness bug, since agy's screens classify by an entirely different rule.
 */

import { basename } from 'node:path';
import { detectHarnessFromCommand } from '../utils/harness.js';
import type { CodevConfig } from '../../lib/config.js';
import type { GateProfile } from './render-gate.js';

/**
 * Marker family shared by the measured TUIs: both render a `❯`/`›` prompt glyph
 * at the start of the composer input row. Kept in one place but referenced
 * per-profile so a future app whose marker diverges gets its own pattern without
 * disturbing the others.
 */
const COMPOSER_MARKER = /^[❯›]/;

/**
 * Lines that END the composer region — the rule line claude draws beneath its
 * input (`─────`) and the status line codex draws (model / reasoning / cwd).
 * Scanning stops at the first such line so status chrome below the composer is
 * never miscounted as user text. All the patterns are carried by every profile
 * (harmless: a claude screen has no codex status line, a codex screen has no long
 * rule line under input), exactly as the validated spike classifier applied them.
 *
 * codex's status line is matched by what it starts with, indented at least two columns.
 * Each alternative, and the real screens it was seen on:
 *   - the model name, case-blind, with the hyphen every recorded name has:
 *     `gpt-5.6-sol max · ~/…` (codex-cli 0.146, `fixtures/gate/codex-*`),
 *     `GPT-6-Astra medium · …` (0.167.0, `fixtures/machine-manager-readiness/codex-prompt.ready.txt`)
 *     and `GPT-6.1-Sol default · ~/x · …` (0.167.2, captured by another workspace,
 *     `fixtures/gate/codex1672-*`). Issue #1858 (reported on codex-cli 0.162.1): the name is now in
 *     capitals and the word after it is `medium` or `default`, so the old lowercase-only `gpt`
 *     matched no status line and every message to codex held `no-region-end`.
 *   - `high:`: a reasoning word leading the line, as the spike-1265 classifier had it. No screen
 *     recorded in this repo starts with it; kept as the spike had it.
 *   - `~/`: the working directory leading the line, as it does when `tui.status_line` names
 *     `current-dir` first (seen on 0.167.2 by the same workspace).
 * Only the model alternative is case-blind: capitals were seen there and nowhere else. It wants
 * `gpt-`, not bare `gpt`, so an indented word such as `GPT is` in a draft does not end the region;
 * a model named without the hyphen would hold (`no-region-end`), the safe direction.
 *
 * What a match costs: the first such row below the marker ends the region, and a person's draft
 * lives in that region. Were codex to draw a draft's later lines indented two columns (not
 * recorded), a draft whose FIRST line is empty and whose next line starts with `gpt-` (any case
 * now; before #1858 a lowercase `gpt` of any kind), `high:` or `~/` would end the region on its
 * own text and read clean. That is why no alternative here may be looser than a real status
 * line requires.
 *
 * Load-bearing since the Spec 1313 render-gate hardening: when NONE of these matches
 * below the marker, the gate now HOLDS (`no-region-end`) rather than scanning to the
 * screen bottom — so this list is the sole lower-bound signal, and it is FAIL-SAFE but
 * DRIFT-FRAGILE. The rule pattern requires the line to *start* with `─/━/╌/┄`; a claude
 * reversion to a rounded box (`╰────╯`, note `╰`/`└` are ignorable glyphs but NOT in
 * this class) or an indented rule would stop matching and hold every send to that app.
 * That is the safe direction (never a false-clean), and a sustained hold now escalates
 * to liveness telemetry (mailbox-delivery `recordStreak`), but broaden this list ONLY
 * from a real capture — a too-loose pattern that matches draft content is a false-clean.
 */
/** The composer's rule, the first of {@link REGION_END_PATTERNS}; the live card's contract names it (Spec 2136). */
export const COMPOSER_RULE_PATTERN = /^[─━╌┄]{5,}/;
const REGION_END_PATTERNS = [COMPOSER_RULE_PATTERN, /^\s{2,}gpt-/i, /^\s{2,}(high:|~\/)/];

/**
 * claude's composer marker: the `❯`/`›` family, OR the bare ASCII `>` claude draws in its place
 * when it decides the terminal cannot render Unicode (Issue #1920).
 *
 * claude takes its pointer glyph from the `figures` set, whose win32 fallback for `❯` is `>`
 * (and for `✔` is `√`). It falls back whenever its env names no Unicode-capable terminal
 * (`TERM=xterm-256color`, `WT_SESSION`, `TERM_PROGRAM=vscode`, …). Every architect launched
 * straight into ConPTY by a Tower whose console set none of those did, so the gate found no
 * marker on a perfectly idle screen and held all of that architect's mail permanently
 * (`no-composer-marker`). Tower now sets `TERM` for every PTY child (`withPtyTerminalType`),
 * but a claude already running keeps the env it was born with, and nothing else stops a future
 * env from tipping claude back into the fallback.
 *
 * This admits nothing the `❯` pattern did not already face. claude draws the SAME pointer glyph
 * for its composer, its picker cursor and its echo of a submitted turn, so in fallback mode all
 * three become `>` together: the same ambiguity, resolved the same way (last match wins; the
 * region must be bounded by the rule below it; picker items and echoed text are normal-intensity
 * and so count as occupancy). `>` must be followed by a space or end the row, so a `>>` or a
 * `>foo` at column 0 is not a marker. The space claude draws after its pointer is U+00A0 (NO-BREAK
 * SPACE), not U+0020 (measured, claude 2.1.327 under ConPTY); both are accepted. claude indents its own output, so assistant prose does not
 * begin a row with `> `. Codex keeps {@link COMPOSER_MARKER}: it was not measured to fall back.
 *
 * Known boundary: unlike agy (#1474), this profile has no `markerRequiresCursorRow` /
 * `markerFg` anchor. A future claude screen with a single `> `-prefixed item BELOW the
 * composer and a rule beneath it would win last-match-wins and read as an empty region. No such
 * screen has been observed; if one is, `markerRequiresCursorRow` is the ready answer.
 */
const CLAUDE_COMPOSER_MARKER = /^(?:[❯›]|>(?=[ \u00a0]|$))/;

/**
 * claude composer profile (marker ❯, dim placeholder — measured, spike g2).
 *
 * `queuesInputMidTurn` measured for Issue #1664 against claude 2.1.266: a message delivered while
 * a turn was streaming landed intact and was submitted as one message at the turn's end in 100 of
 * 100 trials (0 head-loss), and the TUI shows it as `Press up to edit queued messages` in the
 * meantime. Evidence: `codev/evidence/1664-streaming-delivery/`.
 *
 * `echoesAbovePanels` measured for Issues #2290 and #2310 against claude 2.1.346's panels and every
 * recorded claude screen.
 */
export const CLAUDE_PROFILE: GateProfile = {
  app: 'claude',
  markerPattern: CLAUDE_COMPOSER_MARKER,
  regionEndPatterns: REGION_END_PATTERNS,
  queuesInputMidTurn: true,
  echoesAbovePanels: true,
};

/**
 * codex composer profile (marker ›, dim placeholder — measured, spike g2).
 *
 * `queuesInputMidTurn` measured for Issue #1664 against codex-cli 0.153.4, by the same harness
 * and the same production delivery path as claude's: 20 of 20 mid-turn deliveries landed intact
 * and were submitted, 0 head-loss, every one written at an instant the retired whole-screen
 * settle would have refused. Evidence: `codev/evidence/1664-streaming-delivery/`.
 *
 * One measured quirk worth knowing, though it needs no code: codex's composer SLIDES DOWN the
 * screen as its transcript grows (measured rows 13 → 37 over ~11 s) until it reaches the bottom
 * and pins. Its row span is part of the fingerprint, so during that phase the region legitimately
 * counts as moving and mail holds — a fresh codex session's first delivery waits for the screen
 * to fill. Transient, self-correcting, and not worth special-casing: a long-lived builder's
 * screen is always full.
 */
export const CODEX_PROFILE: GateProfile = {
  app: 'codex',
  markerPattern: COMPOSER_MARKER,
  regionEndPatterns: REGION_END_PATTERNS,
  queuesInputMidTurn: true,
};

/**
 * agy (Antigravity CLI) composer marker: a `>` prompt glyph at the input row start — a
 * different glyph from claude/codex's `❯`/`›`, so its own pattern. The trailing separator
 * is `\s|$` rather than a literal space because agy's no-hint mode renders the empty
 * composer as a BARE `>`, which right-trims to `">"` (measured on 1.1.13, #1474) — the
 * old `/^> /` never matched it, so the gate held every message to an agy in that mode
 * forever.
 *
 * This text pattern is deliberately NOT the whole marker test. `> ` is ordinary output —
 * and, measured on real agy screens, it is also agy's own slash-menu selection cursor and
 * the per-turn transcript echo of each submitted message. The composer is identified by
 * this pattern PLUS the two anchors on {@link AGY_PROFILE} below; broaden or narrow the
 * three together, never this line alone.
 */
const AGY_MARKER = /^>(\s|$)/;

/**
 * agy composer profile (Spec 1313 Phase 3 — net-new measurement). agy breaks the
 * dim-placeholder assumption: its idle mode-hint (`Accept-edits mode: …`, `Auto mode: …`)
 * renders at NORMAL intensity but in **gray**, while user-typed text is default-fg — so
 * the placeholder signal is a foreground COLOR, not SGR-dim (`placeholderFg`).
 * Consequences, all measured: idle → clean (the gray hint is ignored), draft → busy
 * (default-fg text counted), and the per-folder trust dialog → busy (its selected
 * `> Yes, I trust this folder` option is drawn in the marker's blue, not gray, and is
 * counted) — so a blind Enter never confirms filesystem trust. Region bounds reuse the
 * shared rule-line/status patterns (agy brackets its composer with `─────` rules, like
 * claude).
 *
 * The marker ANCHORS (#1474) exist because `> ` alone does not identify agy's composer. A
 * live screen routinely carries OTHER `> ` rows, and last-match-wins picked them over the
 * composer: the slash-menu selection cursor (`> /add-dir …`, rendered BELOW the composer,
 * so it won the marker scan outright), the transcript echo of every submitted turn
 * (`> <the message you sent>`), and the trust dialog's selected option (with no composer
 * on screen at all). Hence `markerRequiresCursorRow: true` — only the live input row holds
 * the cursor; menu and dialog rows never do — and `markerFg`, the glyph's own colour.
 *
 * agy UPDATES ITSELF, and its colours changed between versions, so `markerFg` and
 * `placeholderFg` list every measured set. Measured values (`fixtures/gate/agy-*.txt` and
 * `agy15-*.txt`; Issue #2015 went 1.5.18 → 1.5.19 → 1.5.20 while it was being worked):
 *
 *   | version          | marker glyph                | idle hint          | menu cursor  | turn echo                  |
 *   |------------------|-----------------------------|--------------------|--------------|----------------------------|
 *   | 1.1.13           | palette 12 (bold)           | palette 8          | = marker     | palette 4                  |
 *   | 1.5.19 / 1.5.20  | rgb(138,180,248), NOT bold  | rgb(154,160,166)   | = marker     | rgb(138,180,248), BOLD     |
 *
 * What separates what, per version:
 *   - the menu cursor and the trust option: the CURSOR-ROW anchor on both versions (they
 *     render in exactly the marker's colour on both);
 *   - the turn echo: on 1.1.13 its COLOUR (palette 4 ≠ 12); on 1.5.x its colour is the
 *     marker's, and only its WEIGHT differs, hence `notBold` on the 1.5.x entry. In a settled
 *     frame the cursor anchor alone also rules the echo out; `notBold` is what still does
 *     while agy is painting the echo with the cursor on its row (`agy15-torn-echo.busy.txt`).
 *
 * Direction of failure, deliberately: an agy re-theme (a new colour, or a bold composer
 * glyph on 1.5.x), or a cursor parked off the composer (e.g. a single mid-repaint frame),
 * yields NO marker ⇒ `no-composer-marker` ⇒ the message is held and re-checked, never
 * delivered onto a screen we failed to understand. A sustained hold escalates through the
 * mailbox-delivery liveness telemetry (`recordStreak`) — the same drift path
 * {@link REGION_END_PATTERNS} documents — so widen these anchors ONLY from a real capture,
 * and check each new capture's menu and echo rows against the new value before adding it.
 */
export const AGY_PROFILE: GateProfile = {
  app: 'agy',
  markerPattern: AGY_MARKER,
  regionEndPatterns: REGION_END_PATTERNS,
  placeholderFg: [{ palette: 8 }, { rgb: [154, 160, 166] }],
  markerRequiresCursorRow: true,
  markerFg: [{ palette: 12 }, { rgb: [138, 180, 248], notBold: true }],
  // Issue #1664, set by OWNER RULING (2026-09-09) — **UNMEASURED**. Every other value of this
  // field on this page came from driving the real TUI through the acceptance harness; this one
  // did not. The owner's call is that mid-turn delivery is universal and only human input holds
  // mail, so agy is granted the licence rather than waiting on a measurement.
  //
  // What that trades away, stated plainly so a future reader is not misled by the company this
  // line keeps: if agy DROPS or mishandles input arriving mid-turn, a delivery lands as text in
  // its composer that is never submitted — the body strands on the line, the classifier then
  // reads it as `user-text`, and every later message to that agent queues behind it until a
  // human clears the line. That is a stuck agent with a visible cause, not silent data loss, but
  // it is a real failure mode and it is not ruled out by anything in this repository.
  //
  // Settling it is a harness run, not an argument:
  //   node --experimental-strip-types scripts/bugfix-1664-streaming-delivery-harness.mts \
  //     --harness agy --scenario streaming --trials 20 --assume-queues-input
  // If that reports 20/20 delivered-intact and submitted, replace this comment with the measured
  // one. If it does not, this line is what needs changing.
  queuesInputMidTurn: true,
};

/** Registry keyed by the harness name `detectHarnessFromCommand` returns. */
const PROFILES_BY_HARNESS: Record<string, GateProfile> = {
  claude: CLAUDE_PROFILE,
  codex: CODEX_PROFILE,
};

/**
 * The identity signals a caller extracts from a live session. A `PtySession`
 * satisfies this structurally via its `command` / `launchArgs` getters (the
 * Spec 1313 identity seam); tests pass a plain object.
 *
 * `label` is intentionally not used for matching: for a builder it is the
 * builder id (e.g. `spir-1313`), for an architect the architect name — neither
 * names the agent. The authoritative signal is the launch `command`.
 */
export interface AppIdentity {
  command: string;
  args?: string[];
  label?: string;
}

/**
 * Map a session's identity to its classifier profile, or `null` when the app is
 * unknown/unmeasured (→ caller holds with `no-profile`).
 *
 * Resolution is strict: the launch `command`'s basename must match a measured
 * agent. agy is matched directly (its binary is `agy`/`antigravity`), because the
 * shared {@link detectHarnessFromCommand} does not recognize it and we will not
 * extend that resolver — its claude fallback is exactly the misidentification the
 * gate must avoid (constraint 10). claude/codex resolve via that helper. Wrapped
 * launches — a builder run through `.builder-start.sh` whose `command` is the
 * shell, not the agent — resolve to `null` here; {@link resolveAgentProfile}
 * then reads the launch script (as `afx refresh` does) and, failing that, the
 * configured harness. Fail-safe by construction: an unresolved identity is held
 * and surfaced, never guessed.
 */
export function resolveProfile(identity: AppIdentity): GateProfile | null {
  const base = basename(identity.command).toLowerCase();
  if (base.includes('agy') || base.includes('antigravity')) return AGY_PROFILE;
  const harness = detectHarnessFromCommand(identity.command);
  if (harness && harness in PROFILES_BY_HARNESS) return PROFILES_BY_HARNESS[harness];
  return null;
}

/** The kinds of agent whose harness the owner's config can name (Issue #2083). */
export type ConfiguredAgentKind = 'architect' | 'builder' | 'machine-manager';

/** Where each kind's harness is named: the setting that makes its mail deliverable. */
export const HARNESS_SETTING: Record<ConfiguredAgentKind, { key: string; file: string }> = {
  architect: { key: 'shell.architectHarness', file: '.codev/config.json' },
  builder: { key: 'shell.builderHarness', file: '.codev/config.json' },
  'machine-manager': { key: 'shell.machineManagerHarness', file: '~/.codev/config.json' },
};

/**
 * The harness `config` names for a kind of agent, or null. The Machine Manager's falls back to the
 * architect's, as its launch does (`resolveMachineManagerShell`). Read from the config the launch
 * reads: a workspace's for an architect or builder, the machine's for the Machine Manager.
 */
export function configuredHarnessIn(config: Pick<CodevConfig, 'shell'>, kind: ConfiguredAgentKind): string | null {
  const shell = config.shell;
  if (kind === 'machine-manager') return shell?.machineManagerHarness ?? shell?.architectHarness ?? null;
  return (kind === 'architect' ? shell?.architectHarness : shell?.builderHarness) ?? null;
}

/**
 * Everything that can identify an agent's app, in precedence order (Issue #2083). The two
 * file-backed sources are read on demand, only when the sources before them identified nothing.
 */
export interface AgentProfileSources {
  /** The running command — authoritative (PIR #1475). */
  command: string;
  args?: string[];
  /**
   * Spec 2178 (R5): the harness the agent's launch record names, or null (no record, or one whose
   * command names no harness). Read only when the running command identifies no harness.
   */
  recordedHarness?: () => string | null;
  /** The harness the agent's launch script (`.builder-start.sh`) runs, or null. */
  scriptHarness: () => string | null;
  /** The harness the owner's config names for this kind of agent, or null. */
  configuredHarness: () => string | null;
}

/**
 * The classifier profile for an agent: its running command, then the harness its launch record
 * names (Spec 2178), then the harness its launch script runs, then — only when none of those
 * identifies a harness — the harness the owner's config names for that kind of agent (Issue #2083).
 * The record comes after the running command, and after the guard below, so a command that names
 * a harness with no screen profile (opencode) is never overridden by a record (PIR #1475); and
 * before config, which no longer says what a recorded agent runs. That last tier is what an agent started through a
 * wrapper script (`./start-agent.sh claude`) resolves by: the launch side already trusts the
 * same setting. A command that names a harness, with or without a profile, is never overridden
 * by the launch script or by config (PIR #1475: the running command is authoritative). A wrong
 * declaration stays safe: a profile from another family fails the composer-marker test, so the
 * mail is held, not misdelivered.
 */
export function resolveAgentProfile(sources: AgentProfileSources): GateProfile | null {
  const direct = resolveProfile({ command: sources.command, args: sources.args });
  if (direct) return direct;
  if (detectHarnessFromCommand(sources.command)) return null;
  const recorded = sources.recordedHarness?.() ?? null;
  if (recorded) return resolveProfile({ command: recorded });
  const scripted = sources.scriptHarness();
  if (scripted) return resolveProfile({ command: scripted });
  const configured = sources.configuredHarness();
  return configured ? resolveProfile({ command: configured }) : null;
}

/** The harnesses the mailbox has a screen profile for, as a notice names them. */
const PROFILED_HARNESSES = 'claude, codex and agy';

/**
 * The one line for whoever starts an agent whose mail will be held `no-profile` (Issue #2083):
 * what could not be identified, that mail to it will be held, and what fixes it. Two cases:
 * nothing identifies the agent (a wrapper script), which the kind's harness setting fixes; or its
 * command or launch script names a harness the mailbox has no screen profile for (opencode),
 * which no setting changes, since an identified command wins over config. `null` when its mail
 * can be delivered. `shown` names what starts the agent: its command unless a caller knows better.
 *
 * Identification is {@link detectHarnessFromCommand}'s, a substring match on the command's
 * basename: a wrapper whose own name contains a harness name (`run-gemini-agent.sh`) reads as that
 * harness, so config cannot apply and this reports it as the profile-less harness it seems to be.
 */
export function heldMailNotice(
  kind: ConfiguredAgentKind,
  who: string,
  sources: AgentProfileSources,
  shown = `"${sources.command}"`,
): string | null {
  // The launch script is a file read: read it once for both questions.
  let script: string | null | undefined;
  const scriptHarness = (): string | null => (script === undefined ? (script = sources.scriptHarness()) : script);
  // The launch record is a database read: read it once for both questions too.
  let recorded: string | null | undefined;
  const recordedHarness = (): string | null =>
    (recorded === undefined ? (recorded = sources.recordedHarness?.() ?? null) : recorded);
  const once = { ...sources, recordedHarness, scriptHarness };
  if (resolveAgentProfile(once)) return null;
  const held = `Messages to ${who} will be held (no-profile)`;
  const identified = detectHarnessFromCommand(sources.command) ?? recordedHarness() ?? scriptHarness();
  if (identified) {
    return `${held}: Tower has no screen profile for ${identified} (only ${PROFILED_HARNESSES}), ` +
      "so it cannot tell when its prompt is ready. No setting changes that; 'afx inbox' lists the held messages.";
  }
  const { key, file } = HARNESS_SETTING[kind];
  const configured = sources.configuredHarness();
  const why = configured
    ? `${key} names "${configured}", which Tower has no screen profile for`
    : `Tower cannot identify the agent that ${shown} starts`;
  return `${held}: ${why}. Set ${key} in ${file} to the harness it starts (claude or codex).`;
}

/**
 * Issue #2189: the words for a `no-profile` hold, shared by the owner notice and `afx status`:
 * why the messages never deliver on their own, and for a configured kind, what fixes each cause.
 */
export function noProfileHold(kind: ConfiguredAgentKind | null): string {
  const state = 'Tower has no screen profile for the app in that terminal, so its screen is never read ' +
    'and the held messages will never deliver on their own';
  return kind === null ? state : `${state}: ${noProfileCauses(kind)}`;
}

/**
 * The two causes of a `no-profile` hold, for a notice that cannot tell which applies (Issue #2083):
 * an agent started through a wrapper script, which its kind's harness setting fixes, or a harness
 * the mailbox has no screen profile for, which no setting changes.
 */
export function noProfileCauses(kind: ConfiguredAgentKind): string {
  const { key, file } = HARNESS_SETTING[kind];
  return `either it is started through a wrapper script, and naming the harness it starts in ${key} (${file}) ` +
    `delivers the held messages on the next pass with no restart, or it runs a harness Tower has no screen ` +
    `profile for (only ${PROFILED_HARNESSES}), which no setting changes`;
}
