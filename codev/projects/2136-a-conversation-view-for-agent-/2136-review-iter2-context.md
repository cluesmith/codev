### Iteration 1 Reviews
- codex: REQUEST_CHANGES — the PR conflicted with main, and SC1.28 was open.
- claude: REQUEST_CHANGES — the PR conflicted with main; otherwise no correctness or privacy defect found
  in the areas it read.

Both lanes reviewed with an EMPTY diff: GitHub could not build one while the PR conflicted. Main is now
merged in (5aa4e6312) and the PR merges cleanly, so the diff exists. The builder's answers to round 1 are
in `2136-review-iter1-rebuttals.md`.

### What this round is for (the architect's direction)

Spend your time on exactly the commits below. No consult round has reviewed them. Read each one with
`git show <sha>`; the rest of the PR was reviewed phase by phase and need not be re-read. The architect
singled out two of them:
- the covered-terminal change in `Terminal.tsx` and `AgentPane.tsx`, which is in the path of EVERY
  terminal on the dashboard, whether the conversation view's setting is on or off;
- the record reader change, which is product code on every platform.

| Commit | What | Product files |
|---|---|---|
| b52464d03 | The contract check asserts the `<system-reminder>` convention | `packages/codev/scripts/claude-contract-check.mts` (release tooling) |
| 365ac24cd | A replay script for the Codev Cloud trial, and its target guard | `packages/codev/scripts/conversation-replay.mts`, `scripts/lib/replay-target.mts` (dev only, not shipped in `files`) |
| 6c7e18875 | The record reader holds the record open only while it reads (Windows) | `packages/codev/src/agent-farm/servers/conversation/record-reader.ts`, `counters.ts` |
| b0245930b | The screen writer wraps a turn's prompt as Claude Code echoes it | test driver only: `__tests__/e2e/conversation-screen.ts` |
| 446be74be | Two reader races that rename over the open record run on POSIX only | test only |
| f6b886874 | R2.6 as amended at review: a covered terminal imposes no size; shown, it sends its size once, flagged `onlyIfChanged`, which Tower applies only if it differs | `apps/web/src/components/Terminal.tsx`, `AgentPane.tsx`, `packages/codev/src/agent-farm/servers/tower-websocket.ts`, `packages/types/src/websocket.ts` |
| 73640d2b9 | The reader's read timed (held per read only), and a read that loses to a replacement resets on the next poll | test only |
| 04a9287c0 | AgentPane passes `covered` only when set, so an uncovered terminal gets a bare Terminal's props | `apps/web/src/components/AgentPane.tsx` |
| 5aa4e6312 | Merge of main; two test-infrastructure conflicts resolved as unions | `packages/codev/playwright.config.ts`, `__tests__/e2e/prefix-stand-in.ts` |
| 4293d55f7 | The replay guard refuses a HOME holding the person's home; AgentPane's comment on a harness that arrives late | `scripts/lib/replay-target.mts`, `AgentPane.tsx` (comment) |
| 250e4b984 | The guard's test uses the person's own drive root (Windows' `/` is the current drive's) | test only |

What to check in the two the architect named:

- **Covered terminal** (f6b886874, 04a9287c0):
  - a terminal the view does not cover behaves exactly as before: same props, same size on opening, on
    resize and on reconnect;
  - a covered one sends no size from any path;
  - uncovering sends exactly one size, and Tower skips it when it equals the session's size;
  - AgentPane's `sizeless` covers the terminal while the setting is first read (the load race), and for
    no other tab;
  - an older page that never sends `onlyIfChanged` is unaffected.
- **Record reader** (6c7e18875): every read reopens the record and checks its identity against the one
  checked at open, so containment still holds. A replacement between a poll's look and its read reads
  neither file, and the next poll resets. An idle poll opens nothing. The file is closed on every path.

The spec's R2.6 and SC1.3 carry the architect's dated amendment (2026-12-10). The review document's "Fixed
in the review phase" section describes each commit.
