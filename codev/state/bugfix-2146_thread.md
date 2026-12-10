# bugfix-2146 thread

## 2026-12-09 investigate

- Brief from architect (main): recognise Claude Code's "This session belongs to another account"
  dialog by its words AND the general shape (selectable list + "enter to confirm" footer) as a class;
  a distinct hold reason (`busy:dialog`) worded on every surface; the stuck-delivery alert never
  suggests Esc/Enter/`afx interrupt`; `afx interrupt` / `afx refresh --interrupt-first` refuse unless
  forced; no auto-answer; count of other sessions at the dialog; fixtures from the real capture,
  scrubbed.
- Capture: this workspace's own terminal log of a sibling builder stopped at the dialog (read-only, no keys sent). The
  dialog first drew in place over the composer at 98x46, then a viewer resize redrew the whole
  screen at 168x83. Fixtures keep the recorded dialog and composer-chrome bytes; the transcript above
  is written; account, branch and builder names are replaced by invented same-length ones so the
  recorded absolute cursor positions still line up. The generator script stays out of the repo (it
  names the real accounts it replaces).
- Footer in this Claude Code version is lowercase: "enter to confirm · esc to exit" (the first-run
  screens' footer is capitalised), so the existing first-run footer pattern would never match it.
- Root cause: `first-run-screens.ts` recognises only the four first-run screens, so the render gate
  falls through to its composer classifier. The dialog's own `❯` sits at column 2, so with no
  column-0 marker on screen the verdict is `no-composer-marker`; with an earlier prompt line in the
  transcript (column-0 `❯`), that line is taken for the composer and the dialog's rule for its lower
  edge, so the verdict is `user-text` ("a human is typing"). Both are what the incident showed.
  The owner notice's defect branch then offers `afx interrupt`, and Tower's escape/interrupt routes
  write keys with no look at the screen. Served agent state never looks at the screen at all, so
  every surface shows the last harness report (idle).
- Design: every surface already words `needs-input` through the sdk's `describeNeedsInput`
  (dashboard card, Needs Attention, Tower page tree, VS Code), so Tower serves an agent whose screen
  shows a recognised dialog or first-run screen as `needs-input` with a new `dialog` detail kind.

## 2026-12-09 fix

- Architect ruled: one bugfix, no split; four constraints (recogniser only relabels a not-clean
  verdict; anchored to the live bottom of the screen; same-workspace agents named, the rest of the
  machine only counted; refusal says what to do instead and names `--force` last, the alert never).
- Gate details `dialog:account` and `dialog` (the class), shown as `busy:dialog (…)`. The class is a
  selected `❯` choice within 12 lines above an "enter to confirm · esc to exit|cancel" footer that is
  the LAST non-empty line, with no rule between them; the account dialog's heading lines count only
  between the dialog's own top rule and its selected choice. The recogniser runs only on a verdict
  the gate already holds, so a clean empty prompt is never turned into a hold.
- Served state: Tower overrides an agent's served state to `needs-input` / kind `dialog` while its
  screen shows a recognised dialog or first-run screen (`recognised-screen.ts`, peeked synchronously
  per overview request; no-op for non-Claude sessions and dead agents). `kind: 'dialog'` is Tower's
  own and never accepted from an agent's report.
- A dialog shows even beside a porch gate (BuilderCard, Needs Attention): the agent cannot act on the
  gate until a person chooses.
- Tower refuses `escape` and `interrupt` sends into a recognised screen with 409 `DIALOG_SHOWING`
  unless `force`. A delayed `--interrupt` never sends its ^C into one (unattended; no force there).
  `--force` on `afx interrupt`, `afx refresh`, `afx send`.
- Surprise: the sdk imports codev-types as types only (zero runtime deps), so the shared error code
  is mirrored as a local constant typed against it, as REMOTE_HELD_ON_FAULT already was.
- `afx status` names no `afx interrupt` in its held-mail hint when a hold is at a recognised screen.

## 2026-12-10 pr

- Merged main (the coordinator PR) into the branch: one conflict, the sdk tower-client's shared
  type-import line; kept main's and added the new error code.
- Load rule raised to 30 by the owner mid-run.
- Porch check: the afx skill edit needed the shipped-skill hash history regenerated
  (`generate-skill-hashes`), which only the full suite caught. `spec-1647-posix-script-exec`
  (the TERM-trap timeout test) failed once and passed on rerun: flaky, unrelated, named in the PR.
- `apps/web` MachineView mount test fails on this Mac's Node v26 (its global `localStorage` is
  undefined there, so `lib/api.ts` throws before any fetch); unrelated, named in the PR.
- PR #2184. CMAP round 1: codex REQUEST_CHANGES (the screen was read before the per-terminal lock,
  so a dialog drawn while keys waited for it could still take them); claude APPROVE with minor
  notes. Round 2: codex REQUEST_CHANGES again (peek() returns null for unparsed output, so a
  just-drawn dialog read as clear). Final shape: keys are written only when a read INSIDE the lock
  is clear; an unread screen flushes and retries (3 attempts) and is then refused, saying so; an
  interrupt's mailbox row is made and claimed inside that locked write, so a refusal leaves no
  row; the delayed ^C flushes first and fires only on a clear read.
- Declined #2182 (repeating no-live-pty notice) as not small: the drainer's once-per-episode guard
  lasts a Tower lifetime, so the repeat needs a repro; handed to bugfix-2182 with that finding.
- Round 3: codex COMMENT (non-blocking: a selection moved below "Exit Claude Code" lost the
  account label; a dialog's age reused the previous state's `since`), claude APPROVE (doc nits).
  Fixed all: the account dialog's choices are read from the whole box under its top rule, and a
  dialog's `since` is the session's last output (its draw).
- Architect gate-check: APPROVE, before the owner as decision main-202. Asked for one more test,
  added: `GET /api/overview` with real screen mirrors fed the recorded dialog bytes (an architect at
  the 98x46 draw, a builder at the 168x83 one, a builder at the quoted negative), through the real
  live-agent projection; the first two are served needs-input with the dialog's words and since its
  draw, the third is not. Fails with the projection disabled.
