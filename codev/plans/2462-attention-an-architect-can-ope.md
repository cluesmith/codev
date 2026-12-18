# Plan: Architect-owned Attention follow-ups

**Specification**: [#2462: Architect-owned Attention follow-ups](../specs/2462-attention-an-architect-can-ope.md)

## Executive Summary

Add a distinct stored topic, not a request whose state machine has exceptions. Store its metadata and chronological posts separately from item questions and owner requests. Carry a distinct follow-up collection on the local page payloads, and project only seven named metadata fields into local CLI and peer reads. Use the existing key-gated workspace Attention API and inbox. Reuse Tracking, the shared request thread controls, and request reply and Done routes for the owner.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "durable-followups", "title": "Store and keep follow-up threads and notices"},
    {"id": "attention-commands", "title": "Open, update, read, and end follow-ups over the workspace API and CLI"},
    {"id": "peer-and-tracking", "title": "Show follow-ups in both Tracking views and the bounded machine read"}
  ]
}
```

## Phase Breakdown

### Phase 1: Store and keep follow-up threads and notices

**Dependencies**: None.

#### Objective

A separate v37 store makes follow-ups durable without putting rows in v36 request/item tables, while preserving follow-up history through stop, restart, removal and workspace transfer.

#### Files to Create / Modify

- `packages/types/src/{api,index,attention-history,workspace-import}.ts`: metadata, namespace, posts, history and optional archive fields.
- `packages/codev/src/agent-farm/db/{schema,migrations,types,canonicalize-workspace-paths,attention-log}.ts`, new `db/attention-followups.ts`.
- `packages/codev/src/agent-farm/servers/{attention-history,workspace-removal,workspace-import}.ts`, `lib/workspace-export/{attention,rows}.ts`, `lib/workspace-import/{validate,validate-attention}.ts`, `commands/{attention-history,workspace-export,workspace-import}.ts` under the same agent-farm tree.
- New `packages/codev/src/agent-farm/__tests__/attention-followups.test.ts`; extend `spec-2303-{migration,move,removal,history}.test.ts` where those fixtures exercise the changed contract.

#### Deliverables

- [ ] Fresh DB and v36 migration create the same follow-up tables, keyed by canonical workspace and id, with an index for active due work that is still unclaimed. Provide separate active metadata-only and local full-thread readers. Record open (optionally with initial news), append news/reply, Done and due claim using immediate transactions. Generate eight lowercase hex digits with bounded collision retries; no id is reused while its record is retained.
- [ ] Each news write is a distinct, ordered post, not a replacement or an answer to a fabricated question. Owner reply has a press key for idempotency. Read history with original kind/outcome semantics for items/requests, adding `type: 'followup'`, `kind: null`, `word: null` and the stored follow-up metadata/posts.
- [ ] Due claim and inbox insert share the transaction; if insert throws, the claim rolls back. Select only unended, due and unclaimed rows, with caller-supplied eligible-workspace/opener predicate to use in phase 2. Check Done inside the write transaction. Owner Done and its one inbox insert also commit together; the opener's Done needs no notice.
- [ ] Move to the existing unreachable history key on workspace removal; preserve removal outcome for active entries. Export/import the optional follow-up section inside Attention history with no inbox/press IDs, preserving posted, ended and claimed state; include strict archive validation, align the archive compatibility convention, and do not hand a nonempty follow-up section to an importer that would silently discard it. Canonicalization includes both tables.

#### Acceptance Criteria

- [ ] Both migration paths produce the same v37 store; v36 readers neither see nor modify follow-up rows. Older builds can still read ordinary preexisting items, requests and inbox rows.
- [ ] An empty or populated thread is addressable; two identical news posts can both be stored. Subsequent writes cannot cross workspace, opener, or Done boundaries. Existing history still reads unchanged.
- [ ] Due once after reopening a scratch database, including reopen before and after enqueue; undated and previously ended threads never send. A failed enqueue can be retried without duplication. Removed keys and imported copies before cutover are not eligible.
- [ ] Storage and history build and tests pass before Porch completion.

#### Test Plan

Use `better-sqlite3` memory DB and temp files with explicit clock values. Name tests for v36 migration and isolation, append twice, file-backed restart claim, rollback on enqueue failure, Done wins, absent and ineligible opener, workspace removal retention, and archive round-trip with pending and claimed reminders. See the Spec 2303 scratch archive fixtures; no tests need a running real Tower.

### Phase 2: Open, update, read, and end follow-ups over the workspace API and CLI

**Dependencies**: Phase 1.

#### Objective

Make a follow-up usable from the architect’s terminal and the owner’s existing API, including real Tower scheduling and the local full-thread payloads the two page views need.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/{cli.ts,commands/attention.ts,servers/tower-routes.ts,servers/tower-server.ts,servers/machine-decisions.ts}`.
- `packages/codev/src/agent-farm/servers/decisions/{routes,thread,lint}.ts`, plus the existing route validation helpers those handlers use; new `servers/attention/followup-due.ts`.
- `packages/{types/src/{api,index,machine-reads}.ts,sdk/src/tower-client.ts}`.
- `packages/codev/src/agent-farm/__tests__/{attention-cli,decisions-requests,machine-decisions}.test.ts`, new `attention-followup-routes.test.ts`, and `packages/sdk/src/__tests__/tower-client.decisions.test.ts`.

#### Deliverables

- [ ] Add `afx attention follow` and `afx attention done`; adapt `answer <id> [number] [answer]` to require the existing number and text/file forms for items and requests, and precisely `answer <followup-id> --file` for follow-ups. Detect terminal roles before sending; validate the architect registration and ownership at Tower's write boundary. Validate exact UTC/offset due syntax, real civil dates and bounded plain text on the server.
- [ ] Add key-gated workspace `POST …/api/decisions/followups` (open) and `POST …/api/decisions/followups/done` (architect Done). Branch on the namespace in existing `POST …/api/decisions/answer` and `GET …/api/decisions/thread` before attempting to read the decisions file. Retain current item/request errors and behavior. Reuse `POST …/api/decisions/requests` for owner replies (branch on the reserved prefix before request lookup or reply insertion) and `POST …/api/decisions/requests/done` for owner Done; Track does not accept follow-up ids. Mark an item claiming the reserved prefix inert in the item read/ask paths and report it in lint.
- [ ] Workspace `GET …/api/decisions/requests` carries a separate active `followups` collection with posts. Use that same collection in `GET /api/machine/decisions` (the local dashboard report), never putting it into request open/tracked buckets. CLI `requests`, `tracked`, `show` use these workspace-scoped reads and the kept log fallback.
- [ ] Tower starts a due sweep after reconcile and stops it on shutdown, with an immediate pass plus a seconds-scale interval. The query only asks for currently due, unclaimed records, not all threads. Exclude stopped workspaces, imported copies before cutover and unregistered openers at enqueue. Asset/delivery changes are not required: save scoped inbox entries via existing inbox-first functions, then offer them to the current drainer; no PTY direct write. Owner Done does not depend on a live architect terminal and sends only once to the stored address. Do not wire follow-ups into the Attention comparer or unconditional request Manager notices.

#### Acceptance Criteria

- [ ] Real command grammar and local SDK route mapping work, including architect-only checks for builder, Manager and plain shell and ownership checks for sibling architects.
- [ ] Reply reaches the stored opener, duplicate press does not send twice, Done from either side persists and refuses later posts. An unregistered opener causes owner reply to be refused but does not prevent owner Done, and `attention show` still works after Done. Reserved prefix cannot be used to borrow a thread. The two local page payloads have distinct follow-ups and untouched existing request buckets. No follow-up produces an owner count or Manager line.
- [ ] Due sweep uses the registered recipient, not an arbitrary default; test paused, offline and resumed dispatch plus restart in phase 1. Build and tests pass.

#### Test Plan

Synthetic names and `detectSender` environments plus an SDK capture exercise CLI arity/read paths and all role refusals without launching a harness. In existing decisions route tests use a fake workspace with no decisions file and an in-memory inbox to verify the complete path; assert no Manager writes. Use a stand-in clock and real SQLite store in due tests, injecting workspace and registration state; check that the scheduler stops when the trial Tower shuts down.

### Phase 3: Show follow-ups in both Tracking views and the bounded machine read

**Dependencies**: Phase 2.

#### Objective

Ship the existing Attention page interaction on both surfaces and the precise metadata-only local CLI/peer reader, with operator documentation and browser evidence.

#### Files to Create / Modify

- `packages/types/src/{peer-reads,index}.ts`, `packages/codev/src/agent-farm/peer/reads.ts`, `packages/codev/src/agent-farm/servers/{tower-routes,tower-tunnel}.ts`, `packages/codev/src/agent-farm/commands/{machine,machine-render}.ts` and `packages/codev/src/agent-farm/__tests__/{helpers/peer-read-fixtures,peer-reads}.ts` (the latter is `peer-reads.test.ts`).
- `packages/workspace-views/src/{index,host,hooks/useDecisions,components/decisions/itemId}.ts`, `packages/workspace-views/src/components/{DecisionsView,decisions/RequestCard,decisions/Thread}.tsx`. Adjust existing Tracking/card styles in the shared view and `apps/web/src/machine/machine.css`; no independent follow-up list or form.
- `apps/web/src/{machine/DecisionsPanel.tsx,machine/decisionsList.ts,machine/reportShapes.ts,lib/decisionsHost.ts,lib/api.ts}`; extend `apps/web/__tests__/machine/DecisionsPanel.test.tsx` and `packages/workspace-views/src/__tests__/DecisionsView.requests.test.tsx`.
- `packages/codev/{playwright.config.ts,playwright.decisions.config.ts}` and new `packages/codev/src/agent-farm/__tests__/e2e/spec-2462-followups.test.ts` using the stand-in in `requests-suite.ts`.
- Mirrored framework files and shipped skill hashes named below.

#### Deliverables

- [ ] Build peer projection from active summaries, not from thread payloads. Validate exactly the allowed metadata fields with bounded strings, optional collection for mixed versions, and no request fields or content. Add a distinct id-keyed inner cursor type to `decisions` paging after existing items; handle deletion of the cursor entry, strip follow-ups from an emptied workspace shell, join continued pages without duplicates, and preserve existing item restart rules. A cursor already inside follow-ups does not restart items or set the workspace’s `restarted` flag on a file change. Keep a distinct `PeerDecisionFollowup` metadata type from the local `DecisionFollowup` with posts. Local `afx machine attention` uses the same projection and layers current requests/codes on top, unchanged. The plain reader labels the architect and follow-up.
- [ ] Feed the local UI payloads into the existing Tracking groups of both pages, even when there are no tracked requests. Add an explicit follow-up variant of `RequestCard` so it uses the stored title instead of deriving one from the first post. Pass an explicit follow-up mode to `Thread` so the shared chronology and reply control render without any `QuestionState` or `PendingWord`. Reuse existing typography and preserve collapse/polling state, and use the existing clock pattern so due becomes overdue without reloading. Keep owner replies and architect news visually ordered, with no waiting label, word line, item kind or Track control. Wrap headings and obligations within the card at small widths.
- [ ] Mirror documentation; regenerate the skill hash from the branch. Collect pictures of the real browser Tracking lists under `codev/reviews/2462-attention-an-architect-can-ope/` with phone shown first.

#### Acceptance Criteria

- [ ] Peer pages remain within the wire cap even when one workspace spans pages in both items and follow-ups; exact seven-field entries survive read/reassembly without thread text. Existing local requests still include QA; old peers still have no request data, and no field means follow-ups are unsupported by an older Tower.
- [ ] Existing Playwright Decisions suites cover both lists with one tracked request and two follow-ups (one overdue), phone then desktop with no sideways scroll; reply, latest news and Done update the same card. Assert open, waiting and responding counts unchanged. Build, focused tests and Porch checks pass before opening one PR.
- [ ] Run the dashboard workflow exactly once on the gate head and link it with the screenshots. Before stopping at the human gate, no trial process remains running.

#### Test Plan

Extend `packages/codev/src/agent-farm/__tests__/peer-reads.test.ts` with bounded mixed-entry pages, cursor deletion, reassembly and old payloads; compare exact local and remote machine JSON using a thread-only sentinel. Use shared view and web unit fixtures for Tracking visibility and accessible controls. Run the Decisions Playwright config targeting #2462 with a scratch Tower in a unique non-4100 port, both isolated storage variables, empty usage home, Manager off, stand-in harness only, no IDE. Use the locally cached Chromium. Capture both surface/viewport states and verify DevTools-equivalent width by `scrollWidth <= clientWidth` on the tested scroller. After human PR approval, use the same isolated build/browser flow on the exact PR head and commit the verification observation in the thread before Porch's verify completion.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Old release or export confuses stored follow-ups with requests | Low | High | Additive schema with separate tables; compatibility tests and explicit gate report. |
| Widened read exposes thread or spends an unbounded peer page | Medium | High | Direct metadata projection; per-entry paging and destructive cursor-mutation tests. |
| Due/Done race or restart causes a lost/duplicate reminder | Medium | High | One transaction per due or Done notice; mounted only after reconcile; indexed candidates and real reopen test. |
| Shared views render duplicate controls, move a card, or count it as a request | Medium | High | Distinct active list passed through existing groups; verify phone first, baseline counts and control reuse on both real pages. |
| Trial uses the live state or downloads dependencies | Low | High | Isolated Tower, checked scratch dirs and port, no IDE/real harness, cached dependencies and browser. Follow the architect’s standing trial and load limits. |

## Documentation Updates

Mirror `resources/decision-protocol.md`, `roles/architect.md`, `resources/commands/agent-farm.md` in `codev/` and `codev-skeleton/`; mirror both `.codex/skills/afx/SKILL.md` and `.claude/skills/afx/SKILL.md` at the repo root and in the skeleton. Regenerate the tracked shipped skill hashes with `pnpm generate-skill-hashes` in `packages/codev`. Record behavior and lessons in the cold arch and lessons files at review if new reference material merits it.

No package or lockfile edits: the normal build compiles types/SDK and bundles the existing app and workspace views, and the existing dashboard-e2e Decisions job includes the new test. Prepare dependencies offline from the local store before the first check; no installs that fetch, no Homebrew or Playwright downloads. If needed, use matching already-built native modules from the checkout rather than building tooling from the network. State any unavailable prerequisite as a blocker. This change does not add platform-specific behavior. The gate note includes the local dashboard thread path and one before/after block for local/peer reads, schema v36 → v37 and v36 downgrade behavior.
