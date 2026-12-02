# Spec 2041 — iteration 2 rebuttal (review of the owner-revised spec)

Porch has no way to re-run consultation while `spec-approval` is pending (`porch rollback` to the
current phase is refused), so at the architect's direction porch's own two commands for this phase
were run by hand, with `iter2` output names. Both asked for changes. Every point was checked
against the code and accepted; none are disputed. Committed as
`[Spec 2041] Specification with second multi-agent review`.

## Codex (REQUEST_CHANGES)

1. **R6's "same assertions" contradicts retiring `tower.html`.** Accepted. R6 now requires the
   same behaviour to be covered, and names the behaviours: #430, #234, #1599, #1914, #1658, the
   peers panel, and API URL resolution. The Playwright files carry over; the tests that regex the
   page's source are re-expressed as component or page tests.
2. **Setup destination cleanup.** Accepted. The destination must not exist (an empty directory is
   refused too), so the command only removes what it created. The derived name must be a single
   safe path component and resolve inside `workspacesDir`.
3. **Contracts not concrete.** Accepted at spec level. The fields of the Site Manager state
   (including the enum `starting | running | not-ready | stopped | off | failed`), of `/api/site`
   and of the address-book slot are named. An unreadable metric is `null` with a reason. Agents
   are the live ones. The plan fixes the exact JSON.
4. **Removal assumes a stop left nothing.** Accepted. "Running" is defined as a live terminal, a
   terminal-session row, or a process Tower started; anything left after a stop is refused as
   running and listed.
5. **Accessibility.** Accepted. R5 requires keyboard tab-list navigation, a keyboard-movable
   labelled divider, a labelled pane switch, focus into the selected content, and live-region
   announcement of Site Manager state. Test 21c covers them.

## Claude (REQUEST_CHANGES)

1. **Embedded iframes and the per-origin connection limit.** Confirmed in `useSSE.ts` (one stream
   per document; HTTP/1.1 allows six connections per origin; `document.hidden` follows the browser
   tab). Only the active workspace tab is now live: switching reloads its dashboard, and its
   terminals replay. Success criterion and test 21b: eight tabs open, and Home, its poll and the
   Site Manager terminal keep working.
2. **R6 wording.** Same as codex 1.
3. **Mailbox NULL in the wrong direction.** Confirmed: the drain, counts, supersede and dismiss
   queries are all `workspace_path = ?`. Every mailbox path must now match machine scope
   explicitly, and accepted mail is delivered or visibly held, never held forever. A risk row was
   added, and test 12 now checks each path, including busy-then-drain.
4. **"Waiting for an answer" is launch-scoped and can fire on a slow boot.** Accepted. The state is
   stated to be launch-scoped (a later re-prompt is covered by held-mail notices). The grace period
   is set from measured cold-boot times, and test 4a includes a slow-boot stub that must not
   notify.
5. **Terminology overlap with Spec 1595's "Waiting on input".** Accepted: renamed *not ready*.
6. **`SplitPane` persistence is new work.** Noted in Current State.
7. **Name `getKnownWorkspacePaths` too.** Done.
