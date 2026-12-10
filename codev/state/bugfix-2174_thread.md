# bugfix-2174 thread

Issue #2174: the unit suite leaves a node-pty `spawn-helper … /bin/sh -c sleep 300` running from
the checkout, parent gone. Source: `terminal/__tests__/shellper-survive-parent-exit.test.ts`.

## Investigate (2026-12-09)

**Reproduced** on the first run of that ONE file in this fresh checkout: afterwards
`spawn-helper /tmp /bin/sh -c sleep 300` (pid under this folder, ppid 1, tty `??`) was left.
Four more were already on the machine from other checkouts (bugfix-2069, bugfix-2164,
spir-2125, spir-2136), the oldest 1 day 7 hours old — far past `sleep 300`. Not signalled: not mine.

**What the stray is.** It never reached `exec`: argv still names spawn-helper, cwd is still the
inherited `packages/codev` (it never did its `chdir /tmp`), no controlling tty, fds 0–2 on the PTY
slave. node-pty's `spawn-helper` (darwin) first does `close(open(ttyname(0), O_RDWR))` to take the
slave as its controlling terminal. When the PTY master is already closed, that open() on macOS
waits for carrier forever. SIGTERM ends it (tested on my own stray).

**Why the test's cleanup misses it.**
1. node-pty spawns the PTY child with `POSIX_SPAWN_SETSID` (forkpty on Linux): the child leads its
   own session and process group. `process.kill(-shellperPid)` signals the shellper's group only.
2. afterEach sends SIGTERM and SIGKILL back to back, so SIGKILL lands before the shellper's own
   SIGTERM handler (which would SIGTERM the PTY child) can run.
3. Normally the child dies anyway: the master closes with the shellper and the hangup reaches the
   child as session leader. The leak is the window where the shellper is killed before
   spawn-helper has opened its terminal: no controlling tty, so no hangup, and open() never returns.
   The window is narrow (a scratch loop of 10 immediate kills leaked none) and widens when
   spawn-helper starts slowly: under the full suite's load, or the first exec of a freshly
   installed binary in a new checkout — which matches "after the unit suite, in a new checkout".

Not a skipped cleanup and not a killed worker: the cleanup ran (the shellper is gone); it just
cannot reach the child.

**Same shape in siblings:** `session-manager.test.ts`, both afterEach blocks
(TERM+KILL on the shellper group). `ws-snapshot-e2e` uses an in-process PTY that the manager
shuts down (not this shape); `tower-shellper-integration` mocks node-pty.

**Windows:** not Windows-shaped — these real-shellper tests skip on win32.

**Fix plan (test code only):** one helper that freezes the shellper's group, records the shellper
and every descendant from the process table, SIGKILLs each recorded process and each group a
recorded process leads, then fails if any recorded process is still alive. Used by both files'
afterEach. Regression test: a PTY child that ignores SIGHUP (the deterministic stand-in for "the
hangup does not reach it") survives the old cleanup and is gone after the helper.

## Fix (2026-12-09)

- `terminal/__tests__/shellper-tree-teardown.ts`: `stopShellperTree(pid, marker)` — the shellper
  is only signalled when its argv carries the test's unique temp dir (a running process without it
  fails the teardown instead; an exited one is a no-op). SIGSTOP the shellper, read `ps -A`, SIGKILL
  each descendant and each group one leads, wait ≤5 s, fail naming survivors.
- Used by `shellper-survive-parent-exit` afterEach and both `session-manager` afterEach blocks.
- Regression: a real shellper whose PTY child ignores SIGHUP; plus plain-process helper tests
  (CI-runnable: CI's unit job does not build `packages/codev`, so the real-shellper cases skip
  there, as before). Both failed against the old group-only kill (`expected true to be false` on
  the child's liveness) and passed with the helper.
- Single-file runs left nothing from this folder. The four older strays from other checkouts
  were left alone (not mine).
