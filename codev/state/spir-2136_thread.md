# spir-2136 thread: a conversation view for agent terminals (Claude Code first)

## 2026-12-08 — Specify, start

- No spec existed; writing it from issue #2136, the experiment-2122 write-up
  (`origin/builder/experiment-2122:codev/experiments/2122-chat-wrapper/notes.md`) and the held input-line spec
  (`origin/builder/spir-2120:codev/specs/2120-local-input-line-for-tower-s-w.md`).
- Architect's instructions on arrival: read the experiment by `git show`, don't copy the prototype wholesale;
  experiment-2122 builder answers questions; measure a long reply on a large model on a scratch Tower
  (own port/state/HOME-independent hooks, `--model` only, never `/model`, a handful of turns, nothing under
  `~/.claude` edited, never port 4100); Codev Cloud path prefix is a hard requirement; Machine Manager naming.
- Measurement harness (scratchpad, not committed): a scratch Tower on port 14336 from the installed package's
  `tower-server.js`, run folder `/tmp/c2136-14336` (shellper socket paths must stay under 104 bytes), Claude Code
  2.1.340 `--model opus --setting-sources project,local`, hooks = Tower's lifecycle reporter only (injected with
  `--settings` from the scratch state dir). `~/.claude/settings.json` model key was `"opus"` before the run.

## 2026-12-08 — Specify, measurements and the draft

- Long reply on `claude-opus-5-5` (runs 1–2): the record has nothing of a reply until its message completes;
  1,976 words came 35–37 s after the first text was on screen, 3,728 words at 81.7 s. Hence the live card from
  Tower's screen mirror, in step 1 (R6), with a fallback that stands alone.
- Runs 3–4 on `haiku` (scratch Tower :14337, a hold hook in the scratch workspace's own `.claude/`):
  the reply sits in the mirror's scrollback once and contiguous; **during a PermissionRequest hold the
  terminal's own dialog is already drawn** and either side may answer (first wins, a late hook decision is
  ignored); Esc ends the hook in 86 ms; a PreToolUse hold hides the dialog and the question then comes again on
  PermissionRequest; a PermissionRequest hook can answer a question; `queue-operation` also has `popAll`.
  So asks are held at PermissionRequest only, for every ask while the setting is on (R9). Told the architect.
- Porch: several PRs per SPIR project are possible (`pr_history`), but only one `pr` gate and one review phase.
  Recommended to the owner (C1): this project = step 1; steps 2–4 their own issues citing the spec.
- Left on the machine by Claude Code's own normal use (the owner's to remove): records under
  `~/.claude/projects/-private-tmp-c2136-14336-ws/` and `-14337-ws/`, and those two folders' trust entries.
  `~/.claude/settings.json` model key still `"opus"`; port 4100 untouched.

## 2026-12-08 — Specify, review round 1 and the gate

- Codex and Claude both REQUEST_CHANGES; all points taken except two cuts (rebuttal in
  `codev/projects/2136-…/2136-specify-iter1-rebuttals.md`). Biggest changes: the live card now anchors on a
  mark Tower sets at the turn's start (row above the input box) and holds the reply's text itself, extended
  only by overlap; alternate screen / unmarked mirror → fallback, never text. Asks: release signals that
  exclude the ask's own async report; a hold is released 2 s in when no dialog is on screen. A line from
  the box is written only when the render gate's composer check finds the input box empty (so it never
  merges with a handed-back prompt or answers a dialog); Tower never clears that box on its own.
- Self-review catch: mail is typed into the PTY by Tower, so Claude Code records it as `origin.kind: human`;
  mail is told by Tower's frame, not origin (R5.8).
- At `spec-approval`. Open for the owner: C1 (recommended: this project = step 1; steps 2–4 own issues).

## 2026-12-08 (2026-12-09 UTC) — spec-approval approved by the owner (main-174)

- Owner's four requirements added before his ruling (commit 6516b8b00): markdown required; teamwork word on
  the state line ("Coordinating · 12 s", one per turn, stable across pages); one left-aligned column with his
  prompts on their own background, mail a third look; and a default about what is shown.
- At his ruling he corrected that last one: everything is present, but what is not critical is drawn closed
  ("our messages should be collapsed"). One table in R5.14 now holds the open/closed default per item kind;
  Default / Expand all / Collapse all per device (commit d25ea862b).
- C1 decided: Option B. This project = step 1. Step 2 = #2141, step 3 = #2142, step 4 = #2143.
- Architect's two additions: step 2 first measures which asks reach PermissionRequest under
  `--dangerously-skip-permissions` (R9.0); step 1's PR carries screenshots through the prefix stand-in
  (invented text), one live-card run on a large model, and a scratch Tower on a local port for the owner
  (SC1.26–SC1.28).
- Gate approved with `porch approve` on the architect's relay of his ruling. Next: the plan for step 1.
