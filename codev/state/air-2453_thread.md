# AIR #2453 — Quota watch

Porch handed out the implement phase. The live issue has no Baked Decisions section; #2452 is already on the branch base.

Paused before implementation: peer listing supplies the coordinator Tower id and slug, not a destination workspace (`packages/types/src/peer-wire.ts`). Existing peer front doors are per workspace; the wire requires that workspace, and `peer/sender.ts` refuses a remote Machine Manager. The receiving Tower's normal mail grant still applies: Spec 2402's default lets the coordinator send to the other Tower, not the reverse. Picking a workspace or granting new prompt access would be a decision beyond this AIR issue.

Notified the architect (inbox id `62756c1b-f884-435b-85cc-91643488078d`): an explicitly chosen workspace and standard grants could keep this in AIR; a Tower-wide front door or new admission rule should be specified in ASPIR/SPIR. Also asked what to do with readings whose `accountKey` is null (including Gemini). No code or tests changed; no phase advanced.

The architect kept AIR and clarified that one machine-configured address replaces coordinator discovery. The existing peer sender already carries a null sender; the ordinary grant, durability, and render-gate paths stand. Tower's unattributed queued mail is visible in the machine inbox without being made to look like a message written by the Machine Manager.

Implemented the shared-reader background floor and completion observations, alarm batching, and refusal reports. No database step: the deduplication history is scoped to the Tower process, so its first reading after a restart can report again; already enqueued messages are durable. An unknown account is tracked per harness, never as a known account; two unknown accounts on one harness share their lines. Re-arming needs evidence of a reset, not just a usage dip or an adjusted reset forecast.

Installed dependencies entirely offline, using the existing build of the matching SQLite binding. Six focused quota and route suites passed (554 tests); no provider or sign-in was used. Added checks that a queued Tower alarm appears only in the machine outbox.

Ran the built Tower on an isolated loopback port with a scratch HOME, database and socket directory, Machine Manager off and test harness probes disabled. A made-up Codex rollout at 92% through the ordinary quota read yielded one held machine inbox message containing the three alarm lines and the derived key (not the fixture account id). A repeat read did not duplicate it. The trial Tower stopped cleanly; no provider, IDE, or live agent was involved. The three focused alarm and inbox suites passed (101 tests).

Porch's first full run built successfully; 35 tests in 9 unchanged files failed on PTY/shellper startup (posix_spawnp or a consequence). The machine was running other full suites concurrently. All 9 files then passed together on a targeted rerun (236 passed, 3 skipped); direct and detached stand-in shell PTY probes also passed. Waiting for one-minute load below 10 before the unmodified Porch retry. The architect explicitly permitted the existing suite's bundled Codex --version startup probe only (isolated HOME, no sign-in and no provider calls).

Porch retried on a quieter machine and passed build and the full unit check without exclusions beyond the normal protocol. Advanced to PR. The PR body names the initial PTY failures and isolated rerun; no code in those nine files was touched.

PR #2465 opened and recorded with Porch. Codex requested a fix for late refusals of peer mail that had been queued before a Tower restart. The watch now re-attaches to still-held quota outbox rows at boot before the outbox resumes. A private scope in the existing row marks them without changing the wire sender, grants or schema; the API rejects attempts to claim that scope. Added a restart/refusal case and routing checks; focused checks are running. Claude's review is still in flight.

Both first-pass reviews requested changes. Resolved the queued-refusal gap with the private outbox scope and boot reattachment, kept ordinary unattributed sends out of the machine outbox, added tests for live-harness selection and local/registry routing, made observer faults non-fatal for readers, and requeued only pre-enqueue errors. The type check and five focused suites passed on the follow-up (617 tests). Running both configured reviewers again on a committed, pushed head with no edits during review.
