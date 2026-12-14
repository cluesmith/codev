# air-2257 thread

## 2026-12-13 — implement

Issue #2257: the program icons are the programs' own marks: Claude Code Claude's starburst, Codex
OpenAI's blossom, Gemini Gemini's four-pointed spark. Only the artwork changes.

Sources (fetched as text at a pinned tag; only the path's `d` copied, after checking it holds
nothing but path commands and numbers; each `d`'s SHA-256 is pinned in the unit test):
- Claude: Simple Icons 16.41.0 (the latest release), `icons/claude.svg`, CC0-1.0.
- Gemini: Simple Icons 16.41.0, `icons/googlegemini.svg`, CC0-1.0.
- OpenAI: not in 16.41.0. Simple Icons removed it in 16.0.0 (simple-icons/simple-icons#13944):
  OpenAI's brand terms grant a non-transferable permission and the set obtained none. I stopped and
  told the architect before drawing anything; the owner ruled "use" (main-259): taken from 15.22.0,
  the last release with it, `icons/openai.svg`, CC0-1.0 as published then. The comment beside it
  says the set later removed it, and why.
- No other source was looked at.

Decisions:
- `LaunchIcon` draws each tag from one table: a program's mark is one filled path on Simple Icons'
  24-unit grid in `currentColor`; `other` (hexagon) and `unreadable` (warning sign) keep #2229's
  outline shapes on their 16-unit grid. Size (12 px), class names, accessible name and title are
  unchanged.
- Other programs with a profile here: OpenCode has a Simple Icons mark (`icons/opencode.svg`), but
  the sdk maps it to `other`, so it is not added (no new mapping in this issue). agy and Antigravity
  map to Gemini and get Gemini's mark.
- Notices: the repository has no NOTICE file; the README's License section is where its notices
  live, so the trademark line went there. (Observed, not changed: the README says MIT while
  `LICENSE` and the packages say Apache-2.0. A licence statement is not mine to settle.)
- `codev/resources/arch.md` had no sentence saying the shapes were not vendor artwork (only the
  component's comment did); the Launch-display paragraph now says the three are the programs' own
  marks, from Simple Icons.
- The dashboard has one (dark) theme: no light variant to shoot. The same component draws the
  VS Code Work view's builder rows in VS Code's description colour, light or dark as VS Code is.

Verification:
- workspace-views unit tests 387/387 (new `LaunchIcon.test.tsx` pins each `d` by SHA-256); build and
  the codev unit suite pass (porch checks).
- e2e `spec-2178-profile-labels` (peers config, throwaway Tower on its own port and folders, stopped
  at teardown): 11/11. It now asserts filled mark vs outline on tabs, toolbar and rows, shoots every
  program's toolbar and close-ups of the tab strip and rows, and runs the per-program cases at 2x.
- The architect looked at the screenshots: all three are the real marks and read at a glance at
  12 px; OpenAI's is the weakest at 1x (its interlace softens), accepted since the hover title names
  the program. Nothing to change.
- Seen, not changed: the phone layout puts architects in the page's top tab bar with no program icon
  and has no toolbar icon, as #2229 left it.

## 2026-12-13 — pr

PR #2261 opened, review in its body. CMAP skipped (AIR's optional pass: small UI change, artwork
pinned by hash, rendered result reviewed by the architect). Browser suite (dashboard-e2e) dispatched
on the head that carries this entry.

## 2026-12-14 — gate approved

Browser suite dashboard-e2e success on 02e1780c1 (run 49190275048), the last code head; the later
commits are porch records only. PR checks pass. #2255 merged to main meanwhile: a trial merge was
clean with no file in common, so the head stayed as it was (the architect's instruction). The owner
approved the pr gate (RULED main-260, relayed by the architect); `porch approve 2257 pr` run. The
merge follows porch's merge task, with `--admin` per the architect, since the repository's
review-required rule refuses porch's own merge.
