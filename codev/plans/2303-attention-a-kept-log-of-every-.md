# Plan: Attention: a kept log of every decision and request, and a command to read it

**Specification**: [codev/specs/2303-attention-a-kept-log-of-every-.md](../specs/2303-attention-a-kept-log-of-every-.md)

## Executive Summary

Spec Approach 1: an entry for each stay of an item on the open list, with its texts and rulings as rows that
never change, recorded where Tower already reads the decisions file.

1. The tables, and the one function that brings them up to date with a list (Phase 1).
2. That function is called from the reads and the ruling route Tower already has (Phase 2).
3. One route and two commands read it back (Phase 3).
4. `afx workspace remove` keeps it (Phase 4), and `afx workspace export` and `import` carry it (Phase 5).
5. The documents, and the acceptance path on a running Tower (Phase 6).

Nothing here needs #2294, #2295, #2296 or #2299. No page, shared view or VS Code file changes.

`AF` below is `packages/codev/src/agent-farm`, and `T` is `AF/__tests__`.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "log_store", "title": "The log's tables, and the one function that fills them"},
    {"id": "capture", "title": "Tower records where it already reads, and at the ruling"},
    {"id": "history_command", "title": "afx attention history, and show for a closed item"},
    {"id": "removal_keeps", "title": "Removing a workspace keeps its log"},
    {"id": "move_carries", "title": "Export and import carry the log"},
    {"id": "docs_proof", "title": "The documents, and the whole path shown running"}
  ]
}
```

## Decisions made here

Each settles something the spec leaves to the plan. The reviewers should look at these first.

| # | Decision | Why |
|---|---|---|
| D1 | The recorder is handed the file's text and a version, and works out the list itself only when it is about to store one | The shared cache drops the parts the log needs (offsets, `## Ruled`). Changing what its `parse` returns would break #2296's tests, which count calls to it. The cost is one more parse for each changed file, and none for an unchanged one |
| D2 | The cache keeps the text it last parsed, beside its parse | The list is stored at the second read, when the cache no longer reads the file. Some 100 KB for each running workspace |
| D3 | The "same for a second" rule is one small in-memory record for each workspace, shared by the cache, the tab's route and the ruling route | One rule in one place. After a ruling it holds the version just written, so a read that started before the ruling cannot undo it |
| D9 | A file's version is the `version` that `parseDecisions` already gives it: the SHA-256 of its content. "No file" is a fixed word that is no hash | Every caller has it from the one parser, so the cache, the routes and a ruling cannot disagree. The cache's own key (time, size, inode) is not it, and never reaches the recorder |
| D4 | The recorder reaches the routes as an optional member of `ThreadReader` | That is what every decisions route is already handed. Optional, so the tests of the branches in flight still compile and pass; the e2e test proves Tower provides it |
| D5 | Rulings typed in backticks count as the word | An owner typing by hand may write `` `fix` ``, as the option is written |
| D6 | An open item in a removed workspace is not updated: "workspace removed" is worked out from the removal's own row | Fewer writes, and it cannot disagree with it |
| D7 | The workspace's name in the log is its explicit address name, else its directory's name | Whatever is printed can be typed back to `--workspace` |
| D8 | The new route has refusal codes of its own, not new members of `DecisionsRefusalCode` | That type is exported to pages that embed the views, and one of them may map every code |

## The tables

One migration, v33, in one transaction; the same text in the base schema. If another branch takes v33 first, this
one takes the next number, and the migration's test starts from the version before it. Times are epoch ms.

| Table | Columns |
|---|---|
| `attention_item` | `id` (key), `workspace_path`, `item_id`, `first_seen_at`, `left_at` (null while open), `closing_line` (null when there was none) |
| `attention_item_text` | `id`, `item` (an `attention_item.id`), `at`, `digest` (SHA-256 of the text), `kind`, `title`, `text` |
| `attention_item_ruling` | `id`, `item`, `at`, `route` (`tab` or `file`), `word` (null when none), `text`, `lifted_at` (null while it stands) |
| `attention_removed_workspace` | `id` (a UUID), `workspace_path`, `name`, `removed_at` |

Rows are only added, but for three columns: `left_at` is set when an item leaves, `closing_line` follows the
file's line, and both are cleared if the item comes back with the same text; `lifted_at` is set once. A removed
workspace's rows, in `attention_item`, `attention_thread` and `attention_request_done`, carry `removed:<id>` in
`workspace_path`.

## Phase Breakdown

### Phase 1: The log's tables, and the one function that fills them

**Dependencies**: None

#### Objective

Given the text of a decisions file, the database holds every item's texts, rulings, times and closing line,
each once.

#### Files to Create / Modify

Create:

- `AF/servers/decisions/logged-list.ts`: the file's text in, what the log keeps of it out. Pure.
- `AF/db/attention-log.ts`: every query on the log's own tables; here, `recordList`.
- `T/spec-2303-logged-list.test.ts`, `T/spec-2303-attention-log.test.ts`, `T/spec-2303-migration.test.ts`.

Modify:

- `AF/db/schema.ts`: `ATTENTION_LOG_SCHEMA` (the four tables above and their indexes), in `GLOBAL_SCHEMA`.
- `AF/db/migrations.ts`: one migration running the same text, as v32 does.
- `AF/db/types.ts`: the rows.
- `AF/db/canonicalize-workspace-paths.ts`: `attention_item` moves with the others; a `removed:` key is not a path
  and is left alone, in every table.
- `T/spec-1658-workspace-path-canonical.test.ts`, and the tests that name the newest migration:
  `spec-2209-migration`, `spec-2225-migration-v31`, `spec-2136-migration-v28`, `spec-2269-migration-v32`,
  `peer-storage-migration`, and any other the suite shows.

#### Deliverables

- [ ] **The migration**: v33, the next free number on `main`. If #2299 or #2296 merges first, it becomes the next.
- [ ] **`loggedList(text)`**: for each item with an id, its `id`, `kind`, `title` (the heading's question), `text`
      (the file's own characters from the heading to the end of the word line; the whole item when it has no
      word line or more than one), `ruling` and `word`; and `## Ruled`'s lines by id, each with its indented
      continuation.
- [ ] **`recordList(db, workspacePath, list, { now, tabRuling })`**, one immediate transaction:
      1. open entries are paired with the list's items by id; where an id is there twice, equal texts first,
         then in order;
      2. a paired item whose text differs gains a text row;
      3. an unpaired item reopens the newest closed entry of its id whose last text is the same, else it is a
         new entry;
      4. a ruling that differs from the one standing lifts that one and, unless empty, is added, with route
         `tab` when it is the item `tabRuling` names, else `file`;
      5. an unpaired open entry has left;
      6. closing lines, for each id with lines in `## Ruled`, over that id's closed entries, newest first. First
         an entry keeps the line it holds if the file still has it. Then one whose line has grown takes the line
         that begins with the one it holds. Then entries with none take the lines left, in the file's order, which
         is newest first. A line is used once, and a line the file no longer has stays on its entry.
- [ ] Calling it twice with the same list changes nothing.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Every row of the spec's Edges table that is about items, ids, texts or closing lines holds.
- [ ] Text is stored character for character: CRLF, emoji, right-to-left text. (It comes from the file's bytes
      decoded as UTF-8, so it never holds a lone surrogate.)
- [ ] Build and tests pass.

#### Test Plan

- `spec-2303-logged-list.test.ts` (pure): four kinds and an unknown one; no word line, two; a comment with no
  word; a word in backticks; a word that is no option; a heading inside a fence; an item with no id; CRLF; a
  `## Ruled` line with a continuation, one with no id, two for one id.
- `spec-2303-attention-log.test.ts`: spec test scenarios 1 and 2, on a temporary database with the real schema;
  two workspaces with one id; a closing line in a later save, then with ` → DONE` added, then gone; a failing
  write part-way leaves nothing.
- `spec-2303-migration.test.ts`: a v32 database gains the tables and keeps its rows; a new one has the same
  tables; run twice.

### Phase 2: Tower records where it already reads, and at the ruling

**Dependencies**: Phase 1

#### Objective

With a page open, or anything else reading, every lasting change to a running workspace's items is in the log
within its next read or two. A ruling made on the page is in it at once.

#### Files to Create / Modify

Create:

- `AF/servers/decisions/recorder.ts`: the settle rule, and what happens when the database refuses.
- `T/spec-2303-recorder.test.ts`, `T/spec-2303-capture.test.ts`.

Modify:

- `AF/servers/decisions/parse-cache.ts`: an optional second constructor argument, called for each read that
  found a file or found there is none (D1, D2).
- `AF/servers/machine-decisions.ts`: Tower's one recorder, given to `towerDecisionsCache` and to
  `towerThreadReader`.
- `AF/servers/decisions/thread.ts`: the optional member on `ThreadReader` (D4).
- `AF/servers/decisions/routes.ts`: `readDocument` reports what it read; `handleDecisionsRule` records after the
  file is written and before it answers.
- `AF/servers/tower-server.ts`: gives the recorder Tower's log, beside `startMailboxDrainer(log)`.

#### Deliverables

- [ ] **`seen(workspacePath, version, text)`**: the same version for a second or more, not yet stored, is stored.
      A different version starts the second again. A stored version costs one map lookup. A missing file is a
      version of its own, with an empty list.
- [ ] **`ruled(workspacePath, version, text, id)`**: stored at once.
- [ ] **A read that says nothing** (cannot be read, outside the workspace, a config that does not load, a stopped
      workspace) never reaches the recorder.
- [ ] **A refusal by the database** never reaches the caller. One line in Tower's log names the workspace and
      the database's reason; the next is written only after one has worked. The version stays unstored, so the
      next read tries again.
- [ ] Nothing of an item is in any log line.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] A decision filed and ruled before any page read it is stored whole, with route `tab`.
- [ ] No timer is added. No file is read that was not read before.
- [ ] The answers of `GET /api/decisions`, `GET /api/machine/decisions` and `GET /api/machine` are the same, byte
      for byte, with and without a recorder.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2303-recorder.test.ts`: an injected clock and a stand-in store: half-written then whole; two readers; an
  older read after a ruling; a store that throws twice, then works; the log's lines, counted and searched for
  planted words.
- `spec-2303-capture.test.ts`: the real cache, routes, files and a temporary database: the cache alone records (as
  #2296's comparison will); the tab's route alone records; the ruling route; a file deleted and restored; a lost
  `## Open`; no query on an unchanged list, counted on the database handle; the answers compared byte for byte.
- `decisions-parse-cache.test.ts`, `decisions-routes.test.ts`, `machine-decisions.test.ts`: pass unchanged.

### Phase 3: `afx attention history`, and `show` for a closed item

**Dependencies**: Phases 1 and 2

#### Objective

Anyone at this machine can list what was decided, print one item as the owner saw it, and take the whole log
out as one file.

#### Files to Create / Modify

Create:

- `packages/types/src/attention-history.ts`: the entry, the route's answer and its refusal codes, the export file.
- `AF/servers/attention-history.ts`: the query's check, which workspace a name means, the entries, the route.
- `AF/commands/attention-history.ts`: the two commands' output.
- `AF/utils/instant.ts`: a day or a time with its zone, read strictly.
- `T/spec-2303-history.test.ts`, `T/spec-2303-history-command.test.ts`,
  `packages/sdk/src/__tests__/attention-history.test.ts`.

Modify:

- `packages/types/src/index.ts`; `packages/sdk/src/tower-client.ts`: `getAttentionHistory(query)`, with a longer
  timeout than other reads, since an export may be large.
- `AF/db/attention-log.ts`: the reads; `AF/db/attention-thread.ts`: every request's times, in one read.
- `AF/servers/tower-routes.ts`: `GET /api/machine/attention-history`.
- `AF/commands/attention.ts`: `show` asks the log when the thread route says the item is closed or unknown, and
  alone with `--workspace`.
- `AF/cli.ts`: the command and its options.

#### Deliverables

- [ ] **The entries** as the spec's contract has them, in one read transaction. Which ones (order, `since`,
      `limit`, `more`) is decided on ids and times alone; texts are read only for those returned.
- [ ] **Order**: newest `at` first; equal times by items before requests, then the later row first, so the order
      never changes between two reads.
- [ ] **The route's parameters**, each at most once, any other refused `invalid-request`: `workspace` (a name or an
      absolute path), `id`, `since` (ISO 8601 with its zone), `limit` (1 to 1,000; absent, no limit) and `open`
      (`1` alone). The other refusals are `workspace-unknown` and `workspace-ambiguous`.
- [ ] **A name** finds present workspaces by `findRegisteredWorkspace`, and removed ones by name or path.
      A path is compared as written and as Tower spells it, which is how the removed one's was stored.
- [ ] **Through the tunnel**: refused by `isOverTunnel`, before anything is read.
- [ ] **`history`**: 50 without `--since`; `--json` asks with `open=1` and no `limit`, so it is the whole log, and
      writes nothing but the file to standard output. With an older Tower it says so, and to restart it.
- [ ] **`show`**: an open item and a request print what they print today, from the same call. A closed one asks
      the log by id. With an older Tower it prints what it prints today.
- [ ] **`show <id> --workspace <name>`**: from the log alone, whatever the workspace's state: each entry of that id,
      open ones too, and a request's thread.
- [ ] Text under the word line with no word in it is headed "Comment", not "Ruling".
- [ ] **Control characters** other than line breaks and tabs are removed from everything printed, names and ids
      included (`normalizeRemoteBody`, which the inbox uses).
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The spec's table of how an entry ended holds row by row, the first that applies winning.
- [ ] Every entry of `--json` equals the database's rows, compared row by row.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2303-history.test.ts`: spec test scenarios 6 and 7; the tunnel; every refusal.
- `spec-2303-history-command.test.ts`: the commands against a stand-in Tower: each option, dates in two time
  zones, an older Tower, no Tower, escape sequences, an id used twice, nothing yet.
- `attention-cli.test.ts`: passes unchanged but for `show`'s new call.

### Phase 4: Removing a workspace keeps its log

**Dependencies**: Phase 1 for the rows; Phase 3 for the command its message names

#### Objective

`afx workspace remove` deletes what it deletes today, except the log, and says so before and after.

#### Files to Create / Modify

- `AF/db/attention-log.ts`: `keepForRemovedWorkspace` (the spec's re-keying) and `countLogged`.
- `AF/servers/workspace-removal.ts`: the purge calls it inside its transaction, in place of the two deletions; the
  check counts.
- `AF/lib/workspace-removal-contract.ts`: `attentionKept` on the purge's counts and on the check, both optional.
- `AF/commands/workspace-remove.ts`: both lines.
- `T/spec-2041-purge-route.test.ts`, `T/spec-2041-workspace-remove.test.ts`,
  `T/spec-2041-workspace-remove.e2e.test.ts`; create `T/spec-2303-removal.test.ts`.

#### Deliverables

- [ ] Items, threads and ended requests of the workspace move to `removed:<uuid>`; one row says which workspace it
      was. With nothing logged, no row is written.
- [ ] **The preview** says: "Kept: its Attention history, N items and N requests. It is not deleted. Read it with:
      afx attention history --workspace <name>". **The result** says the same of what was kept.
- [ ] `threadEntries` and `requestsEnded` are no longer sent; a command still prints them from an older Tower.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] A workspace made again at the same path has no log, no open request and no question of the removed one.
- [ ] The same path removed twice gives two logs, both printed by its name.
- [ ] The purge is still one transaction: a failure part-way leaves every record as it was.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2303-removal.test.ts`: the above on a temporary database; the history read afterwards; counts; a log with
  requests and no items; the Windows path step leaves the kept rows alone, also after a second removal of the
  same path.

### Phase 5: Export and import carry the log

**Dependencies**: Phase 4

#### Objective

A workspace moved to another machine has the same log there.

#### Files to Create / Modify

- `packages/types/src/workspace-import.ts`: the optional `attention` part, and `attention` among the tables a
  refusal names.
- `AF/lib/workspace-export/rows.ts`: the source's optional tables (threads v30, ended requests v32, the log), and
  the part when there is anything to carry.
- `AF/commands/workspace-export.ts`: its line, `--no-attention-history`, and the refusal of rows over the
  archive's 64 MiB; `AF/cli.ts`.
- `AF/lib/workspace-import/validate.ts`; create `AF/lib/workspace-import/validate-attention.ts`.
- `AF/servers/workspace-import.ts`: the refusal when rows are there already, and the write.
- `AF/commands/workspace-import.ts`: its counts.
- `T/spec-2104-export.test.ts`, `T/spec-2104-import-validate.test.ts`, `T/spec-2104-import-route.test.ts`,
  `T/spec-2104-import.test.ts`; create `T/spec-2303-move.test.ts`.

#### Deliverables

- [ ] **Export** from a v17 to v33 source, read-only. A source with threads but no log tables carries its threads.
- [ ] **Nothing logged, or `--no-attention-history`**: no part, and `rows.json` is as today, byte for byte.
- [ ] **Too large**: rows over the archive reader's 64 MiB with the log in them are refused before anything is
      written, naming the option and `afx attention history --json`.
- [ ] **Validation**: exact keys; text, whole non-negative times, and the fixed words of `kind` and `route`; a digest
      is not carried but worked out; a question's number used once; an answer only to a question that is there; an
      ended request only for a request that is there; texts under the limit the archive allows as a whole, since
      the log has none of its own.
- [ ] **The write** is in the import's transaction. Questions get new press and message ids.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Exported and imported, `--json` for the workspace is the same but for `exportedAt` and a question's delivery.
- [ ] Each kind of malformed row is refused, naming it, and nothing is written.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2303-move.test.ts`: the round trip between two temporary databases, with an item text of 200 KiB in it (the
  other rows' limit is 64 KiB, and must not reach the log); each refusal; rows already there; sources at v17, v30,
  v32 and v33.
- The existing 2104 tests pass: an archive without the part is accepted as before.

### Phase 6: The documents, and the whole path shown running

**Dependencies**: Phases 1 to 5

#### Objective

An agent or a person can find the command, and the acceptance path is shown on a real Tower.

#### Files to Create / Modify

- `codev/resources/decision-protocol.md` and its copy in `codev-skeleton/`: what is kept, that a ruling in chat is
  kept only by its closing line, that nothing is deleted.
- `codev/resources/commands/agent-farm.md` and its copy: the two commands, `workspace remove`, `workspace export`.
- The four `afx` skill copies (`.claude`, `.codex`, and both in `codev-skeleton/`), then
  `pnpm --filter @cluesmith/codev generate-skill-hashes`.
- `codev/resources/arch.md`: the tables, and where recording happens.
- Create `T/spec-2303-log.e2e.test.ts`.

#### Deliverables

- [ ] **The e2e test** on a scratch Tower (`TestTower`, its own port, folder, socket folder and HOME; a stand-in
      `main`): spec test scenarios 12 and 13, through the built `afx`.
- [ ] **An upgrade**: the same Tower started on a database at v32 that holds threads and an ended request.
- [ ] **The measurement** with 5,000 entries, in the review: `history` in under a second, `--json` in under five. If
      either is missed, an index for the standing ruling, `(item, lifted_at)`, is the first thing to try.
- [ ] **The browser suite** of the dashboard, dispatched on the branch, passes.
- [ ] **Windows**: the on-demand workflow on the branch passes, since stored paths are touched.

#### Acceptance Criteria

- [ ] Every success criterion of the spec is checked, each naming its test or what was run.
- [ ] Nothing is left running.

#### Test Plan

As above. The parity tests of the skeleton's copies and the skill hashes pass.

## Where each success criterion is checked

`e2e` is `T/spec-2303-log.e2e.test.ts`, on a scratch Tower through the built `afx`. No test reads the live Tower,
the home folder or a real decisions file: `TestTower` gives each its own port, folder, socket folder and HOME,
and the others use temporary databases and folders.

| Criterion | Test |
|---|---|
| Filed, read, ruled on the tab, reduced to one line, listed and printed; the same when nothing read it first | `e2e`; `spec-2303-capture` |
| A ruling typed in the file; closed with only a closing line | `spec-2303-attention-log`, `spec-2303-capture`, `spec-2303-history` |
| An ended request, also one ended before the upgrade | `spec-2303-history`; `e2e` (started on a v32 database) |
| The same after a restart, and after an upgrade with the other tables unchanged | `e2e`; `spec-2303-migration` |
| `--json` equals the database, row by row | `spec-2303-history`; `e2e` |
| Edited twice; an id used again | `spec-2303-attention-log`, `spec-2303-history-command` |
| Half-written; deleted and restored | `spec-2303-recorder`, `spec-2303-capture` |
| No query for an unchanged list, no timer, no read of a file | `spec-2303-capture` (statements and reads counted) |
| Two reads through the shared cache record; one does not | `spec-2303-capture`, `spec-2303-recorder` |
| Unwritable tables; no word in Tower's log | `spec-2303-capture`; `e2e` (Tower's log searched for planted words) |
| `history` over running, stopped and removed workspaces, and its options | `spec-2303-history`, `spec-2303-history-command`; `e2e` |
| Escape sequences | `spec-2303-history-command` |
| The tunnel | `spec-2303-history` |
| Removal keeps the log; a new workspace at the path has none | `spec-2303-removal`; `e2e` |
| Export and import, whole and malformed; `--no-attention-history` | `spec-2303-move` |
| No page file changes; the routes' answers byte for byte | `git diff --stat` in the review; `spec-2303-capture` |
| 5,000 entries: under 1 s, and under 5 s for `--json` | Measured in Phase 6, in the review |
| The dashboard's browser suite | `dashboard-e2e.yml` on the branch, before the gate |

Nothing new is installed or packaged: the types, the SDK and the CLI are built by the existing `pnpm build`, in
that order, and CI runs the unit suites of all three.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| #2296 and #2299 add migrations and removal rows in the same places | High | Low | The second to merge takes the next number and keeps both lists; main is merged before the PR |
| #2296's tests count the cache's calls | Medium | Low | Its `stat`, `readFile` and `parse` are called exactly as before (D1) |
| A large export holds Tower up while it is read and written out | Low | Low | Measured in Phase 6. Only `afx` asks, and rarely |
| The pairing of duplicate ids is wrong in some order of edits | Low | Low | Nothing is ever deleted, so no text is lost, but an edit or a closing line could be listed under the other entry of the same id. Equal texts pair first, so this needs two items of one id edited in one save. Tests cover renames, swaps and several closing lines under one id |
| A review changes the design after code is written | Medium | Medium | Each phase is its own commit, so a change lands in one place |

## Documentation Updates

Listed in Phase 6. `docs/workspace-views.md` does not change: the views do not.
