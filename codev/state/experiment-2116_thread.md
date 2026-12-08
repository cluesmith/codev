# experiment-2116 thread — instant typing in Tower's web terminal

## 2026-12-08 hypothesis
- Spawned soft-mode EXPERIMENT. No spec file exists; issue #2116 is the brief (8 questions, 5 rules).
- Architect (main): owner ruled main-160 "experiment". Extra rules: no codex; Claude Code's input box
  is the local-echo test, typing only, never submit; full suite only via porch checks; one browser +
  one scratch Tower max; make candidate A runnable from this folder without touching the live Tower.
- Wrote hypotheses H0/H-A/H-B and the verdict table into codev/experiments/2116-instant-typing/notes.md
  before building anything; committed so the criteria predate the data.

## 2026-12-08 design
- PTY probe (throwaway HOME, fake key, letters only, killed after): Claude Code 2.1.339 is full-screen
  (alt screen + mouse), hides the real cursor, draws a fake inverse cursor, but parks the hidden cursor at
  the insertion point after each redraw. So B can anchor predictions on the hidden cursor.
- Design choices: A sends on the typed-input path (ws data frames → handleUserInput), framed like
  message-write.ts (#1567); B is a mosh-style overlay (xterm only shows agent truth). Two drop flavours:
  reset (sockets closed) and stall (bytes held).
