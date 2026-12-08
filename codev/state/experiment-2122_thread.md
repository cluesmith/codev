# experiment-2122 thread

Experiment 2122 (issue #2122): a wrapper around the agent terminal for Claude Code. Soft mode.

## 2026-12-08, hypothesis

- No spec file exists for this project; the issue is the brief. Write-up lives at
  `codev/experiments/2122-chat-wrapper/notes.md`.
- Architect's head start on sign-in received: (c) Agent SDK is paper-only unless the docs allow it;
  re-read every docs page myself before quoting. Owner's motivation: collapse inter-agent mail.
- Hypotheses H1–H8 and verdict table written and committed before anything was built or run.
- Sign-in probe (status fields only, no account, no token): Claude Code under a scratch HOME is
  signed out. So the scratch Tower keeps its own HOME, state dir, sockets and ports, but the
  `claude` it launches runs on the person's real HOME (their own unmodified binary and sign-in),
  in scratch workspaces only. Fixture transcripts land under the real `~/.claude/projects/` keyed
  by the scratch paths and are purged at the end. Told the architect.
