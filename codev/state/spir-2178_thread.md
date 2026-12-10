# spir-2178 thread: named agent profiles

## 2026-12-10, specify

Brief from architect main: write the spec, stop at spec-approval; read every start path in the code;
measure harnesses without launching them (never run codex, never touch a live agy, never /model).

What the code says (the findings the spec is built on):

- `--architect-cmd` never reaches an architect Tower starts: Tower's three architect launch paths read
  only `TOWER_ARCHITECT_CMD` and `shell.architect`. The flag reaches `afx architect` (no Tower) only.
- Every architect relaunch path (crash relaunch, clean-exit rerun, Tower-restart re-bake, sibling
  recreation) re-reads the CURRENT workspace config. The architect row's `cmd` is written, never read.
- A builder's command is baked into `.builder-start.sh`; `afx spawn --resume` rebuilds it from current config.
- `afx workspace stop` deletes every builder row of the workspace (`clearRuntime`), so a builder's
  choice cannot live on its row; it goes in the worktree (`.builder-launch.json`) instead.
- agy has a screen profile but no launch support: `agy` falls to Claude's harness (#1062's class).
  On this machine only claude (2.1.341) and codex (0.167.0, read from disk) can be driven both ways;
  opencode is builder-only with no screen profile; gemini is retired.
- The web dashboard has no control that starts an agent; VS Code has Spawn Builder and Add Architect.

Open with the architect: the done-when's "architect on a third harness" cannot run here (no third
drivable harness); the spec uses a third profile and names agy launch support as a follow-on.
