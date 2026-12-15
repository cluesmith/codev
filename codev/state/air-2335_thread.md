# air-2335 thread: a Bash call headed by its description, and Explain removed

## 2026-12-15: the brief grew twice before the first commit

- Started as the issue: the heading `Bash: <description>`, closed and opened, the command second, no
  Description field; no description keeps `Bash` and the command's first line.
- The owner added (relayed by the architect): drop "Explain a command" (Spec 2289, PR #2316) and show the
  description first; then "show the bash command only when expanded". The architect decided the one case
  left: a call with no description keeps its command's first line on the closed row.
- The heading work was already on disk. It was parked as a commit on a temporary local branch, the
  revert made on the builder branch as its own commit, and the heading work applied on top (one conflict,
  in `Bash.tsx`: the Explain line the revert removes).

## The removal

- `git revert -m 1 d6c09d295`: one conflict, `codev/resources/lessons-learned.md`, where Spec 2299's
  lesson was added beside one of 2289's. Resolved as a revert means it: 2299's kept, 2289's removed.
- Second commit: 2289's spec, plan, review (with its screenshots), thread and project files put back as
  they were; the review gains one line at its head (removed, on the owner's word). Its three lessons are
  general and still true, so they came back too; the security one now says the setting it names was
  removed. Its arch.md entries all described the feature: they stay out.
- Swept `codev/`, `codev-skeleton/`, skills, docs, types, config reader and tests for explainCommands,
  `conversation-view/explain`, Explain, Inkling, the provider stub, credential shapes: nothing left
  outside 2289's own records.
- A config file that still holds `tower.explainCommands` is not refused: nothing checks `tower` for
  unknown keys, so the block is ignored.
- Open PRs, test-merged with `git merge-tree` against the base and against the removal: two gain a
  conflict, both adjacency. PR #2319 (`conversation/tower.ts`: its new `askReported` sits directly
  above the deleted explain block) and PR #2329 (`lib/config.ts`: its `claudeAccountDialog` type sits
  directly above the deleted `explainCommands` type). Each resolves by keeping the PR's lines.

## The heading

- One rule, `bashDescription()` in `model/defaults.ts`, read by the closed line, the opened heading and
  the accessible name. `primaryArgument` is unchanged.
- The description is drawn in the replies' type (it is words, not code; the architect's ruling B2 says
  monospace is for arguments and code). Opened, it is whole and wraps; a description over 20 lines is
  not put under the size rule, since the issue says it is shown whole and a "Show all" button cannot sit
  inside the heading's own button.
- A cut description: the heading shows it as sent, and its cut mark is the first thing in the opened
  body, under the heading.
- Accessible name: `Bash: <first line of the description>`, as the line reads; `Tool call: Bash` when
  there is none.
- The worktree had no dependencies: an offline install from the local store, nothing downloaded.

## Checks, the screenshots, and the PR

- Unit: the heading's two files 187/187; apps/web `__tests__/conversation` 593/593 (with
  `NODE_OPTIONS=--no-experimental-webstorage`: without it `usePrefs.test.ts` fails four on Node 26's own
  `localStorage`, #2217, a file this PR does not touch); the server's conversation tests 836/836 (after
  building codev-core); codev-types type checks clean.
- Browser (Chromium, stub Tower, run with `CI=1` so it starts its own server and never reuses a
  sibling's on the shared port): the conversation suite 108/108.
- **The phone screenshot found a fault the tests had not**: opened, a description wrapped over three
  lines had its chevron halfway down, because a phone's toggle centres its contents in the 44 px
  target. My first check of it passed without the fix and failed with it: it measured the label's box,
  which stretches as tall as the wrapped text. Measured by the text drawn instead, it fails without the
  rule (19.5 px off). The first fix (`align-items: flex-start`) then pulled a one-line opened heading to
  the top of its 44 px target; padding it by `(44px - 1lh) / 2` on a phone keeps it where it was closed,
  and a second check fails without that (10.25 px off).
- Porch's checks: build 156 s, the codev package's whole unit suite 835 s, both passed.
- PR #2341 opened.
- PR reviews: codex COMMENT (no defects; wanted the dashboard-e2e result in the body), claude APPROVE.
  Claude's notes, none blocking, all already decisions in the body: the opened heading has no size
  bound (the issue says shown whole; a "Show all" cannot nest in the heading's button), the accessible
  name has two forms (`Bash: …` with a description, `Tool call: Bash` without), and only Bash is
  changed (PowerShell and Monitor also carry descriptions; the issue names Bash). It also checked that a
  cut description can never leave a mark with no heading: Tower keeps the first bytes, so a cut
  description is never empty. No code change from either.

## The gate and the merge

- Every check green on its first run on the gate head bb3c8580b: Tests, CLI Tests (macOS built fine,
  no #2332), dashboard-e2e and Windows (suites and both Tower probes), the last two dispatched on it.
- The architect read the head (the removal commit the exact inverse of the Explain merge, nothing of
  it left outside 2289's records, both phone pictures) and asked for no change.
- The owner approved PR #2341 at the `pr` gate (relayed by the architect). He did not ask for a colon
  in the heading, so it stays as drawn: the label, then the description.
- Merging before the account-dialog PR, which then takes main for `lib/config.ts`.
