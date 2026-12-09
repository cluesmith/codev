# bugfix-2131 thread — lost first output of a fast-starting terminal

## 2026-12-08 — investigate

Limits from the architect: reproduce on GitHub runners only (scratch branches, deleted after),
scratch Towers only, keep the change small (rename #2126 / PR #2130 is landing; merge main when
told), `--model` never `/model`. air-2126's failure dumps:
`/private/tmp/claude-501/s/627267317047/scratchpad/for-bugfix-2131/`.

Timeline from a failing job (147871178372, 4.0.0): Tower "Session created" (logged right after
`await client.connect()`) at .576, shellper "WELCOME sent" at .576, wrapper `printf` done before
.5779 (that timestamp is taken by a `date` fork AFTER the printf, so the write itself is earlier),
Tower's session log for the terminal empty, wrapper alive as `cat` 30 s later.

Root cause (code-confirmed, repro pending): `ShellperClient` dispatches every frame of a socket
read synchronously as it parses it. WELCOME resolves `connect()`, but the promise continuation —
and every later await in the creation-time attach (`createSession` → `waitForReplay` →
`PtySession.attachShellper`, the only place a 'data' listener is added) — runs only after that
read's frames have all been dispatched. A DATA frame in the same read as WELCOME (or as a late
REPLAY) is `emit('data')`ed to zero listeners: EventEmitter drops it. It is not in the REPLAY
(snapshotted at HELLO) and the shellper never resends it. Same window on every path that connects
then attaches (creation, Tower-restart reconnect, #1198 in-place recovery, `afx attach`).

Fix direction: the client holds DATA frames until the first 'data' subscriber, then hands them
over in order (bounded, so a client nobody consumes cannot grow without limit).

Repro confirmed: `packages/codev/src/terminal/__tests__/shellper-early-data.test.ts` — a mini
shellper writes WELCOME + REPLAY + DATA in one socket write; the test runs Tower's creation-time
attach verbatim (connect → waitForReplay → attachShellper). Unfixed: session log `''`, ring and
viewers empty — the field signature exactly. Side note: the client's pre-WELCOME buffer only
ever helped a consumer that subscribes BEFORE connect; Tower never does.

Scope: fits BUGFIX (client-side hold, ~40 LOC + the test).

## 2026-12-08 — fix

Fix (`shellper-client.ts`): DATA is held until the first 'data' subscriber, handed over in a
microtask ('newListener' fires before the add) in arrival order; frames dispatched meanwhile stay
held, so order holds. One-shot: after the hand-over the client emits as before (so a re-attach's
`removeAllListeners('data')` on an old client does not start a new hold). Bounded at 1 MiB, most
recent kept — a #1198-reconnected client with no matching PtySession stays connected with no
listener for good.

Regression test: all 4 fail at HEAD's client, pass with the fix.

Runner validation, both the Tower Integration job ×20 with the e2e test unchanged:
- fix head (scratch/bugfix-2131-fix): https://github.com/cluesmith/codev/actions/runs/48181675566
- control, head minus the two fix commits (scratch/bugfix-2131-control):
  https://github.com/cluesmith/codev/actions/runs/48181675680
Main measured 0/6 against 4.0.0's 4/6 with an identical wrapper, so 20 green alone would prove
little; the control says what the unfixed rate is on the same day's runners.

Not changed, noted: an EXIT frame in the same window is missed by PtySession too (SessionManager
subscribes first, so "hold until first subscriber" cannot cover it, and the shellper stays alive
after its PTY exits, so no socket close follows to rescue it). Not reproduced, not fixed: it needs
its own mechanism (PtySession reading a retained exit at attach), so it goes to the architect.

## 2026-12-08/09 — PR #2132

- Merged main after the rename (PR #2130, 681fbfcdb): clean, nothing of mine carried the old names.
- porch checks: build 24.7 s, full codev suite 474 s, green.
- Runner check at the PR head after the merge (8061f5fc4): 20/20 green, first attempt
  (https://github.com/cluesmith/codev/actions/runs/48186203890).
- Pre-merge fix run: one job red in `spec-2041-machine-manager-session.e2e.test.ts` test 1, a
  pre-existing commit-order race (terminal row and identity row are two commits; the test reads the
  second right after seeing the first). Green on re-run; named under Flaky Tests in the PR.
- CMAP: codex APPROVE, claude APPROVE. Taken from claude: the tests waited on a 50 ms timer; they
  now wait on a PONG the mini shellper sends last (frames are handled in order). Declined: a second
  release path for a bare `removeAllListeners()` before the first subscription (only caller is the
  shutdown detach, after attach), and truncating a single >1 MiB held frame (not a real frame size).
- Windows (`windows.yml`, filter=shellper, suites): green; the Unit job's first attempt lost its
  hosted runner after ~59 min with no log, the re-run passed in 17 min.
- zsh trap worth remembering: `git push origin $c:refs/...` — zsh reads `$c:r` as a modifier and
  mangles the refspec. Use `${c}:refs/...`.
