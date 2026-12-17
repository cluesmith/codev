# Spec 2402, review iteration 1: answers to the reviews

## Codex (REQUEST_CHANGES)

1. **The dashboard browser suite was not dispatched.** Agreed that it has to run and pass before
   the gate. It was not yet dispatched on purpose. The plan, and the architect, put it on the gate
   head: after the PR consultation, so that it runs on the code that goes to the gate, once. The PR
   body said "dispatched on the gate head; the run is linked below once it exists". That was a
   plan, not a claim that it had run. This round changed code (below), so the head is now final
   for this round, and `dashboard-e2e.yml` is dispatched on it before this rebuttal is signalled.
   The run is linked in the PR body and the review, and its result is reported before the gate.

## Claude (APPROVE), the minor points

1. **`afx peer log` failed outright when its second call, for the sentence, failed.** Agreed;
   fixed (b881f8f4b). After the log is read, any failure of the coordinator call other than an
   older Tower's missing route is now a warning in the sentence's place, naming
   `afx peer coordinator`, and the log is still shown. A test covers a 500, a Tower that stopped
   answering, and an older Tower (no warning). It was watched failing against the old code.
2. **`coordinator` is typed required but documented as absent from an older Tower.** Not changed.
   It follows the convention of its neighbours in the same file (`mayRead`, `asCoordinator`):
   required in the type a current Tower sends, documented as absent from an older one, and read
   defensively by every consumer (`?? null`, `sentenceFirst(undefined)`). Making only these three
   optional would leave the file with two conventions. Changing all of them is outside this work.
3. **A revoke on the default that names only a grant stored under an older registration** turns
   the default into stored rows (`connecting` → `this-machine`), with what the role may do
   unchanged. Kept as it is, and now pinned by a test in `spec-2402-routes.test.ts`. It follows
   the spec's revoke row word for word: on the default the bundle is stored first, and `grant` is
   recorded while anything is left. It is also an act a person took at this machine, which "as set
   at this machine" describes truly.
4. **`afx peer on` on a fresh Tower prints "Remote messaging was already on".** That is what the
   spec asks: turning on a switch that already reads on changes nothing and writes nothing. The
   command reference and the `afx` skill now say an untouched switch reads on. No change.
5. **The follow-ups** (Spec 1967's switch-off wording on three surfaces, the live service's
   `Sec-Fetch-Site`, the Attention claim checked by reading the diff) stay in the review's
   Follow-up Items and the PR's "Not checked".
