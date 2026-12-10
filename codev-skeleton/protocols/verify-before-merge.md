## Verify, before the merge

The `pr` gate's approval does not mean "merge now". After it, `porch next` moves the project to
`verify` and hands its task; the merge comes after verify, from porch's merge task.

- **Every time, asked or not, show the PR's head running.** Run whatever shows this change
  working: `afx dev` on your worktree, or an install of the head. Write what you ran and what you
  saw in your thread, committed on the PR branch, before `porch done`. Porch cannot check that
  this happened; the protocol requires it, and the entry rides the PR to the default branch.
- **The human's own verify is asked only when the architect asks for it.** The architect sends
  you the ask with a reason, and you record it with `porch verify <id> --ask "<reason>"`, which
  commits and pushes it on the PR branch. That is accepted at any phase until verify's outcome
  is written. `porch status` shows one verify line: `verify: asked — <reason>`, or
  `verify: not asked (recorded as skipped when verify completes)`.
- **Asked:** `porch done` in `verify` requests `verify-approval`. Stop and wait. When the
  architect relays the human's answer, run
  `porch approve <id> verify-approval --a-human-explicitly-approved-this`, or, on the human's
  word, `porch verify <id> --skip "<reason>"`.
- **Not asked:** `porch done` in `verify` requests no gate. It writes `phase: verified` and
  `verify_skip_reason: not requested` in one commit and pushes it. No approval is recorded,
  because none was given.
- Either way, `porch next` then hands the merge task (*Merge last*).
