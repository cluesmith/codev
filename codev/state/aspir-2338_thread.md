# aspir-2338 — Attention page: a History group

Issue #2338. ASPIR, strict. Builder thread: decisions, blockers, and the exact next step, kept current
because the machine may restart at any time.

## 2026-12-15 — Specify

- Read: issue #2338, the architect's brief (two messages, 11:32 UTC), Spec/plan/review 2303 (the kept log),
  `DecisionsView.tsx` and `components/decisions/`, the dashboard and VS Code hosts, the decisions routes
  and `attention-history.ts`.
- The Closed list is the `<details>` with summary "Closed" in `packages/workspace-views/src/components/DecisionsView.tsx`.
  It renders the file's `## Ruled` markdown. Only the workspace's own Attention page has it; the
  machine-wide panel drops `ruledMarkdown`.
- The machine route `GET /api/machine/attention-history` is refused over the tunnel and reaches every
  workspace, removed ones too. The page instead gets a route under its own workspace's decisions API.
- The workspace page shows open items as full cards; the chevron rows are the machine-wide panel's. The
  issue asks for History rows with a chevron that open to the card, so History borrows that row shape.
- No migration: History reads the 2303 tables and the decisions file, and stores nothing.

Next step: commit the spec draft, `porch done 2338`, then run the consultations porch hands out.
