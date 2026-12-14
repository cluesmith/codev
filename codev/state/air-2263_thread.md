# air-2263 thread: `--json` on afx send, peer list, peer show, inbox

## 2026-12-13 implement

Brief from main beyond the issue: follow the existing `--json` conventions, reuse the reason codes
Tower already stores and list them in one typed place, no live Tower or agent, peers only with
fakes, no downloads, heavy runs only under a 1-minute load of 30, stop at the pr gate.

Conventions followed (read from `afx workspace list --json`, `afx whoami --json`, `afx status
--json`, `afx machine --json`): one JSON line on stdout, `{ "error": … }` with exit 1 via
`process.exitCode` (whoami's way, so a pipe on macOS is not cut short), Tower's own wire objects
passed through where a command already prints one, epoch-ms times as the wire gives them.

Decisions:
- One typed place: `packages/types/src/afx-json.ts` holds the JSON shapes and every reason code
  (send refusal codes, unverified causes, this Tower's sender checks, the remote reasons). The
  sender's `SENDER_CHECK_ORDER` now points at the shared list instead of keeping a copy.
- `afx send --json` outcomes: the issue's five plus `scheduled` (`--delay` exists, and the CLI
  already names it). `failed` is split into `refused` (Tower answered with a code) and `unknown`
  (no answer to read). A message stored on a fault (`REMOTE_HELD_ON_FAULT`) is `held` in the JSON,
  but its exit stays 1, as without `--json`.
- "Can this sender reach that Tower's architects" is read as this Tower (S, in the contract's
  words). `peer list` never says yes: the far side's grants are known only by asking it.
  `peer show` says yes when an answered address names an architect.
- A refused `peer show` is printed as an answer (`answered: false`, reach no/unknown with the
  code), exit 1. A refusal without its code, or an older Tower, is `{ "error": … }`.
- `inbox --json` against a Tower without the outbox route is `{ "error": … }`: half a list is no
  answer, per the issue's rule.
- Two small SDK changes: a refused `getPeerShow` keeps Tower's refusal fields, and a send held on
  a fault keeps its message id and Tower.

Setup: worktree had no `node_modules`; `pnpm install --offline --frozen-lockfile` (local store
only, nothing downloaded), then built types, core, sdk and artifact-canvas.

Tests: `afx-json-2263.test.ts` (54) through the real CLI against a fake Tower client; neighbouring
send/peer/inbox suites 721 passed; sdk send/client suites 89 passed.

Real path (built `afx` from this branch, a scratch Tower on its own port with `CODEV_AGENT_FARM_DIR`
and `SHELLPER_SOCKET_DIR` in scratch folders, `CODEV_TOWER_MACHINE_MANAGER=off`, architects as
`bash`, no cloud config, no IDE; a throwaway workspace): `send architect --json` held
`no-live-pty` with its id, exit 0 (3 with `--exit-code`); `send spir-99` refused `NOT_FOUND`,
exit 1; `send afx://studio/codev:architect` refused `remote-off` by `this-tower`, exit 1; `send
--all` `{"results":[]}` with the notice on stderr; `inbox --json` listed both held messages with
`peerPaused: "remote-off"`; `peer list --json` switch off, `not-connected`, no towers; `peer show
studio --json` `answered:false`, reach no/remote-off/this-tower, exit 1, the words on stderr; a
send with no message `{"error"}` exit 1. Each printed exactly one stdout line; without `--json`
the printed lines are unchanged. Found there and fixed: `afx send --json` put `outcome` and
`reason` last (spread order); now in the documented order, pinned by the test.

Checks before commit: `npm run build` (codev) exit 0; `tsc --noEmit` exit 0; full codev unit suite
(`npm test -- --exclude='**/e2e/**'`) 709 files / 16866 tests passed, none failed. Two more tests
added after the real-path run (`--delay` error, `--all` recipient whose send threw → `unknown`,
retired Machine Manager variable → `{error}`): 57 in the file. Scratch Tower stopped and its
folders removed; nothing runs from them.

Porch's implement checks passed (build 65s; tests 833s). Moved to the PR phase.

Merged origin/main at the architect's request (#2255, phone keyboard: apps/web, tower.html,
playwright configs; no file in common with this branch; clean merge). Re-ran what it touches:
apps/web build exit 0; apps/web unit suite 111 files / 1900 tests passed with
`NODE_OPTIONS=--no-experimental-webstorage`. Without it, 257 fail on `localStorage` being
undefined: Node 26's own web storage shadows jsdom's, a known local environment issue (noted by
earlier builders), unrelated to either change. The 14 codev test files that read tower.html: 589
passed.

PR #2266 opened. CMAP: codex REQUEST_CHANGES (a remote refusal arriving without its reason
printed `refused`/`REMOTE_REFUSED`, a half answer) — fixed: `{error}`, exit 1, as `peer show`
does. claude APPROVE with comments, taken: `clock-skew` is `unknown` (says nothing of grants,
clears when a clock is put right); `SEND_REFUSAL_CODES` tied to Tower (resolver codes at compile
time, the send route's literal codes read from its source); `REMOTE_HELD_ON_FAULT_CODE` is the
messaging constant; the reach type says peer list reads registration from the last listing.
Left: `detail` on DIALOG_SHOWING (the wire carries only prose there); peer commands printing via
their injected output. 60 tests in the file; neighbouring codev suites 1154 and sdk 89 passed.

The pr gate was approved by the human (relayed by the architect, 03:02 UTC 14 Dec). The
architect's order: no merge until #2264 (held-messages fix) is on main. Merged origin/main at
adff224cd into this branch as 04083f48e: no conflict in inbox.ts or send.ts. #2264 adds
`predatesOutputFix` and its words on the paths for a person; the --json paths return before them,
and it adds no reason or error code. After the merge: types and sdk rebuilt, codev typecheck
clean, 16 codev files 1176 passed, sdk 628 passed. The architect read the merge and gave the go.
Merge last: porch's final record, then `gh pr merge 2266 --merge --admin --match-head-commit` on
that head once `codev check pr 2266` is CLEAR and checks are green (porch's own merge is refused by
GitHub's review-required rule, per the architect). Nothing runs from this worktree or my scratch
folders.
