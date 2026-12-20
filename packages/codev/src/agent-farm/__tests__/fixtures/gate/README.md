# Render-gate fixtures (Spec 1313, Phases 2–3)

Each `*.txt` is the **raw PTY byte stream** for one composer state. `render-gate.test.ts`
pushes it through the production `RingBuffer` (`pushData` → `getAll().join('\n')`) and
classifies the reconstruction — the exact data path the live gate uses. The filename
encodes the expected verdict: `<app>-<state>.<clean|busy>.txt`.

## Provenance

- **codex-*.txt** — **real captures** from `codex` running under a PTY in this repo
  (idle, draft, menu, model-picker). This environment renders codex faithfully: the
  idle placeholder is SGR-**dim**, typed text is normal-intensity, so the classifier
  distinguishes them exactly as the spike measured (`codev/spikes/1265-poc`).
- **codex1672-\*-80x24.txt** (Issue #1858) — **real rows, rebuilt into bytes**: the bottom three
  rows of codex-cli **0.167.2** at 80x24, captured by another workspace (codex started by itself in
  a pty, rendered with `@xterm/headless`; the same rows were held `no-region-end` under a real
  Tower). Only the rows from the composer down were passed on, as text: the composer row, one
  blank row, and the default status line, `  GPT-6.1-Sol default · ~/x · …`. The one path in it is
  `~/x` (on the real screen it was 13 columns longer, which is why the idle row's hint is cut
  where it is). What is NOT from that capture: the composer row's attributes (bold `›`, the
  placeholder SGR-dim) are codex's own bytes from the 0.167.0 capture
  `../machine-manager-readiness/codex-prompt.ready.txt`; the status row is written plain (its
  colours were not passed on, and the classifier reads only its text); the rows above are blank.

  | fixture | what it is | expected |
  |---|---|---|
  | `codex1672-idle-80x24.clean.txt` | empty composer over the status line | clean |
  | `codex1672-draft-80x24.busy.txt` | `a draft, not sent` typed, not sent | `user-text` |

  What these rows show that the codex profile did not expect before #1858: the model name in
  **capitals** (`GPT-6.1-Sol`), and `default` where the reasoning word (`high:`) was. A
  `-<cols>x<rows>` suffix names a fixture recorded at a size other than 110x32.
- **codex1774-update-120x40.busy.txt** (Spec 2410) — **real rows, rebuilt into bytes**: Codex's
  start-up update question, the first screen of codex-cli **0.177.4** at 120x40 when a newer release
  waits (seen in Spec 2410's early check, before any other screen). Its rows are the captured text,
  at their rows: the title, the release-notes line, the three choices with `› 1. Update now (runs
  \`npm install -g @openai/codex\`)` marked, and `enter continue · esc skip`. Only text was captured:
  the marked row's attributes (bold, palette 6) are borrowed from the real `codex-picker` capture's
  marked row, the two hint rows are written SGR-dim, the rest plain; the cursor's state was not
  captured (written hidden; shown, the verdict is the same). Enter here would run a global install, so
  a message must never be typed into it: it must be held. It is, as `no-region-end` (the marked `›`
  row is taken for the composer marker, and nothing under it closes a composer), which
  `spec-2410-codex-update-gate.test.ts` pins.
- **codex2427-stranded-frame-120x40.busy.txt** (Issue #2427) — **real rows, rebuilt into bytes**: the
  screen shape of a codex-cli **0.177.4** whose input line holds a message Tower wrote and that was
  never submitted (the Enter, 50 ms after plain text, was taken as a newline). The rows from the
  rule above the input box down are those of a 0.177.4 capture at 120x40 made for this issue, with
  codex's own bytes for the rules (`38;2;128;128;128`) and the bold `›`: the rule, the box's three
  rows of the frame, the empty row the newline left with the cursor on it, the rule below the box,
  the status line, and the warning count. What is NOT from that capture: the frame's text (an
  invented one in Tower's own shape), and the status line's path, written `~/x`; the rows above are
  blank. The gate reads it `user-text`, with the frame as the box's text; the delivery path names
  that hold `tower-frame` when the frame is one Tower delivered to that agent
  (`bugfix-2427-not-submitted.test.ts`).
- **claude-draft.busy.txt, claude-menu.busy.txt** — **real captures** from `claude`
  (Claude Code 2.1.212) under a PTY. Typed text renders at the default foreground /
  normal intensity, which the classifier counts as occupancy → busy. Faithful.
- **claude-idle.clean.txt** — **synthesized** to match the spike's *real-claude*
  measurement (placeholder rendered **dim**, `g2a`: `dim=1`). The `claude` binary in
  this sandbox is the `ez-cli` proxy shim, which renders the *idle* placeholder
  **without** de-emphasis (default foreground, attribute-identical to typed text) — an
  environment artifact, not how real claude renders. No attribute-based classifier can
  separate a non-de-emphasized placeholder from user text (and the spike deliberately
  rejected text allowlists), so this one clean-state fixture is modeled on the
  spike-measured real-claude attributes instead of the shim's atypical output.
- **claude-picker.busy.txt** — **synthesized** claude `/model` picker (same reason
  as claude-idle: the sandbox `claude` is the shim, so no real picker to capture).
  Its highlighted row begins with the **same `❯` glyph** claude uses for the
  composer marker; model names render normal-intensity. This pins the guard that a
  picker's selection-cursor `❯` + list is classified **busy** (via the user-text
  path — the marker matches the cursor, the model names count as occupancy), never
  mistaken for an empty composer. Mirrors the real **codex-picker** capture, whose
  `› 1. …` selection cursor exercises the same path.
- **agy-\*.txt** — **real captures** from `agy` (Antigravity CLI **1.1.13**) running under
  a PTY at 110×32, one per composer state (#1474; they replace the Phase 3 fixtures, which
  were synthesized from the 1.1.8 measurement because no authenticated agy was available
  then). agy's banner embeds the authenticated **account email** and the session cwd, so
  each capture is sanitized before committing: both are replaced with **same-length**
  placeholders, which leaves the rendered screen byte-for-byte equivalent. Nothing else is
  edited — no attribute is retouched. The seven states:

  | fixture | what it is | why it is here |
  |---|---|---|
  | `agy-idle.clean.txt` | empty composer, accept-edits mode | the baseline clean screen: `> ` marker (palette-12) + palette-8 gray hint |
  | `agy-baremarker.clean.txt` | empty composer, no-hint mode | agy renders a **bare `>`** here; the old `/^> /` never matched it, so every send held forever |
  | `agy-draft.busy.txt` | a typed, unsent draft | default-fg text in the region ⇒ occupancy |
  | `agy-menu.busy.txt` | the `/` slash-command menu | its selection cursor is **also `> `, also palette-12, and renders BELOW the composer** — last-match-wins picked it, not the composer |
  | `agy-trust.busy.txt` | the per-folder trust dialog | selected `> Yes, I trust this folder` is palette-12, with **no composer on screen at all** |
  | `agy-turn-echo.clean.txt` | a settled answer above an empty composer | agy echoes every submitted turn as `> <message>` (palette-4) — a `> ` row that must not steal the marker |
  | `agy-torn-echo.busy.txt` | the same stream **cut mid-repaint** | real bytes, composer not yet repainted; the only `> ` row left is the palette-4 echo (the tear shape #1361 documents) |

  The capture + sanitization harness is committed at `codev/air-1474-captures/` — re-measuring
  against a future agy starts there, not from scratch.

  Measured attribute facts these encode: the marker glyph is **palette-12** (bright blue)
  in every mode; the idle mode-hint (`Accept-edits mode: …`) is **palette-8 (gray)** at
  normal intensity (dim=0); user-typed text is **default-fg**; the transcript echo of a
  submitted turn is **palette-4**; and in every settled state the **cursor rests on the
  composer row**. Markdown blockquotes render as `│`, not `> `.
- **agy15-\*.txt** (Issue #2015) — **real captures** from `agy` **1.5.20** under a PTY at
  110×32, by the same harness and the same sanitizer (which now also scrubs the account tier
  agy 1.5.x prints beside the email). agy updates itself: the issue was reported on 1.5.19 and
  agy moved to 1.5.20 between the first boot capture and these; the colours below are the same
  on both (checked against an architect's 1.5.19 capture). agy 1.5.x draws its composer in
  **24-bit colour**, where 1.1.13 used the palette, so a palette-only profile found no marker on
  any of these screens and held every message:

  | fixture | what it is | expected |
  |---|---|---|
  | `agy15-idle.clean.txt` | empty composer, auto mode, gray `Auto mode: …` hint | clean |
  | `agy15-baremarker.clean.txt` | empty composer, the no-hint mode (shift+tab ×2) | clean |
  | `agy15-draft.busy.txt` | a typed, unsent draft | `user-text` |
  | `agy15-menu.busy.txt` | the `/` slash menu | `user-text` (the `/` in the composer) |
  | `agy15-trust.busy.txt` | the per-folder trust dialog (captured in a short cwd so its path does not wrap past the scrubber) | `no-composer-marker` |
  | `agy15-turn-echo.clean.txt` | an answered turn above an empty composer | clean |
  | `agy15-torn-echo.busy.txt` | the first 6,295 chars of the turn capture: agy painting the **bold** echo of the submitted turn with the cursor on its row, the composer below not yet repainted | `no-composer-marker`, and `user-text` if the profile ignores weight |

  Measured attribute facts these encode: the marker glyph is **rgb(138,180,248), not bold**;
  the idle hint is **rgb(154,160,166)**; typed text is **default-fg**; the slash-menu cursor
  and the trust dialog's selected option are the marker's exact colour (as on 1.1.13, where
  both were palette 12); the transcript echo is the marker's colour **in bold** (on 1.1.13 it
  was palette 4). So on 1.5.x only weight separates the echo from the composer, which is why the
  profile's 1.5.x marker entry is `notBold`. In every settled state the cursor rests on the
  composer row.
- **wrapper-boot.busy.txt** — **synthetic** builder launch-loop screen (a born-dirty
  state with no composer marker). App-agnostic: no marker → busy under any profile.

- **conpty/\*.capture.jsonl.gz** (Spec 1658) — **timed** captures of a real agent TUI under
  Windows ConPTY: output chunks, keystrokes and resizes stamped in milliseconds, plus probe
  points. Recorded by `packages/codev/scripts/spec-1658-conpty-capture.mts` on an authenticated
  Windows machine (recipe: `codev/projects/1658-windows-native-non-wsl-support/audit.md`,
  "ConPTY → Phase 8"); replayed through the production delivery path by
  `spec-1658-conpty-gate-replay.test.ts`. Scrubbed of user name, profile path, scratch path and
  host name with same-length placeholders at record time. The claude set (2.1.326, 120×40, owner
  machine, 2026-11-17): idle, draft, midturn, resize, and two M15 controls, `prefix` (the
  suggestion's first character typed) and `prefix-left` (then Left onto it), both held. The
  controls are the evidence for the ghost exemption's shared residual (an inverse one-character
  draft with a dim remainder would read as a ghost): claude drew no such screen in any of them.

- **claude-conpty-ghost-idle.replay.bin.gz** (Spec 1658, M15) — **real capture**: the output of
  an idle claude 2.1.326 under Windows ConPTY at 120×40, taken from the recorder's
  `.diagnostic` file for a failed idle state (owner machine, 2026-11-17; scrubbed and
  leak-checked by the recorder; the only path left is claude's own `~\AppData\Local\Temp\…`).
  Claude draws its software cursor inverse over the first character of a dim suggestion while
  ConPTY parks the hidden hardware cursor at the end of the last row: the case the ghost
  exemption's first-input-cell anchor exists for. Expected verdict: clean.

- **conpty/conpty-claude-ascii-\*.capture.jsonl.gz** (Issue #1920) — **real** timed ConPTY
  captures of claude 2.1.327 at 120×40 (owner machine, 2026-11-18), recorded with the recorder's
  `--bare-env`: no `TERM` and none of the variables claude's Unicode check reads (`WT_SESSION`,
  `TERM_PROGRAM`, …). That is the env an architect launched straight into ConPTY had before Tower
  set `TERM` for every PTY child, and claude answers it with its ASCII fallbacks: the composer
  marker is `>` followed by U+00A0, the echo of a submitted turn is `> …`, the tick is `√`. States:
  idle (delivered), draft (held), prefix-left (held), midturn (delivered; its final screen has the
  `> …` turn echo above the empty composer, so it also pins that the echo never takes the marker).
  The header carries `"env": "bare"`. The recorder's **default** env sets `TERM=xterm-256color`
  itself, so every other ConPTY capture is a `❯` screen: before #1920 nothing recorded the screen
  production architects actually drew.

- **claude-conpty-ghost-idle-ascii.replay.bin.gz** (Issue #1920) — **derived**: the M15 capture
  above with every `❯` replaced by `>` and no other byte changed. It pins the ghost exemption's
  first-input-cell anchor on an ASCII-marker screen. It is derived rather than recorded because
  six bare-env and normal-env idle recordings of claude 2.1.327 on the owner's machine never drew
  the inverse software cursor (the M15 screen was itself a one-off from a failed 2.1.326 idle run).
  Expected: clean, and `no-composer-marker` under the pre-#1920 claude marker pattern.

## Classifier assumption

CLEAN requires a composer marker **and** zero normal-intensity, non-whitespace,
non-chrome cells in the composer region. "A composer marker" is more than a text match
where the profile says so: agy additionally requires the marker row to hold the **cursor**
and the marker glyph to render in one of the profile's measured colours (`markerRequiresCursorRow` /
`markerFg`, #1474, #2015), because `> ` alone matches its menu cursor, its dialog options
and its transcript echoes as readily as its composer. Placeholder/hint text is excluded by an
**attribute** the profile names: claude/codex de-emphasize it with SGR-**dim**
(universal skip); agy uses a **foreground color** instead (palette 8 on 1.1.x,
rgb(154,160,166) on 1.5.x), declared per profile as `placeholderFg`. Either way the exclusion is attribute-based, never
a text allowlist. A future TUI (or a shim) that renders a plain, un-de-emphasized
placeholder trips toward *busy* (fail-safe: a message is held, never misdelivered);
classifier-health telemetry (Phase 4/7) surfaces such a profile drift.

- **agy161-timers-refresh-{empty,draft}.ansi** (#2507) — bottom seven rendered rows from the
  builder's own agy 1.6.1 at 80×24, after an 80×24 → 80×23 → 80×24 resize with two active timers.
  Re-encoded from the rendered cells (foreground, emphasis and cursor preserved); no transcript
  or startup output. The immediate rule is rendered in both cases; only the parked draft holds.
  The adoption test seeds a synthetic torn counterpart with the immediate rule missing, then
  uses the captured rows as the fake app's restored-size answer. No reporter capture is included.
