# aspir-2269 thread: Attention page requests to a workspace's main architect

## Specify (2026-12-14)

- Read the question path end to end: `servers/decisions/thread.ts`, `routes.ts`,
  `db/attention-thread.ts`, `commands/attention.ts`, the views (`DecisionsView`, `AskForm`,
  `Thread`), the landing page's `DecisionsPanel`, and `docs/workspace-views.md`.
- Merged origin/main (the hide-by-type conversation view PR) before writing: clean.
- Design, as written in the spec:
  - A request is a thread in `attention_thread` under a Tower-made id `request.<8 hex>`. The dot
    cannot be in an architect name, so it cannot collide with a `<architect>-<n>` item id. The id is
    random, so the Windows path canonicalization can never merge two requests.
  - The owner's words are questions on it (recordQuestion, inbox, render gate), addressed to
    `main`. The architect answers with the existing `afx attention answer`.
  - Done is a row in a new insert-only table, `attention_request_done` (migration v32 in merge
    order), not a new kind in `attention_thread`: widening that CHECK is a table rebuild, and older
    readers would misread a `done` row.
  - The owner's side has its own routes (`GET/POST api/decisions/requests`, `…/requests/done`),
    answering the open requests rather than the file's document, so a workspace without a
    decisions file can take requests.
- Where the code disagrees with the issue (in the spec): there is no secret check, only the note.
  A workspace with no decisions file has no Attention tab. The reply uses a new route, not `ask`.
  The counts that are about one workspace add requests only where its Attention view exists. And
  #2248's superseding means `main` asks back inside its answer.
