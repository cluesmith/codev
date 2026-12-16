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
