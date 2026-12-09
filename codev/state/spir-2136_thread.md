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
