# spir-2120 thread: local input line for Tower's web terminal

## 2026-12-08: specify

- Started from issue #2120, the experiment write-up (#2116, branch builder/experiment-2116) and its prototype. No spec existed; no Baked Decisions section in the issue.
- Architect rules for this machine: never touch the live Tower or ~/.agent-farm (any test Tower is a scratch one, own home and ports); no screenshots/logs with machine paths, load or account names; one spec round with reviewers, then to the architect for the owner's gate. If the experiment's scratch-tower.sh is reused, `stop --clean` must wait for processes to exit before deleting the scratch home.
- Measured while specifying (python pty probe in the session scratchpad, nothing on Tower): the hidden-prompt signal is ECHO off with ICANON on (`read -s`, `getpass()`); bash's readline prompt and a Node raw-mode TUI are ECHO off with ICANON off, so "echo off" alone would mask Claude Code permanently. `stty -a` on the slave device from another process reads it in 2–8 ms.
- Decisions in the spec: line goes as a new `line` control frame that Tower frames (message-write constants) and writes under the per-terminal submit lock as a leaf, 2 s bound then `busy`, never unserialized; per-connection ordering of data frames behind a pending line; `line-result` ack; `input-subscribe`/`input-mode` frames sent only to subscribers; framing reads bracketed-paste mode from Tower's own screen mirror; never-kept rule applies to drafts too; composing in the box does not hold mail; Windows reports hidden=unknown and the box still works with a hint.
- Architect added (owner's question about a wrapper around the terminal): R8, how the box would sit under a conversation view; box code free of xterm behind an interface.
