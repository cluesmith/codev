# PR 2388, iteration 1: answers to the reviews

## Codex (REQUEST_CHANGES)

1. **After a successful answer, the Overview and the Attention label still showed the question.** The
   panel hid it at once but the Overview line and the label count did not, until a later read succeeded.
   If that read failed they stayed stale, and the Overview line led to a hidden question. **Agreed and
   changed.**
   - The registration answered on this page is now kept by `MachineView`, not the panel.
   - `withoutAnsweredQuestion` (now in `coordinatorQuestionWords.ts`) is laid over the decisions
     snapshot once. The Overview, the label count, the per-workspace counts and the panel all draw from
     that one report, so they lose the question together.
   - The panel only reports the answer to its host (`onCoordinatorAnswered`), keeps the focus in the
     section and asks for a read, as before.
   - New test in `MachineView.test.tsx`, which goes through a successful POST, then a read from before the
     answer, then a failed read that keeps the old report, then a new registration. All three parts stay
     in step at each point.
   - Checked the guard bites: with the Overview and the label put back on the raw report, the new test
     fails.
   - The panel's own tests now hold that it tells the host which question was answered, and not on a
     refusal. A words test covers the filter.

## Claude (APPROVE, with comments)

1. **A corrupt `cloud-config.json` now fails the Attention read (500).** **Kept as built, deliberately.**
   - A question shown as "none" because the file could not be read is the silent failure this
     repository's rule against fallbacks is about. The 500 names the file and why.
   - The cost (the Attention tab and `afx attention` fail until the file is fixed) is in the review's
     Deviations. It was told to the architect in Phase 3, and the gate report names it again so the
     architect can reverse it. The change would be one place in `handleMachineDecisions`.
2. **The label counted the question for one read after the panel hid it.** **Changed**: this has the
   same cause as Codex's point and the same fix.
3. **`CROSS_SITE` refuses `same-site`, so a Codev Cloud page on another subdomain than the tunnel path
   would be refused.** **N/A for this PR, and now a named follow-up.** The spec refuses `same-site` on
   purpose: every host that uses the route today is same-origin with it. Whether Codev Cloud's own page
   would mount the Machine view from another subdomain is the cloud's to confirm before relying on that
   host. The review's Follow-up Items now say so specifically.
4. Nits:
   - **`PEERS_SUITE`'s comment did not name the new suite.** **Changed.**
   - **The release notes only amend the "Upgrading" line.** **N/A here**: a bullet of its own is the
     architect's changelog call. It is named at the gate.
   - **The question block, focused from the Overview's line, showed no focus ring.** **Changed.** It is
     now ringed while it holds that focus (`data-linked`, removed on blur), as a stuck terminal's card is.
     The panel's landing test asserts both.
5. **"Working tree changed during the review."** The writer was this builder. The Codex fix above was made
   while the Claude lane was still running. Claude's point 2 describes the code before that change, and
   is answered by it.

## Disputed: a corrupt `cloud-config.json` should not fail the Attention read (Claude, comment 1)

Kept as built. If the coordinator's state cannot be read, the read fails and names the file. It does not
show "no question", which would be a fallback that hides a real failure. The cost, and the one place to
change it, are stated in the review and the gate report, and the decision to reverse it is the
architect's.
