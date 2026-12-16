# aspir-2388 thread

## 2026-12-16 — Specify

Brief from the architect: the owner chose the clickable coordinator question, knowing it reverses
Spec 2125's tunnel refusal for this one answer. Security change; the threat model is the part read
hardest. If the page's press cannot be told from an agent's request any better than today's flag,
say so in the spec and stop for the architect's read before building.

What I read: `POST /api/peer/coordinator` (tunnel refusal, `requireHuman`, the registration binding),
`isOverTunnel` (a header test, used only to refuse; a local process can set the header), every
other tunnel refusal, the Attention tab (Machine view, `api/machine/decisions`), and the rulings
route, which takes no person marker at all.

Finding, written into the spec's threat model: the page's press can carry the same
`humanApproved: true` the CLI's flag sends, and the code can refuse what lacks it, but nothing in the
code tells a person's press from a process running as the owner that sends the same body, or that
drives the owner's browser. So the press is exactly as strong as today's flag (more than the rulings,
which have nothing). Doing better needs something outside this issue (a cloud-signed per-request
statement, or WebAuthn). Told the architect; building waits for the read.

Design in the spec: the question rides on this Tower's own `GET /api/machine/decisions` as
`coordinatorQuestion` (never in a peer's read), the Attention panel draws it, the answer goes to the
existing route with the tunnel refusal lifted for it alone, plus two small guards against another
site (JSON-only body, `Sec-Fetch-Site` must be `same-origin` when present).

Sequencing: #2376 (PR #2387) and PR #2379 are still open; implementation takes main after they merge.

## Plan (16 Dec)

The architect read the threat model: build as specified. Their decision is that the press is as
protected as today's command (a marker plus a rule agents follow), and stronger proofs stay out.
They added two things, both now in the spec:
- a record of which way each answer came (`command`, `page`, `cloud`), kept with the answer and
  printed in `afx peer coordinator` and `afx peer log`;
- the gate report leads with the two new exposures.

The spec's review (codex, claude) asked for changes; all were taken (rebuttal file in the project folder).

Plan: five phases, one commit each.
1. Storage: migration v36, the `via` column and the answers' history.
2. The route: tunnel opened for this answer only, the JSON and cross-site checks, the record, and
   the CLI lines.
3. The report: `coordinatorQuestion` on this Tower's own Attention read.
4. The page: the question, the confirming press, the count, the Overview line, the Peers note.
5. The trial-Tower path end to end with pictures, and the docs in both trees.

Phase 4 waits on `main` taking PR #2387 and PR #2379; both still open as of the plan.

## Implement, Phase 1: storage (16 Dec)

The plan's reviewed version reached the branch inside porch's phase-transition commit:
- `git add` refused the git-ignored review transcripts, so my own commit never ran;
- porch then committed the files I had staged with `status.yaml`.

Content is all there; only the commit message is porch's.

Phase 1:
- migration v36 adds `peer_settings.coordinator_answer_via` (NULL for an answer from before) and the
  `peer_coordinator_answers` history, in one transaction;
- the store writes the standing answer and its history line together, and refuses a way outside
  `command`/`page`/`cloud`;
- the history is pruned with the record, and the standing answer is kept;
- the route still records `command` everywhere; Phase 2 derives the real way.

The worktree had no `node_modules`: `pnpm install --frozen-lockfile --offline` (local store only,
nothing downloaded), then the codev package's workspace dependencies built.
