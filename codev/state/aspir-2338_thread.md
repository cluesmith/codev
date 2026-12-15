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

- Spec draft committed (4f4d0b90e); its review (codex, claude) started.
- 11:41 UTC, the architect, in words, on the five choices sent at 11:3x: all stand. The route and its
  four reasons go in the PR; no migration; lines after kept topics; our own suggestion list. Two asks:
  - Judge the suggestion drop-down at 390 px: it must not read as a second copy of the narrowing rows,
    nor cover them. If it does, send the architect a picture and a proposal before the gate; the
    architect decides then. Do not build it differently now.
  - VS Code keeps Closed: it follows from what the host offers (History members present → History;
    absent → Closed), never both in one host. Say so in the PR.

- Spec review: both REQUEST_CHANGES; every point taken (answers in
  `codev/projects/2338-…/2338-specify-iter1-rebuttals.md`). Spec revised, 877b77a5c.

## 2026-12-15 — Plan

- Plan written (8f92340c1): four phases, `history_read`, `history_route`, `history_group`,
  `history_browser_docs`. Both reviews COMMENT; all points taken (answers in `2338-plan-iter1-rebuttals.md`).
  The big one: History draws the open `DecisionCard` / `RequestCard` with no actions, not a copy of them.
- Porch moved to Implement and offered a context refresh at `enter:implement`.

Next step: the context refresh, then Phase 1 (`history_read`): `AF/servers/decisions/history.ts`,
`assignClosingLines` out of `takeClosingLines` (returning places), `ruledBlocks`, the types in
`packages/types/src/api.ts`, and `T/spec-2338-history-read.test.ts`. Commit, `porch done 2338`.
