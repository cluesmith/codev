# bugfix-2015 thread

Issue #2015: mail to agy 1.5.x agents held forever as `busy:no-composer-marker`.

## Investigate

- 2026-11-28: reproduced on the architect's raw idle capture of agy 1.5.19 (132x40) run
  through `classifyScreen` + `AGY_PROFILE`: `no-composer-marker`. The cursor sits on the composer
  row and the row text matches `/^>(\s|$)/`. The glyph cell is `rgb(138,180,248)`, not palette 12, so
  `findMarkerRow`'s `isFgPalette() && getFgColor() === 12` rejects it. The hint after it is
  `rgb(154,160,166)`, not palette 8, so the placeholder skip would miss it too (`user-text` once
  the marker is fixed).
- The architect's capture carries the account email AND a tier string (`(Google AI <tier>)`) in the
  banner; the 1.1.13 sanitizer scrubs only email + cwd. Mine need the tier scrubbed as well.
- Live agy processes on this machine at start (NOT mine, never touch): pid 660 (`agy`), pid 48703
  (an architect, `agy --model gemini-4-carbon-high …`). I kill only the PIDs my driver spawns.
- 2026-11-29: turn lost to an API connection drop mid-response; resumed on the architect's word.

## Own captures (2026-11-29, 110x32, throwaway PTY, scratch driver modelled on capture-agy.cjs)

agy self-updated 1.5.19 → **1.5.20** between my first boot capture and the state captures; every
composer screen is 1.5.20. Every spawned agy PID was confirmed gone after each capture; the two
pre-existing agy processes were never touched.

| row | 1.5.20 attributes | 1.1.13 (fixtures) |
|---|---|---|
| composer `>` glyph | rgb(138,180,248), NOT bold — idle, bare, plan-mode, draft, menu, post-turn | palette 12, bold |
| idle hint | rgb(154,160,166) | palette 8 |
| slash-menu cursor `> /add-dir` | rgb(138,180,248), not bold — IDENTICAL to the composer | palette 12 — also identical |
| transcript echo `> <msg>` | rgb(138,180,248), **bold** | palette 4 |
| trust dialog selected option | rgb(138,180,248) | palette 12 |

So the menu cursor and the echo share the composer glyph's colour. For the menu that is not new;
the cursor-row anchor already carried it on 1.1.13. For the echo it IS new: colour separated it
on 1.1.13 and does not on 1.5.x. Only bold tells the two apart now.

Is the colour anchor load-bearing on real screens? Checks with a scratch profile (no repo change):
- All 7 1.1.13 fixtures give the same verdict with `markerFgPalette` removed (cursor-row anchor only).
- A byte-by-byte prefix scan of the full 1.5.20 submitted-turn session (18,096 prefixes) with
  colour ignored: exactly ONE clean frame, the real composer. Every frame with the cursor on the
  echo row (the echo mid-paint) is `user-text`, never clean.

Stopped here per the architect's instruction (3), reported, and waiting on the anchor decision.

## Ruling and fix (2026-11-29)

Architect ruled **B**: the marker colour is a list of entries (palette index or RGB), and an
entry may require not-bold; only the 1.5.x RGB entry does. Built:

- `render-gate.ts`: `FgColor` type; `markerFg` / `placeholderFg` (lists) replace
  `markerFgPalette` / `placeholderFgPalette`; one `fgMatches` helper checks colour MODE as well as
  value (palette 12 and rgb(0,0,12) both report `getFgColor() === 12`).
- `AGY_PROFILE`: `markerFg: [{palette:12}, {rgb:[138,180,248], notBold:true}]`,
  `placeholderFg: [{palette:8}, {rgb:[154,160,166]}]`, with a per-version table in the comment.
- Seven `agy15-*` fixtures (1.5.20). The bold-echo one is the first 6,295 chars of the turn
  capture: cursor on the bold echo row → `no-composer-marker`; strip `notBold` → `user-text`.
  Every one of the 108 bold-echo-under-cursor prefixes behaved that way.
- Liveness: `LivenessInfo` carries reason/detail; `formatLivenessWarning` says "recognized app,
  but its composer was not found on screen; its classifier profile has likely drifted" for
  `busy:no-composer-marker`, keeps "unrecognized app" for `no-profile`.
- sanitize.py: generic email scrub (it used to check only a hand-set constant, so forgetting to
  set it passed real addresses), tier scrub. **Surprise:** my first generic email regex swallowed
  the `166m` tail of the SGR in front of the address and corrupted the colour in the fixture;
  caught by rendering the sanitized file. Emails are now matched only between escape sequences,
  with a selftest case, and every fixture's escape sequences are verified byte-identical to its raw capture.
- The trust dialog wraps a long cwd into a second string the path scrub can't see; recaptured
  trust in a short cwd under the worktree's ignored `tmp/` (no Enter pressed, so nothing trusted).
- Harness (`bugfix-1664-streaming-delivery-harness.mts`): `--harness agy` used CLAUDE_PROFILE
  (adjacent bug, fixed); added agy's `esc to cancel` to WORKING_RE and an `idle` scenario.
- 19 of the new tests fail against HEAD's source; all pass with the fix.

## Real path (2026-11-29)

`bugfix-1664-streaming-delivery-harness.mts --harness agy` in my own PTY (agy 1.5.20, 110x32,
a scratch cwd I had trusted during the captures), through the production `deliverAgentMail`,
`classifyBuffer` + `composerRegionFingerprint` over a `SessionScreen`, and `submitMessagePaced`:
- `--scenario idle --trials 3`: 3/3 `delivered-intact` (110–116 ms), head and tail rendered,
  composer clean afterwards (submitted, not stranded), no turn running.
- `--scenario draft --trials 3`: 3/3 held `busy:user-text`, a turn running each time; nothing
  written onto the draft (head/tail never rendered).
Only my own agy PIDs were spawned and killed; pids 660 and 48703 untouched throughout.
Full suite: 483 files / 11,056 tests passed. Porch checks: build + tests green.
