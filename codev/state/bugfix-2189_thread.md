# bugfix-2189 thread

## Investigate (2026-12-10)

Brief from main: #2189, and #2191 too if it stays small.

**#2189 root cause.** `commands/status.ts` `renderMailboxSummary(heldCount, escalated, atScreen)`
knows only that the workspace has escalated mail (`OverviewData.mailboxEscalated`) and whether some
agent's newest held row names a recognised screen (`heldDetails`). It never learns why the mail is
held, so any escalation that is not at a screen gets the stuck-composer line with `afx interrupt <id>`.
That includes `no-live-pty` holds: a stopped builder, a listed builder with a dead session, and a
shell. The overview carries no hold reason, and the facts that tell those three apart
(`noSessionFacts` in `servers/mailbox-wiring.ts`: builder row/terminal, whether the registry lists a
terminal, the resume command) exist only in Tower. PR #2186 gave them to the owner notice only.

**#2189 fix shape.**
- `heldSummaryForWorkspace` also returns the newest counted row's reason.
- The overview serves `heldReasons` per agent: reason, escalated, and the session facts for a
  `no-live-pty` hold, applied in `handleOverview` from Tower's registry the way the live agent facts
  are.
- The no-session wording moves to the sdk (`noSessionHold`) and the notice composes its text from it,
  so its bytes do not change. `afx status` prints one line per escalated no-session agent from the
  same words. A stuck composer keeps today's line, and a screen keeps what #2184 gives it.

**#2191.** `afx machine agents` prints the peer `agents` projection (`peer/reads.ts`
`projectAgents`). Its `agentStateOf` keeps only `{state, since}`, as Spec 2125 section 6 requires.
The local `MachineAgentsReport` already has the dialog's `needsInput` (from #2184, via
`applyLiveAgentFacts`). The fix adds an optional `needsInput {kind, words}` to the read: words only
when kind is `dialog`, which are Tower's own words, never a reported permission summary. It is
optional so a read of an older Tower still passes the check. The renderer lists agents that need a
person first. This amends one row of Spec 2125 section 6.

Estimate sent to main: about 450 LOC together, each half under 300.

## Fix (2026-12-10)

main ruled: one PR, two commits. On #2191, only identifiers cross to another Tower and the
reader writes the words; an id it does not know reads "needs a person". Update the Spec 2125
section 6 row, and in the PR body give the amendment its own heading as one the owner may
overrule. Keep that commit separable.

- Commit 1 (#2189). `heldSummaryForWorkspace` returns `latestReason`. The overview serves
  `heldReasons` (agent, reason, escalated), and `handleOverview` adds the registry facts for a
  `no-live-pty` hold (`withNoSessionFacts`, which returns a new record: the overview's nested objects are shared between callers). `NoSessionFacts` moved to codev-types. The sdk's
  `noSessionHold` holds the three wordings. The notice composes from it, byte-identical (#2182's
  exact-text tests are unchanged and pass). `afx status` prints one line per escalated no-session
  agent. The four no-session status cases fail on the old status.ts.
- Commit 2 (#2191). `NeedsInputDetail.screen` is Tower's recognised-screen id, set by
  `withRecognisedScreen`. The peer agents read's `agentState.needsInput {kind, screen}` is
  optional. `screen` is bounded as an identifier (new string kind `screen`: 1–64 bytes, lowercase
  words joined by `:` or `-`), and the projection sends only ids `isRecognisedScreen` knows. The
  sdk's `describePeerNeedsInput` words it on the reader side. The renderer has a "Needs a person"
  section after "Waiting at a gate", and `--json` adds `words`. The section 6 test fixtures learned
  optional keys (`needsInput?`). 11 tests fail on the old projection, renderer and command.
- Surprise: tests are outside codev's tsconfig, so vitest never typechecks them. I ran a temp
  tsconfig over the touched test files, which found a too-narrow fixture type of mine (fixed). It
  also found pre-existing `ParsedStatus` errors in overview.test.ts (lines 575+, not touched here).
- The worktree had no node_modules: `pnpm install --frozen-lockfile --offline` (local store, no
  download).

## PR #2195, CMAP round 1 (2026-12-10)

- codex REQUEST_CHANGES, and correct: "Needs a person" skipped an agent at `needs-input` that had no
  detail. That covers a read of an older Tower, and a lifecycle report of `needs-input` without
  detail (the permission_prompt notification). Fixed: every `needs-input` agent is listed, and a
  missing detail reads as "needs a person" (`describePeerNeedsInput(undefined)`). Regression test
  fails without it. `--json` still adds `words` only beside a carried `needsInput`, so nothing is
  invented.
- claude APPROVE, minor notes:
  - Adopted: the screen-id bound test now iterates the sdk's whole fixed set.
  - Declined, with reasons in the PR:
    - newest reason vs any-row escalation: a newest `no-live-pty` means no session, so no composer
      to interrupt;
    - `noSessionHold` throw in the CLI path: fail fast, unreachable;
    - the empty-`held` guard: unreachable, and falling back to the old remedy would be a guess.
- Both fixes folded into the #2191 commit (autosquash), force-pushed, so the PR keeps two code
  commits.

## PR #2195, CMAP round 2 (2026-12-10)

- codex REQUEST_CHANGES again, on a new point, and correct. The status branch from PR #2184 judged
  "at a screen" across every agent's detail. So with a stuck composer beside a dialog (escalated or
  not), it printed only the dialog line and dropped `afx interrupt` for the composer. Fixed in the
  #2189 commit: each escalated hold is judged by its own agent's newest detail, and both lines print
  when both kinds are held. An older Tower (no `heldReasons`) keeps the old global check. Two
  regression cases fail on the prior status.ts.

## PR #2195, CMAP round 3 (2026-12-10)

- codex APPROVE, claude APPROVE on the round-2 head. I took four of claude's small notes:
  - Spec 2125 §7 now says the agents read's `--json` adds the reader's `words`. Folded into the
    #2191 commit.
  - The status line prints agent names through `printable()`.
  - A `no-live-pty` hold served without session facts now throws. Before, it fell back to the
    interrupt line, which is the very bug being fixed.
  - Added a route-level test that `GET /api/overview` serves each hold's facts. It fails without
    the `handleOverview` line.
  The last three are folded into the #2189 commit.
- Not done, offered to main: an escalated `no-profile` hold still gets the stuck-composer line in
  `afx status`. The brief did not list it. Its words (`noProfileCauses`) need the agent kind, which
  the overview does not serve for that reason.

## no-profile folded in (2026-12-10, main's ruling)

main: fold it in, since the same wrong "interrupt it" advice for one more reason would ship the line
this PR fixes. Budget about 80 lines.

- The overview's per-request facts (`withHeldFacts`, renamed from `withNoSessionFacts`) now give a
  `no-profile` hold its `agentKind` (`agentKindOf`: architect, builder, or null).
- `noProfileHold(kind)` in gate-profiles.ts is the one source of the words. The owner notice composes
  from it, byte-identical, now pinned by an exact-text test. `afx status` prints one line per
  escalated no-profile agent in those words, with `'afx inbox' lists them`. A hold served without its
  kind throws.
- 43 production lines. Four status cases fail on the round-3 status.ts. The route test also checks
  that `agentKind` is served. Folded into the #2189 commit.
- CMAP on the no-profile head: codex APPROVE, claude APPROVE. Two of claude's nits taken: the
  `noProfileCauses` docblock was stranded above `noProfileHold`, now moved back; and the
  `withHeldFacts` entries are typed, since `Object.fromEntries` was hiding them as `any`. The
  `agentKind` type stays the configured kinds, as `agentKindOf` types them, and its doc says why.
  Declined: making `screen` optional. Spec 2125's strict asker wants every listed field present,
  so a peer that omits it breaks the contract.
