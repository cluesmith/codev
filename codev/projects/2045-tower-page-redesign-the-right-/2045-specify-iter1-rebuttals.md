# Spec 2045 — iteration 1 rebuttal

Both reviewers asked for changes. Every point was taken; none is disputed. Changes are in commit
`328200d0e` ("[Spec 2045] Specification with multi-agent review").

## Codex (REQUEST_CHANGES)

1. **Failure behaviour of the two reads** — taken. New R13a: a failing first read shows the reason,
   never an empty site; a later failure keeps the last data marked "as read at …" with the reason;
   one workspace failing inside a read carries its reason on its own row or line while the others
   render; an unreachable Tower is said once. Test scenario 3d and the unit-test list cover it.
2. **Workspace-scoped decision identity** — taken. R2 "Identity": an item is (workspace, id);
   expansion is keyed by the pair and draft state is kept per workspace. Scenario 3a: two
   workspaces each with `main-1`.
3. **Held drafts vs. items leaving the list** — taken. R3: a draft whose item left or stopped being
   writable is held at the top of the Decisions list, naming workspace and item, read-only, with
   Discard; the list stays on screen while it holds one. Scenario 3b.
4. **Complete ordering** — taken. R2 "Order": oldest instant first; no-instant items after dated
   ones; ties and no-instant items by workspace name, then position in file, last first (the file
   is newest first). Scenario 3c.
5. **Malformed files** — taken. R2 now defines each case: unreadable file / invalid path (no items,
   one line with the reason); file-level problems `open-missing`, `open-multiple`,
   `ruled-multiple` (one line in the tab's words, plus whatever items parse); item-level problems
   (listed; the expanded card shows the problem and is read-only, as in the tab). The edge-case
   list matches.
6. **Icons on rows with no terminal** — taken. R9: the "no architect" row, an architect not
   running, an exited agent keep both icons; Dashboard opens the workspace's dashboard without a
   tab and is named so; IDE opens the workspace (or the builder's worktree).

## Claude (REQUEST_CHANGES)

1. **Cached parse vs. date-less stamps** — taken. R13 "Caching": keyed by full-resolution mtime,
   size and inode; a file holding a date-less stamp is re-parsed on every read, as the tab's route
   does; an edit leaving all three keys unchanged is missed until the next edit (accepted, said).
2. **R12 counts every known workspace, the list only running ones** — taken. The list stays
   running-only (the issue's definition; a stopped workspace's hub is not there to act on a
   ruling), stated in R2, and a stopped workspace's row carries "N decisions" from the R12 count so
   the page is never silent about them (R7). The R12 work inside `/api/site` is included in the
   measured budget (R13).
3. **Reconciliation needs the full document; per-workspace drafts; where held drafts go** — taken.
   The decisions read now serves every item under `## Open`, ruled ones included, so the shared
   draft handling words a held draft as the tab does; the list shows the unruled ones. Drafts: one
   store per workspace. Held drafts: top of the Decisions list (Codex 3).
4. **Unnamed activity field; odd ordering** — taken. R8a: a workspace's activity time is *now*
   while any agent is working, else the newest `agentState.since` of its agents (`lastDataAt` for
   an agent with no served state). R5's "idle 2 d" reads the same field. Told to the architect.
5. **R10 anchor and timing** — taken. The shared card carries a stable anchor from its item id;
   the item target survives the tab's immediate removal of `tab` from the URL until the first
   document arrives; unknown id → tab alone; a failed first read keeps the target.
6. **Amend Spec 2041 by name** — taken. R16 names the 2041 rule it amends (pane only) and points to
   `afx manager stop|restart`, whose behaviour is unchanged.
7. **Cost claim** — taken. R13 states the budget as measured in a test at 50 known / 15 running,
   not as a syscall count.
8. **`formatAge` word form beside, not instead** — taken (Constraints).
9. **Security criterion** — taken. New R19a: same renderer and sanitizer, http(s)-only links with no
   opener, images only via the workspace image route, item content never reaches the page's script
   scope or auth helpers; a test proves a `<script>`, an `onerror` and a `javascript:` link inert.
10. **Route names and contract location** — taken. `GET /api/site/agents` → `SiteAgentsReport`,
    `GET /api/site/decisions` → `SiteDecisionsReport`, in `packages/types` beside `SiteStatus`.
11. **New dependencies** — no change requested; the measured-cost escalation stands.
