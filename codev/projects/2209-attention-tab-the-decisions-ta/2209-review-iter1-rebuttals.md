# PR 2209, round 1: answers

Reviewers: Codex (REQUEST_CHANGES), Claude (REQUEST_CHANGES). Claude's required fix is made, along
with two of its notes. Codex's one point asks for a run that needs the owner's word first; it goes
to the architect at the gate.

## Codex

1. **Run the VS Code cockpit harness (spec scenario 14) and record the result.** Not done in this
   round, because it is not mine to start:
   - The harness's default mode runs `code serve-web`, which downloads a VS Code server into its
     cache. Downloads onto this machine need the owner's word. The harness's other mode (the IDE
     server binary) needs it too, by the harness's own README, since the 2026-11-24 incident.
   - Its `decisions` and `work` checks do not ask a question yet. A run would cover the names, the
     counts and the ruling, but not "the panel asks and shows an answer" without a new check.

   Covered meanwhile by the extension's unit tests:
   - asking and showing an answer: `decisions-bridge.test.ts`, `decisions-panel.test.ts`,
     `webview/__tests__/decisions-host.test.ts`;
   - the Cockpit's number, "no file", "not read" and an older Tower: `cockpit-provider.test.ts`.

   The review and the PR already say that the harness was not run. I will put the choice to the
   architect with the `pr` gate:
   - **(a)** allow the download, and I add an ask check to `verify decisions` and run `decisions`
     and `work` in the verify phase;
   - **(b)** leave the harness for a later run.

## Claude

1. **`cockpit-verify.mjs:2149` still expects "Needs Attention"** among the Work panel's headings.
   → **Addressed**. It now expects "Pull requests and builders", and the five error messages and
   the check's title that named the old heading say the new one. `README.md:152` likewise.
   `node --check` passes. My review's claim that the harness's checks were updated was wrong for
   this one, and is now true.
2. **Mailbox rows from asking use the normalized path; ruling notices use the raw one.**
   → **Rebutted**. `handleWorkspaceRoutes` runs `normalizeWorkspacePath` on the path before
   reaching any decisions route (tower-routes.ts, near line 4252). So `notifyHubOfRuling` also gets
   the normalized spelling. The thread reader normalizes again, which changes nothing. Both kinds
   of row use one spelling.
3. **The size check is built with question number 1.** → **Addressed**. It is measured at
   `Number.MAX_SAFE_INTEGER`, the widest number a question can carry, so the message sent is never
   longer than the one measured. `decisions-ask.test.ts` still takes a question at the 10,000
   character limit.
4. **Inbox words such as `busy:user-text` can reach the owner's card.** → **N/A here, follow-up**.
   The approved spec (D3: "Not yet with web: <the inbox's own reason>") and the plan chose the
   inbox's wording. `hold-verdict.ts` words a held message once for every surface, and that is
   what plain words for all of them would change. Changing it for the card alone would bring back
   the drift Claude warned about at plan review. Named in the review's follow-ups.
5. **`withThreads` hashes every recorded thread on each read.** → **N/A for now**. It is correct,
   and bounded by 10,000 characters an entry. Threads are kept for good, as the spec accepts.
   Hashing a per-item summary (the highest row id) would bound it if it ever shows in the overview
   timing. Named in the review's follow-ups.
6. **Cosmetics:**
   - **"0 waiting" beside "Nothing needs your attention."** → **Rebutted**. The empty line shows
     only when `## Open` has no items at all, not when every item is ruled but not closed: those
     items stay on the page in their groups. The heading carries the one count in every state, as
     the Tower page's Overview does ("Attention · 0 waiting"). `DecisionsView.test.tsx` and the
     cockpit harness both rely on the zero.
   - **A `**Kind:**` line with nothing after it.** → **Addressed**. The card now says "This item's
     `**Kind:**` line names no kind (decision, task, information or operational), so it takes no
     word until the kind is fixed". The lint says "the **Kind:** line names no kind". Each has a
     new test, in `decisionsPieces.test.tsx` and `decisions-lint.test.ts`.
7. **v30 against PR #2232.** No action, as Claude says.

Checked after the changes:
- `decisions-lint`, `decisions-ask`, `decisions-parse` and `spec-2209-names`: 180 passed.
- `decisionsPieces`, `DecisionsView` and `DecisionsView.ask`: 115 passed.
- `tsc` is clean in `packages/codev` and `packages/workspace-views`.
