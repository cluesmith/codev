# Specification: Attention: put an open item on ice (parked, not answered), until a date or until the owner says

## Problem Statement

An item on the Attention page (an entry under `## Open` in a workspace's decisions file) waits on the
owner until the owner answers it or its architect closes it. Often the owner is not ready to decide: the
question is fine, but now is not the time. Today the item stays in the open list and in every waiting
count (the Attention tab badge, the Tower page, `afx machine`, the machine and peer reads), and the
Machine Manager is woken about it as `WAITING`. The only way to get it out of sight is to ask its
architect to withdraw it by hand, which loses it, or to give it an answer the owner does not mean.

Requests already have a way to be set aside (Track, Spec 2299). Items do not.

The owner's ask (issue #2496): "I'd like a way to put those attention items on ice."

Who is affected: the owner, who uses the Attention card every day; each workspace's architects, whose
items are parked; the Machine Manager, which is woken by waiting items; and every reader of the waiting
count, on this Tower and, through the peer read, on another.

## Current State

- **An item** is a heading `### <architect>-<n> · …` under `## Open` in the decisions file. It waits on
  the owner while nothing is written under its `**Your word:**` line (`isWaiting` in the views,
  `unruledCount` in Tower). Its card offers its words, a free answer, and **Ask its architect**
  (a question, Spec 2209). It leaves the list when its architect moves it to `## Ruled` (ruled, withdrawn
  or cleared).
- **Tower's log of items** (Spec 2303, `attention_item`) keeps one row per stay of an item in the open
  list: `first_seen_at`, and `left_at` once the item has left. An edit of the item keeps its stay.
- **The waiting count** is computed from the items in many places: the workspace view (`waitingCount`,
  the kind groups' counts), the landing page (`listCounts`, the workspace menu), Tower's overview
  (`attention.waiting`, which the dashboard's Attention tab badge shows), the machine report
  (`openDecisions`), `afx machine` and `afx machine attention`, the comparer's waiting line to the
  Machine Manager, and a peer's reading of `PeerDecisionsWorkspace.items` (`currentRuling === ''`).
- **The Machine Manager** (Spec 2296, Issue #2448) is told every change on the page; an item newly filed
  that waits wakes it as `WAITING`. The comparer keeps each item's last state in `attention_seen`.
- **A request** can be tracked (Spec 2299): it leaves the open list for a collapsed **Tracking** group
  at the bottom of the page, counts nowhere, and comes back on a new answer. That is the pattern to
  reuse.
- **Dated returns** exist for follow-ups (Spec 2462): a persistent due instant, claimed by a 5-second
  sweep that saves its one inbox line in the same transaction.

## Desired State

### On the card

- An open item that waits on the owner shows **Put on ice** in the row of actions where **Ask its
  architect** is, after it. One press puts it on ice **until the owner says**: no word chosen, no text,
  no confirmation. It rules nothing.
- Beside it, a small **until…** control opens a date field in place, with **Put on ice** to confirm and
  **Cancel**. The date is a calendar day; the item comes back at the start of that day (00:00) in the
  zone of the browser that chose it. A day that is today or earlier is refused in the field, before any
  request.
- While a press is in flight the card's actions are disabled and the button reads "Putting on ice…". A
  refusal or a transport failure shows where the card's other failures show, and the item stays where it
  was.
- A draft answer typed but not sent stays with the item, in whichever list it is.
- An item already ruled (something under its word line) offers no Put on ice: it waits on nobody.

### Several at once

- In the open list, one **Put on ice…** control (on a workspace's Attention tab above its item groups; on
  the landing page in the panel's header row, acting on the workspace the menu has chosen, or asking
  which workspace when the menu shows all). It opens a dialog that offers:
  - **All open items** of the workspace (with how many), or **one architect's** open items (one choice
    per architect who has open items, with how many);
  - **until I say** (default) or **until a date**;
  - **Put on ice** and **Cancel**.
- "Open items" are the items that wait on the owner and are not on ice. Requests, follow-ups and Stuck
  items are never taken.
- On the landing page the dialog is the shared `AlertDialog` with the shared `Button`s
  (`apps/web/src/ui`). On a workspace's tab (the shared `workspace-views` package, which cannot import the
  web app) the same choices open in place under the control, with the views' own buttons.
- The batch is one request: every id is put on ice, or none is (a refusal names the item that caused
  it, and the page re-reads).

### The On ice list

- A collapsed group **On ice** with its count, placed as **Tracking** is: on a workspace's tab directly
  above Tracking; on the landing page directly above the Tracking group, covering every running
  workspace and narrowed by the workspace menu. With none it is not shown. Open or collapsed is not
  remembered.
- Each row: the item's title (its heading), on the landing page its workspace, "on ice since <day>"
  and "until <day>" or "until you say", and **Bring back**. The row opens to the item's own card, so the
  owner can read it, answer it or ask its architect from there; its card shows Bring back in place of
  Put on ice.
- Order: the order the open list on that page uses: on a workspace's tab the file's order; on the
  landing page by the item's stamp instant, then workspace name (`decisionsList.ts`'s order).
- **Bring back** takes it off ice at once: it returns to the open list and to every count.
- **Answering from the On ice list** writes the ruling as today and takes the item off ice: it returns to
  the open list answered, where a ruled item stays uncounted until its architect closes it. The rule
  route ends the record and queues the `OFF ICE` line in one transaction after its splice; if the log
  ended it first (a word written by hand), no line is sent.
- **Asking its architect** from the On ice list sends the question as today and leaves the item on ice.
- With nothing waiting but something on ice, the page says "Nothing needs your attention." above the On
  ice group, as it does above Tracking.

### What on ice means

- **Kept by Tower**, beside the item's stay in the Attention log, never written into the decisions
  file. An architect's edit of the item (any rewrite that keeps its id and its stay) does not take it off
  ice. **Closing it does**: when the log records that the item left `## Open`, it ends the item's open ice
  record (`closed`) in the same transaction. The log may later reopen that same stay (Spec 2303 reopens
  the newest closed stay when an item comes back with the same id and text); a reopened stay is **not**
  on ice, because its record was ended for good when it left.
- **A word under its line ends it too.** When the log records a ruling on a stay with an open ice record
  (an answer from the On ice list, or a word written into the file by hand), it ends the record
  (`answered`) in the same transaction. An item with a word is never shown on ice.
- **On ice now** = it has an ice record not ended, its stay is open, it has no word, and its date (if any)
  has not come. Nothing else (no edit, no question, no answer to a question) changes it.
- **It counts in no waiting count**: the workspace view's and its groups', the landing page's and its
  menu's, the Attention tab badge (`attention.waiting`), the Tower page, `openDecisions`, `afx machine`
  and `afx machine attention`, the machine read, the peer read as a reader counts it, and the
  comparer's waiting line. It is still in every read, marked.
- **The Machine Manager is not woken** for it. Putting it on ice is a change that rides (`ALSO`), never
  wakes. Its return, by the owner or at its date, is a change that wakes as `WAITING` when the item waits
  as last compared. An item filed and put on ice before the Machine Manager was told of it no longer
  wakes as `WAITING` (it no longer waits as last compared). The Machine Manager's role says that an item
  on ice was parked by the owner: it is not to be raised with the owner or followed up until it is back.
- **No reminder about waiting items** includes it: today the only such reminders are the Machine
  Manager's `WAITING` wake and its own reading of `afx machine attention`, both covered above.

### The architect is told once

- Putting an item on ice queues one line to the item's architect (the one a question on it goes to:
  the architect its id names, else `main`):

  `ON ICE web-4: parked by the owner, not answered, until 2026-12-22 08:00 UTC`
  (without `, until …` when it is until the owner says).

- Taking it off ice queues one line to the same architect:
  - `OFF ICE web-4: brought back by the owner` (Bring back, `afx attention unice`);
  - `OFF ICE web-4: its date came` (the dated return);
  - `OFF ICE web-4: answered by the owner` (answered from the On ice list; the ruling's own notice to the
    hub is unchanged).
- Closing the item, or a word written into the file by hand, sends nothing: the architect did it.
- Several items for one architect in one press go in one message, one line each. Each message is framed
  as the owner's words from the Attention tab (`[USER via Attention tab → <architect>]`), carries no
  reply command, and goes through the inbox and its render gate (Spec 1313). The ice records and their
  messages are saved in one transaction, both or neither; delivery is attempted after the page has its
  answer, and a failure to deliver leaves the line held.
- With no architect to tell (neither the named architect nor `main` registered), the item is put on ice
  all the same; no line is saved, and Tower logs it.
- The architect neither acts on an item on ice nor withdraws it; it stays under `## Open` as it is. The
  decision protocol says so.

### The dated return

- A Tower sweep (every 5 s, as the follow-up due sweep, started after reconcile) claims each ice record
  whose date has come, in a running workspace that is not an imported copy awaiting cutover: it ends the
  record (`date`) and queues its `OFF ICE` line in one transaction, so a Bring back racing it cannot give
  two lines. A record already ended (closed, answered, brought back) is never claimed.
- **Parking again after the date, before the sweep:** the ice route first claims an open record whose
  date has come, as the sweep would (ending it `date` and queuing its `OFF ICE` line), then records the
  new one, in one transaction. The architect gets `OFF ICE` then `ON ICE`, one of each per record. A stopped workspace's records are claimed when it runs again; the item is off ice (counted
  and shown in the open list) from its date in every read in any case, since "on ice now" checks the
  date itself.
- After a Tower restart the sweep claims what came due while it was down, each once.

### Command line

- `afx attention ice <id>... [--until <date>] --a-human-explicitly-approved-this` puts the items on ice
  for the owner, run from a terminal in the workspace. Without the flag it refuses and changes nothing,
  saying that putting an item on ice is the owner's decision. `--until` takes `YYYY-MM-DD` (00:00 of that
  day in the zone of the machine running `afx`) or an ISO-8601 instant with a zone; a time not in the
  future is refused. An item already on ice is left as it is and said so; to change its date, bring it
  back and put it on ice again.
- `afx attention unice <id>...` brings them back (no flag: it restores what the owner sees). One not on
  ice is said so and changed nothing.
- `afx attention show <id>` prints, under the item's heading, `On ice since <time>, until <time>` or
  `… until the owner says` while it is on ice, and for each earlier time on ice
  `Was on ice <since> – <end> (brought back by the owner | at its date | answered | closed)`.
- `afx attention history` prints the same "was on ice" lines under each closed item that was, and its
  `--json` output gives each item an `ice` array of `{ since, until, endedAt, endedBy }` (ISO-8601 times,
  `until`/`endedAt` null where none; `endedBy` one of `owner`, `date`, `answered`, `closed`, or null while
  still on ice), empty when never. Read from the stored record: nothing is inferred.
- `afx machine attention` lists items on ice after the waiting ones, under "On ice", and leaves them out
  of the count; so does `afx machine --tower <peer>` for a peer that sends `onIce`.

### Edges

| Situation | What happens |
|---|---|
| Put on ice pressed twice, or resent after a lost reply | The first records and queues the line; the second finds it on ice and records and sends nothing. Answered as success with the document. |
| Item closed between the page's read and the press | `heading-missing`, nothing recorded; in a batch, nothing in the batch. |
| Item ruled between read and press | `already-ruled`, nothing recorded. |
| Same id twice under `## Open` | `heading-duplicate`, as Ask refuses it. |
| An id that is a request or a follow-up | `invalid-request`. |
| Date not in the future, malformed, or `ids` empty, repeated or not strings | `invalid-request`. |
| Bring back on an item not on ice (already back, closed, date passed) | Success, nothing recorded or sent. |
| Bring back races the dated return | One of them ends the record; the other finds it ended and sends nothing. One `OFF ICE` line. |
| Answer races Bring back | Both may end it; only the first ends the record and queues a line. |
| Workspace stopped | The routes are refused `workspace-stopped` (the existing guard); records stay; the dated return is claimed when it runs. |
| Tower restarts | Records are in `global.db`; held lines are offered by the existing drainer; the sweep claims what came due. |
| The Attention log has no open stay for the item yet (it was written moments ago and the recorder waits for the file to settle, Spec 2303's `SETTLE_MS`) | Refused with the new code `item-unsettled`: "Item web-4 was written moments ago; press again in a moment." Nothing is recorded. The route never forces a log record: a half-written file must not close other items' stays. |
| An item closed and later reopened by the log with the same text | Not on ice: its record ended `closed` when it left. |
| A word written into the file by hand while on ice | The record ends `answered` when the log records the ruling; no `OFF ICE` line; it shows as ruled, not on ice. |
| Saving the architect's line fails | The press fails as a whole. |
| Workspace removed | Its stays move to the removed key (Spec 2303) and their ice records go with them, as history. |
| Path respelled (Windows canonicalization) | Stays move; ice records follow them by reference. |
| Workspace exported and imported | Ice is not carried: the archive format is unchanged, and items arrive not on ice. |
| An architect edits the item | Still on ice. |
| The architect asks a question or answers one on it | Still on ice. |

### Mixed versions

| Who is older | What happens |
|---|---|
| Tower (items carry no `onIce`), newer views | No Put on ice, no On ice list. |
| Views in an embedding page or an older VS Code panel, newer Tower | They ignore `onIce`: items on ice show in their open list and count as waiting there, until they update. Tower's own counts are right. |
| Host without the new members, newer views | No Put on ice, no Bring back. The On ice list shows, read-only. |
| Peer Tower older | Its read has no `onIce`: read and counted as today. |
| Peer Tower newer, reader older | The reader ignores `onIce` and counts those items as waiting, as today. |
| Newer `afx`, older Tower | `ice`/`unice` say Tower is older and to restart it, as other commands do. |
| Older Tower on a database with the new table | Ignores it: items on ice count as waiting. |

### Contracts

**Table** (migration **v39**, the next free number today; if another merges first, the next free one,
and the PR says which):

```sql
CREATE TABLE IF NOT EXISTS attention_item_ice (
  id INTEGER PRIMARY KEY,
  item INTEGER NOT NULL REFERENCES attention_item(id), -- the stay it belongs to
  since INTEGER NOT NULL,                              -- epoch ms
  until INTEGER,                                       -- epoch ms; NULL: until the owner says
  ended_at INTEGER,                                    -- epoch ms
  ended_by TEXT CHECK (ended_by IN ('owner', 'date', 'answered', 'closed')),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_item_ice_open ON attention_item_ice(item) WHERE ended_at IS NULL;
```

Rows are only added, but for `ended_at`/`ended_by`, set once and never cleared. The log's writer
(`recordList`) ends a leaving stay's open record (`closed`) and a newly ruled stay's (`answered`) in its
own transaction. No table is rebuilt; nothing else changes shape.

**Routes** (under `/workspace/<enc>/`, behind the workspace-stopped guard, with the key as their
neighbours):

| Route | Body | Success |
|---|---|---|
| `POST api/decisions/ice` | `{ ids: string[], until?: string }`; `ids` 1 or more distinct item ids; `until` an ISO-8601 instant in the future | `{ ok: true, document: DecisionsDocument }` |
| `POST api/decisions/unice` | `{ ids: string[] }` | `{ ok: true, document: DecisionsDocument }` |

Refusals: `invalid-request`, `heading-missing`, `heading-duplicate`, `already-ruled`,
`workspace-stopped`, those a decisions read already gives, and one new code, `item-unsettled` (added to
`DecisionsRefusalCode`; a new code does not raise `decisionsApi`).

**Wire types** (`@cluesmith/codev-types`):

```ts
interface ItemOnIce {
  since: string;          // ISO-8601 UTC
  until: string | null;   // ISO-8601 UTC; null: until the owner says
}
interface DecisionItem {        // existing, plus:
  onIce?: ItemOnIce | null;     // null when not on ice; absent from an older Tower
}
interface PeerDecisionItem {    // existing, plus:
  onIce?: ItemOnIce | null;     // the same; absent from an older Tower
}
interface DecisionsIceBody { ids: string[]; until?: string }
interface DecisionsUniceBody { ids: string[] }
```

Items on ice stay in `DecisionsDocument.items` (and `MachineDecisionsOpen.items`, and the peer read's
`items`), in file order, marked. The document's `version` covers ice, so a poll sees every change.
`decisionsApi` stays 1: the fields are additions. `GET api/decisions`, `GET /api/machine/decisions`,
`GET /api/machine` (`openDecisions`), the overview (`attention.waiting`) and the peer `decisions` read
carry the field and the lower counts; nothing else in them changes.

**Views** (`workspace-views`): `isWaiting(item)` becomes "nothing under its word line and not on ice"; a
new `isOnIce(item)` is exported. Every count in the views goes through `isWaiting`.

**Host** (`DecisionsViewHost`, optional): `iceItems?(body: DecisionsIceBody)` and
`uniceItems?(body: DecisionsUniceBody)`, each answering as `rule` does (a document or a refusal). The
dashboard's and the landing page's hosts provide them.

**SDK** (`@cluesmith/codev-sdk/tower-client`): `iceDecisionItems(workspacePath, body)` and
`uniceDecisionItems(workspacePath, body)`.

**Attention changes** (`attention_changes.what`, no CHECK to widen): `iced` (detail: the `until` instant
as ISO-8601, or null) and `thawed` (no detail: the comparison sees only that the item is no longer on
ice). `AttentionState` gains `iced?: number` (the record's `since`), and `waits` is false while on ice.
An item whose `iced` was present and is now absent while it is still open is `thawed`; an item that
closed is `closed` as today, and one that got a word is `ruled`/`worded` as today, with no `thawed`.
`iced` never wakes; `thawed` wakes as `WAITING` when the item waits as last compared.

**CLI:** `afx attention ice`, `afx attention unice`; the lines in `show`, `history`, `history --json`,
`afx machine attention` and `afx machine --tower` above.

**Docs, both trees:** the decision protocol (what on ice is, the two lines, and that the architect neither
acts on it nor withdraws it), the `afx` skill's `afx attention` section (both copies in each tree), the
command reference, the Machine Manager's role (items on ice are not raised), and
`docs/workspace-views.md` (the host members and the field).

## Success Criteria

- [ ] At 390 px and at desktop width, on the landing page: Put on ice on an item; the waiting count
      (panel heading, menu, Tower page) drops by one; the On ice group shows it with "until you say";
      Bring back restores it to the open list and the count. No reload.
- [ ] A dated one (until tomorrow, run with a clock or a near instant in the scratch Tower) returns by
      itself at its date, counted again, with no press.
- [ ] The same from a workspace's own Attention tab, and its tab badge drops and rises.
- [ ] Put on ice… on several: all of one architect's items, and all of the workspace's, in one press.
- [ ] The item's architect receives exactly one `ON ICE` and one `OFF ICE` line for one park and return.
      A repeated press sends nothing more.
- [ ] Answering an item from the On ice list writes the ruling, takes it off ice and sends `OFF ICE …:
      answered by the owner`.
- [ ] Closing an item on ice ends its ice, sends nothing, and an item filed again under that id is not on
      ice.
- [ ] An architect's edit of the item leaves it on ice.
- [ ] The Machine Manager is not woken for an item put on ice (the change rides as `ALSO`), and is woken
      as `WAITING` for its return.
- [ ] `attention.waiting`, `openDecisions`, `afx machine`, `afx machine attention` and the comparer's
      waiting line leave items on ice out.
- [ ] The peer read from another Tower carries `onIce`, and a reader of it shows the lower count; a read
      from an older Tower (no `onIce`) is counted as today.
- [ ] `afx attention ice` refuses without `--a-human-explicitly-approved-this`; with it, it parks; `unice`
      brings back; `show` and `history` print the times on ice.
- [ ] Migration on a fresh database and on an existing one; the migration-number test passes.
- [ ] An embedding page's existing host compiles and renders unchanged; a document without `onIce`
      shows neither the action nor the list.
- [ ] Docs in both trees: the decision protocol and the afx skill's `afx attention` section (and the
      places named under Contracts).
- [ ] Unit tests cover storage, the routes and each refusal, the sweep, the messages, the counts, the
      comparer's changes, the views, the landing list and the CLI. Screenshots, phone width first, in
      `codev/reviews/2496-attention-the-owner-can-put-an/`.
- [ ] The PR states the migration number and what gets worse.

## Constraints

- **The issue's design is decided** (the architect, relaying the owner's ask): one action on the card,
  one list, the batch control, the lines, the CLI with its flag, Tower-kept state, `onIce` on the reads.
  The issue has no "Baked Decisions" section; the architect's instruction fixes the design section.
- **Least UI** (the architect): one action (with its date choice) and one list. Reuse the Tracking
  list's pattern and, in the web app, the shared `Button`/`AlertDialog` in `apps/web/src/ui`.
- **Inbox first** (Spec 1313): every line is a saved row offered through the gate; lock order and the gate
  are not touched.
- **The decisions file is not written** by putting on ice or bringing back.
- **Host additions are optional** (#2155); `decisionsApi` stays 1.
- **Two trees** for every architect-facing doc.
- **Server/client isolation**: codev-core and codev-sdk import only codev-types.
- **Testing**: never the live Tower; a scratch Tower with its own `CODEV_AGENT_FARM_DIR`,
  `SHELLPER_SOCKET_DIR` and port; never the real decisions file or the live Machine Manager; nothing left
  running.
- **Public text** names no person or machine.

## Assumptions

- Specs 2209, 2269, 2296, 2299, 2303 and 2462 are merged as they stand on this branch's base; the last
  migration is v38.
- The person who may put an item on ice is whoever may rule it: anyone holding this Tower's key. An agent
  running `afx attention ice` does so on the owner's word, which the flag asserts.
- The volume is small: a handful of items on ice per workspace.

## Solution Approaches

### Approach 1 (recommended): an ice record per park, tied to the item's stay in the Attention log

As above. "On ice now" is worked out from the record, the stay and the clock.

- Pros: "closing ends it" and "an edit does not" fall out of the stay, with no hook in the file's writer.
  Removal and canonicalization need nothing: the stay moves and its records follow. The dated return is
  right in every read from its instant; the sweep only claims the one line. Items stay in `items`, so the
  issue's `onIce` field is literal.
- Cons: every waiting count must learn `onIce`; an older embedding page will count items on ice.
- Risk: medium (many counts). Mitigated by one predicate per side (`isWaiting` in the views,
  `unruledCount` in Tower) and a test that greps for raw `currentRuling === ''` counts.

### Approach 2: keyed by workspace and item id, without the stay

- Pros: no dependence on the log having recorded the item.
- Cons: closing would need a hook wherever an item leaves, and an id filed again would still be on ice.
  Removal and canonicalization would need their own moves.
- Rejected.

### Approach 3: move items on ice out of `items` into a separate list (as `tracked` is for requests)

- Pros: older readers would count correctly without knowing of ice.
- Cons: older readers would then not show those items at all, the card's portals and keys on the landing
  page are built over `items` in file order, and the issue asks for a field on each item.
- Rejected.

### Approach 4: write a marker into the decisions file

- Rejected by the issue: "not written into the decisions file"; an architect's rewrite would drop it.

## Open Questions

**Critical:** none.

**Important** (each has a default, taken here):

1. Where the landing page's batch control acts when the menu shows every workspace. Default: the dialog
   first asks which workspace (a choice per workspace with open items), then offers its choices.
2. Whether the On ice row on the landing page opens its card on opening the group (as Tracking's rows
   do). Default: no; rows are folded, since a parked item is out of the owner's sight by choice.

**Nice to know:**

- Whether the page's History (Spec 2338) should show times on ice. Default: not here; `afx attention
  show` and `history` do.
- Whether the date field should offer a time too. Default: no; a day.

## Test Scenarios

**Unit (Tower):**

1. Ice: records one row per id and saves one message per architect, in one transaction; a repeat records
   and sends nothing; refusals for each code above; a batch with one bad id records nothing.
2. On ice now: after ice; not after unice; not after its date; not after the stay left; a stay the log
   reopened with the same text is not; a new stay under the same id is not; a word written by hand ends
   it `answered`; an edit keeps it; a record past its date before the sweep is claimed by a new park,
   which sends `OFF ICE` then `ON ICE`; close-before-date is never claimed by the sweep; an item not yet
   settled is refused `item-unsettled`.
3. Unice: ends once; a race with the sweep ends once and sends one line.
4. Rule on an item on ice ends it (`answered`) and queues `OFF ICE …: answered by the owner`.
5. Sweep: claims due records in running workspaces only, skips copies, once each, after a restart too.
6. Reads: `onIce` on every item of `GET api/decisions`, the machine read, the peer read; `version`
   changes on ice and unice.
7. Counts: `unruledCount`, `attention.waiting`, `openDecisions`, the comparer's waiting line.
8. Comparer: `iced` rides, `thawed` wakes as `WAITING`; a filed-then-iced item does not wake.
9. Messages: `ON ICE` with and without a date; each `OFF ICE`; several in one message; no recipient;
   the frame.
10. Migration, fresh and existing; the migration-number test.
11. CLI: `ice` refused without the flag; with it; `--until` day and instant, past refused; `unice`;
    `show` and `history` lines and JSON; `afx machine attention` and `--tower` with and without `onIce`.

**Unit (views and landing page):**

12. The card's Put on ice and until… only with the host member and a Tower that sends `onIce`; in
    flight disabled; refusal shown.
13. The On ice group: absent with none, collapsed, counted in its heading only, rows with since/until
    and Bring back, the card answering from it; read-only without the host member.
14. `isWaiting` and every count leave items on ice out; "Nothing needs your attention." with only items
    on ice.
15. The batch control's choices and its one request.
16. Landing: items on ice across workspaces, narrowed by the menu, not counted.

**Browser (scratch Tower, stand-in architect), 390 px first, then desktop:** the landing page path and
the workspace tab path of the first success criteria, the dated return, the batch, and the inbox holding
exactly one `ON ICE` and one `OFF ICE` line.

**Non-functional:** no new poll on the page; the ice lookup is one bounded query per workspace read; the
sweep reads one indexed query every 5 s.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A count somewhere still counts items on ice | Medium | Medium | One predicate per side; a test over the source for raw `currentRuling === ''` counting; the browser path checks each surface. |
| An older embedding page counts items on ice | Medium | Low | Said in the PR as what gets worse; it updates with the views. |
| An item forgotten on ice "until I say" | Medium | Medium | The On ice group's count stays in view; the item still shows in `afx machine attention` under On ice. |
| Put on ice pressed for Ask on a phone | Low | Low | Nothing is lost: Bring back is one press, and the architect is told it is parked, not answered. |
| The log missed the item's stay | Low | Medium | The route records the read it made before recording the ice, and fails loudly if it cannot. |
| Migration number taken first | Medium | Low | Take the next free one on merging main; the existing test fails a duplicate. |
| Conflicts with other Attention work on the same files | Medium | Low | Merge main before the PR. |

## References

- Issue #2496 (this)
- Spec 2299 (Track and the Tracking list), Spec 2303 (the Attention log), Spec 2296 and Issue #2448 (the
  Machine Manager's changes and waking), Spec 2462 (follow-ups and their due sweep), Spec 2209 (items,
  questions), Spec 1313 (inbox-first delivery), #2155 (the shipped views), #2449 (the peer read's items)
- `codev/resources/arch.md` (Attention View, State Management); `docs/workspace-views.md`
