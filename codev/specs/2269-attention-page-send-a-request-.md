# Specification: Attention page: send a request to a workspace's main architect, answered as a thread

## Problem Statement

The owner can only *answer* things from the Attention page: rule on an item, or ask a question
about one (Spec 2209). To start something, such as asking a workspace's architect to look into a
failure, run a check or explain a choice, the owner must open that workspace's architect terminal
and type into it. From a phone, or from the machine's landing page that lists every workspace, that
means a terminal on a small screen and an answer that scrolls away in the terminal's output.

The owner asked for a way to make a request from the Attention page itself: pick a workspace on the
landing page, send its `main` architect a request, and get the answer in the same
question-and-answer thread an Attention item has. While it waits, it shows as pending.

Who is affected: the owner (sender and reader); each workspace's `main` architect (recipient and
answerer); anyone reading a workspace's Attention view (the dashboard tab, the landing page, the VS
Code panel, a page that embeds the shipped `workspace-views/` folder).

## Current State

- **Questions on items (Spec 2209).** On an open Attention item the owner types into the "Ask
  <architect>" box. `POST /workspace/<enc>/api/decisions/ask` `{ id, question, requestId }` records
  the question in `global.db`'s `attention_thread` table and saves its inbox message
  (`questionMessage`) in one transaction, then offers it through the inbox and render gate
  (`saveTabMessage`, `deliverTabMessage`, framed `[USER via Attention tab]`). The architect answers
  with `afx attention answer <id> <n> --file <file>` (`POST …/api/decisions/answer`), and every read
  lays the recorded questions and answers over the parsed file (`withThreads`). A repeated
  `requestId` records and sends nothing. `afx attention show <id>` reads one item's thread, open or
  closed. Code: `servers/decisions/thread.ts`, `servers/decisions/routes.ts`,
  `db/attention-thread.ts`, `commands/attention.ts`.
- **A thread needs an item.** Every route and every overlay is keyed by an item id from the
  hub's pending-decisions file. The answer route refuses an id that is not under `## Open`, and the
  ask route reads the file first. There is no thread without an item.
- **Delivery states** come from the inbox row: delivered, held (with the inbox's reason, such as
  `main` having no live terminal), dismissed. The thread shows "Sending to main…", "Not yet with
  main: <reason>", "main did not get this. Ask again." or "Waiting for main's answer · asked <time>".
  Issue #2268 (builder air-2268, merging before this work) folds earlier exchanges and turns the
  last waiting line into a pending word with animated dots.
- **The two Attention pages.** A workspace's own Attention tab (`DecisionsView` in
  `packages/workspace-views`) appears only when its decisions file exists (`decisionsEnabled`) and
  polls `GET …/api/decisions` every 2 s. The machine's landing page has an Attention panel
  (`apps/web/src/machine/DecisionsPanel.tsx`) that reads `GET /api/machine/decisions` (every running
  workspace's file, with threads laid over) and renders each item through the shared `DecisionCard`
  with a per-workspace host.
- **The host contract.** The views do no I/O. Everything goes through `DecisionsViewHost`, whose
  optional actions render their control only when provided. A page outside this repository embeds
  the views from the shipped `workspace-views/` folder (`docs/workspace-views.md`) and implements
  the host itself.
- **Counts.** "Waiting on the owner" is one rule today: open items with nothing under their word
  line. It feeds the view headers, the overview's `attention: { hasFile, waiting }` (dashboard tab
  badge, VS Code Cockpit), `/api/machine`'s `openDecisions`, and the landing page's tree and
  Overview, which count from the decisions report.
- **No secret check exists.** The "Do not type a password or key here." line shows on task cards.
  Spec 2209 recorded that a secret cannot be detected, so nothing in code checks for one.
- **Item ids** are the heading's first token. Nothing in the grammar constrains them. The protocol
  writes them `<architect>-<n>`, and architect names match `^[a-z][a-z0-9-]*$`.

What the owner does today instead: opens the architect's terminal (or a conversation view) and
types. The request and its answer live only in the terminal's scrollback. Nothing on the Attention
page shows that something is outstanding, and nothing on it shows the answer.

## Desired State

### The form

- At the top of the Attention view, one box and one **Send** button, labelled "Ask
  <workspace>'s main architect". No subject, no priority, no recipient list.
- **Landing page:** the label carries a workspace selector. It offers the running workspaces whose
  `main` architect is registered, and no others. With one such workspace it is chosen already.
  With several, the selector starts on "Choose a workspace" and Send stays disabled until one is
  chosen, so a request never goes to a workspace the owner did not pick. With none, the form is one
  line: "No running workspace has a main architect."
- **A workspace's own Attention tab:** no selector. The request goes to that workspace's `main`.
  Where the workspace has no `main`, the form is one line saying so, worded as an item's question
  box words it today ("main is not an architect in this workspace, so there is nobody to ask.").
- The "Do not type a password or key here." line shows under the form's box, and once in each
  request's reply area. The checks that apply are the existing ones: empty text is refused, text over
  `MAX_THREAD_TEXT_LENGTH` is refused, a message over the send limit is refused, and a repeated
  press records and sends nothing.
- On success the box clears and the new request appears in the Requests group. On a refusal or a
  transport failure, the words stay in the box with the reason under it, as an item's question box
  behaves today. A retry of the same words to the same workspace re-sends the same press id. Changing
  the words or the workspace makes a new one.

### What a request is

- **A thread of its own**, in `attention_thread`, under an id Tower makes: `request.` followed by 8
  lowercase hex characters (for example `request.3f9a2c1b`). The dot cannot appear in an architect
  name, so the prefix cannot collide with a protocol-shaped `<architect>-<n>` item id.
- **One predicate says what a request id is:** an id that begins `request.`. The ask refusal, the
  answer and thread branches, the overlay and the lint all use it, never a stricter grammar.
- **Ids are unused when made.** Inside the transaction that records a new request, Tower draws an
  id and draws again while any `attention_thread` row or `attention_request_done` row of the
  workspace already has it. A colliding id would otherwise append the new words to an existing
  (maybe ended) thread. The id is random rather than counted, so the Windows boot canonicalization,
  which merges a workspace's rows from two path spellings, folds two requests together only if two
  random ids under the two spellings happen to match (about one chance in four billion per pair).
- **The owner's words are questions** in that thread, addressed to `main`. The first is question 1,
  and each reply is the next number. Each is recorded with its inbox message in one immediate
  transaction, as an item's question is (`recordQuestion`'s numbering and message saving).
- **Turn-taking is free.** While a request is open, the owner may reply at any time, including
  while `main` still owes an answer. Each reply is the next question number, and the request waits
  on `main` until its latest question is answered.
- **A repeated press is resolved first, by its press id.** For a new request (no `id` in the
  body), Tower looks the press id up before anything else. A row found with the same words is
  that press, and *its* `item_id` is the request's id, so the second press answers as the first
  did (same id, nothing recorded, nothing sent). A row with other words is refused
  `invalid-request`. For a reply, the press must match the same request and words, as an item's
  question press must match its item. A repeated press is answered this way even after Done,
  since it records nothing new (as `ask` answers a repeat before it checks whether the item is
  still open).
- **Sent through the inbox and render gate**, the path a question takes. Nothing writes to a
  terminal directly. The message, framed `[USER via Attention tab]`:

  ```
  REQUEST request.3f9a2c1b #1 from the owner
  > <the owner's words, control characters removed, "> " before each line>

  Your answer shows in the owner's thread on the Attention page; to ask the owner something, ask it in your answer.
  Answer it in plain words: afx attention answer request.3f9a2c1b 1 --file <file>
  ```

  A reply (number 2 and on) is headed `REQUEST request.3f9a2c1b #2, the owner's reply (afx attention
  show request.3f9a2c1b prints the thread)` and omits the hint line. Every message ends with the
  command that answers it. The id in the command is a shell word (`shellWord`).
- **The architect answers with the existing command**, `afx attention answer <request-id> <n>`.
  As for an item, any architect registered in the workspace may answer, and the thread names who
  did. Requests go to `main`, but a request does not lock out a second architect the owner might
  ask to step in. An answer may itself ask the owner something. The owner replies in the request's card with a box
  like an item's question box, and `main` answers that. The whole exchange is one thread. The
  existing rule that a later answer to the same question supersedes the earlier one (Issue #2248)
  holds here as for items, so `main` asks back *inside* its answer, not with a second answer to the
  same question.
- **Asking, answering, replying and ending never read or write the decisions file.** A request
  needs no decisions file, and a broken decisions config does not stop one.
- **Done.** Each open request has one **Done** control. Pressing it adds one row to a new
  insert-only table, `attention_request_done`. The request leaves every view. `afx attention show`
  still prints it, marked done. Done can be pressed at any time, including while `main` owes an
  answer. A later answer, or a later reply, on a done request is refused (`request-done`) and
  records nothing. Pressing Done again answers as the first press did and adds nothing.
- **The Done notice (the architect's ruling, 2026-12-14).** When Done is recorded while the request
  still waits for `main` (its latest question has no answer), Tower sends `main` one line, framed
  `[USER via Attention tab]`, through the inbox and render gate like any message:
  `DONE request.3f9a2c1b: the owner ended this request; no answer is needed.` It is sent only when
  the Done row is newly added, so a repeated press sends nothing more. It is sent after the row is
  recorded and the response is sent, and it is best-effort, as the ruling notice is: a failure to
  save or offer it is logged and never undoes the Done. An offline `main` gets it held, as any
  message. When `main`'s answer was the last entry, no notice is sent. Either way, a later answer is
  refused `request-done`, and the refusal says the owner ended the request.

### Where it shows

- **A "Requests" group** at the top of the Attention view, directly under the form and above the
  kind groups, oldest request first. Its heading count is the number waiting on the owner, as the
  kind groups count theirs. Each request is a card: its id (muted), its thread drawn with the same
  `Thread` component items use (folded, with the pending word, as Issue #2268 leaves it), the
  reply box, and Done.
- **On the landing page**, the Requests group lists every running workspace's open requests as rows
  like the item rows: the workspace, the first line of the owner's first words, the state (waiting
  for `main`, shown with the pending word as #2268 shows a waiting question on an item row, or
  answered), and the age. A row opens in place to the request's card. The panel's workspace menu
  narrows requests as it narrows items.
- **What waits on the owner:** a request whose latest question has an answer (the last entry of
  its thread is the architect's) counts. One whose latest question is still with `main` does
  not. The rule is applied where the request can be seen:
  - the workspace view's "N waiting" and the landing page panel's count and menu counts;
  - the landing page's tree chips and Overview Attention block, which count from the decisions
    report; the Overview also lists a request waiting on the owner as it lists an item;
  - the overview's `attention.waiting` (dashboard tab badge, VS Code Cockpit) when the workspace
    has a decisions file (`hasFile: true`), since that is when its Attention tab and panel exist;
  - `/api/machine`'s `openDecisions` when it is a number. Where it is null today (no file, or a
    file that cannot be read), it stays null with its reason, and the landing page's tree corrects
    from the decisions report within one read.
- **Landing page rows:** the panel's list model carries a list of request rows beside its item
  rows. A workspace with a listed request takes part in the workspace menu as one with
  a listed item does: it appears in the menu, the menu's "more than one workspace" rule counts it,
  and its count is its waiting items plus its waiting requests. The rule that opens the first row
  when the first list holds only one row counts request rows too.
- **Drafts:** a reply draft whose request leaves the view (done elsewhere, or its workspace
  stopped) is held at the top with the other held drafts, copyable and discardable, as an item's
  question draft is held today. For a request ended elsewhere the held line reads "This request was
  ended, so your reply was not sent." For a stopped workspace it reads as an item's held draft does
  today.
- **A workspace tab whose file cannot be read** shows its error as today, with no form and no
  Requests group, because the view draws from the document it reads. Requests to that workspace are
  made and read on the landing page, whose read carries them apart from the file.

### Command line

- `afx attention requests` (new) prints the workspace's open requests: each id, whether it waits on
  `main` (with the number of the question owed) or on the owner, when it started, and the first line
  of the owner's latest words. Oldest first, those waiting on `main` before those waiting on the
  owner. With none: "No open requests." It runs from any terminal in the workspace and only
  reads.
- `afx attention answer <request-id> <n>` answers a request as it answers an item. The success line
  says the owner sees it in the request's thread.
- `afx attention show <request-id>` prints a request's thread, open or done, with "(open)" or
  "(done)" after the id.

### Edges

| Situation | What happens |
|---|---|
| Workspace stopped | Not offered by the landing page's selector (the decisions report lists running workspaces only). A press that races a stop is refused `workspace-stopped` (409) before anything is read: "<name> is not running … this request was not sent. Start it, then send it again." The words stay in the box. Its requests leave the landing page with the rest of its Attention items, and come back when it starts. |
| No `main` registered | Not offered by the selector. The workspace tab's form shows the one-line reason. A press is refused `no-recipient` (409) and records nothing. Existing requests still show, and can be ended. |
| `main` registered, offline | The message is saved and held (`no-live-pty`). The thread says "Not yet with main: <reason>", as a question does. The existing backstop drainer delivers it when `main` has a clean prompt. |
| `main` busy or someone typing at its prompt | Held by the render gate, as any message. The thread shows the held reason. |
| Tower restarts | Requests, answers and Done rows are in `global.db`. Held messages are re-offered by the drainer as today. |
| Two presses at once, same press id | One request. The press id is looked up first inside an immediate transaction, and the unique press-id index backs it. The second answers with the first's id. |
| Press id reused with other words | Refused `invalid-request`, as today. |
| A press repeated after Done | Answered as the first press was (nothing recorded, nothing sent): the repeat is resolved before the Done check. |
| A drawn request id already in use in the workspace | Drawn again inside the same transaction. |
| Reply or answer racing Done | Each is checked against `attention_request_done` inside its own write transaction, so either it lands before Done or it is refused `request-done`. |
| An architect other than `main` answers | Recorded, under its name, as for an item. An unregistered name is refused `not-an-architect`. |
| An older `afx` (from another install) answers a request id | The answer is recorded. The old command then fails to print its success line, because it looks for an item in a document the request's answer does not carry. `afx` and Tower ship in one package, so this arises only across installs. |
| Answer to an unknown request or question number | `request-unknown` (404), `question-unknown` (404). |
| An item in the file whose id starts `request.` | `afx attention lint` reports it. The overlay gives it no question recipient and lays no request's thread over it, so the item and a request never share a thread. Its box says why ("This item's id begins request., which is kept for requests, so a question about it cannot be sent."). It can still be ruled, since ruling is about the file. The parser and its item problems do not change. |
| Workspace removed (`afx workspace remove`) | Its `attention_thread` rows (requests included) and its `attention_request_done` rows are deleted with its other rows. |
| Path respelled (Windows boot canonicalization) | `attention_request_done` rows move with their workspace (a duplicate key keeps the canonical spelling's row). Request ids are random, so two requests merge only in the one-in-four-billion case set out above. |
| Older Tower, newer page | The document carries no `requests` field: no form, no Requests group. |
| Newer Tower, older page or embedding page | The new document field is ignored by views that do not know it. `decisionsApi` stays 1: the additions are optional fields and new routes. |
| Embedding page on the new views, host without the new actions | The Requests group shows read-only (threads visible, no form, no reply box, no Done), as items show their threads without an `ask` action today. |
| VS Code Attention panel | Its host gains no new actions in this issue, so it shows requests read-only. |
| Another Tower reading this one (`decisions` peer read) | Sent plain, as today: no requests. |
| The thread route on a workspace with no decisions file | Works for a request id: a request does not read the file. |

### Contracts

**Table** (migration v32, unless main takes that number first: then the next free one, in merge
order; also in `GLOBAL_SCHEMA`):

```sql
CREATE TABLE IF NOT EXISTS attention_request_done (
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,      -- the request's id, as in attention_thread.item_id
  at INTEGER NOT NULL,        -- epoch ms
  PRIMARY KEY (workspace_path, item_id)
);
```

`attention_thread`'s shape does not change. A request's rows are ordinary question and answer rows
whose `item_id` starts `request.`.

**Routes** (under `/workspace/<enc>/`, behind the existing workspace-stopped guard, refusals as
`{ ok: false, code, message }` with a status from `DECISIONS_REFUSAL_STATUS`):

| Route | Body | Success |
|---|---|---|
| `GET api/decisions/requests` (read by `afx attention requests`; the views read requests inside their existing reads) | none | `{ ok: true, requests: DecisionRequests }` |
| `POST api/decisions/requests` | `{ id?: string, text: string, requestId: string }`: without `id`, a new request; with one, the owner's reply on it | `{ ok: true, id: string, requests: DecisionRequests }` |
| `POST api/decisions/requests/done` | `{ id: string }` | `{ ok: true, id: string, requests: DecisionRequests }` |
| `POST api/decisions/answer` (existing) | unchanged | for an item, unchanged; for a request id, `{ ok: true, thread: DecisionThread }` |
| `GET api/decisions/thread?id=` (existing) | unchanged | for a request id, its thread with `open: false` once done; the file is not read |
| `POST api/decisions/ask` (existing) | unchanged | refuses a `request.` id (`invalid-request`): replies use the requests route |

New refusal codes: `request-unknown` (404), `request-done` (409). The requests route reads its
own body, since `id` is optional there and every other decisions POST requires one.

The workspace-stopped guard learns the new routes. `GET api/decisions/requests` answers with the
existing read wording ("… its Attention items are not read. Start it to see them."). A new request
or reply answers "… and this request was not sent. Start it, then send it again.", and Done answers
"… and this request was not ended. Start it, then press Done again."

**Wire types** (`packages/types/src/api.ts`, exported as types through `workspace-views/host.js`):

```ts
interface DecisionRequest {
  id: string;                          // request.<8 hex>
  qa: DecisionQaEntry[];               // its recorded questions and answers, as recordedEntries gives them
  waitingOn: 'owner' | 'architect';    // owner: its latest question has an answer
}
interface DecisionRequests {
  to: string | null;                   // 'main' when registered, else null
  workspaceName: string;               // for the form's label
  open: DecisionRequest[];             // not done, oldest first
}
// DecisionsDocument gains   requests?: DecisionRequests
// MachineDecisionsWorkspace gains   requests?: DecisionRequests   (independent of `open`, so a
//   workspace with no decisions file still carries its requests)
```

The document's `version` covers its requests, so a poll sees a change.

**Host** (`DecisionsViewHost`, both optional):

```ts
sendRequest?(r: { id?: string; text: string; requestId: string }): Promise<DecisionRequestResult>;
endRequest?(id: string): Promise<DecisionRequestResult>;
type DecisionRequestResult =
  | { kind: 'requests'; id: string; requests: DecisionRequests }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };
```

Without `sendRequest`, there is no form and no reply box. Without `endRequest`, there is no Done. The
dashboard's and the landing page's hosts implement both. `docs/workspace-views.md` documents them and
the routes.

(Named `request?` until Phase 5 of the plan: a host class may already have a member of that name as
a helper of its own, as the VS Code webview's host has, and the view would then take it for the
action and show a form that cannot send. `sendRequest` keeps an existing host working unchanged.)

**CLI:** `afx attention requests`. `afx attention answer` and `afx attention show` accept a request
id.

**Docs that teach architects:** `codev/resources/decision-protocol.md` and its twin in
`codev-skeleton/`, and the `afx` skill in both trees, gain requests: what one looks like, that it is
answered with `afx attention answer`, and `afx attention requests`.

## Success Criteria

- [ ] On the landing page, the owner chooses a workspace, types a request and presses Send. The
      request appears in the Requests group, and `main` receives one `REQUEST <id> #1` message
      through the inbox (its row reaches `delivered`).
- [ ] `main` answers with `afx attention answer <id> 1 …`, and the answer appears in the request's
      thread on the page within one poll. The request now counts as waiting on the owner.
- [ ] The owner replies in the request's card. `main` receives `REQUEST <id> #2`, answers it, and
      the answer appears in the same thread.
- [ ] The owner presses Done. The request leaves the landing page and the workspace tab, and
      `afx attention show <id>` still prints the whole thread marked "(done)".
- [ ] The same flow works from a workspace's own Attention tab with no selector.
- [ ] The selector offers only running workspaces with a registered `main`. With several, Send is
      disabled until one is chosen.
- [ ] `main` offline: the request is recorded, its thread says "Not yet with main: …", and it is
      delivered when `main` is back.
- [ ] A repeated press (same press id and words) records one request and sends one message.
- [ ] A press to a stopped workspace, or to one without `main`, is refused with the words kept.
- [ ] Answering or replying on a done request is refused `request-done` and records nothing.
- [ ] Done while `main` owes an answer sends `main` one `DONE <id>` line through the inbox. Done
      after `main`'s answer, and a repeated Done, send nothing.
- [ ] No route of this feature writes the decisions file. A workspace with no decisions file can be
      sent a request from the landing page and shows it there.
- [ ] Counts: the workspace view, the landing panel, its tree chips and its Overview count a request
      only while it waits on the owner, and the overview's `attention.waiting` does so where the
      workspace has a file.
- [ ] `afx attention lint` reports an item id starting `request.`. Such an item takes no question,
      and no request's thread is laid over it.
- [ ] A drawn request id that is already in use is drawn again (a test forces the collision).
- [ ] The owner can reply while `main` still owes an answer, and the request keeps waiting on
      `main`.
- [ ] `afx workspace remove` deletes the workspace's requests and Done rows.
- [ ] The embedding page's existing host (no `sendRequest`/`endRequest`) still compiles against the new
      `host.d.ts` and renders, with requests read-only.
- [ ] Unit tests cover the new table functions, the routes (each refusal), the overlay and its
      version, the counts, the lint and parser rule, the CLI output, and the views (form, selector,
      reply, Done, read-only without the actions).
- [ ] The acceptance path runs end to end in a browser against a scratch Tower (own port,
      `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, no IDE) with a stub
      `main` (a plain shell). Screenshots at phone width first, then desktop, are saved in
      `codev/reviews/2269-attention-page-send-a-request-/`.
- [ ] The dashboard browser suite (`dashboard-e2e.yml`) is dispatched on the branch before the
      `pr` gate, and the run is named in the PR.

## Constraints

- **The architect's prescribed design** (issue #2269) bounds this spec. Where this spec refines it,
  it says so (see "Where the code disagrees with the issue").
- **Reuse the question path.** The inbox and render gate (Spec 1313), `attention_thread`,
  `recordQuestion`, `recordedEntries`, the answer command and `Thread`. Invent as little as
  possible. No direct terminal write.
- **Rows are only added.** Done is a new row, never an update or a delete. Only workspace removal
  deletes, and only its own rows. Path canonicalization moves rows.
- **Host additions are optional** (`docs/workspace-views.md`, #2155). The embedding page keeps
  working unchanged until it adopts the form. `decisionsApi` stays 1.
- **Two trees:** the architect-facing docs change in `codev/` and `codev-skeleton/` alike.
- **Depends on Issue #2268** (folding and the pending word in `Thread.tsx`, builder air-2268),
  which merges first. This work merges main once it lands and draws requests with `Thread` as
  #2268 leaves it.
- **Migration number** in merge order. The PR says an install will run migration v32 (or the
  number it ends up with).
- **The PR lists what changed for the embedding page** (the architect relays it to that page's
  architect): every new or changed prop, host member, export, route, response field and refusal
  code of the views and their routes.
- **Testing rules (the architect's):** never the live Tower (port 4100). A trial Tower needs both
  `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, its own port, and no IDE.
  Never the real `codev/state/pending-decisions.md`, and never the live Machine Manager. No real
  codex, agy or claude as a test subject. No downloads. Heavy runs only when the 1-minute load is
  under 30. Nothing left running from the worktree or scratch folders when done.
- **Public text** (PR, commits, issue comments) carries no machine names, paths, session ids, load
  figures or other workspaces' item ids.

## Assumptions

- Issue #2268 merges before this work's PR, and its `Thread` keeps taking a `DecisionQaEntry[]`
  with no new required prop.
- `main` is "the architect registered as `main`" (`DEFAULT_ARCHITECT_NAME`), as `notifyHubOfRuling`
  and `questionRecipient` read it. A live terminal is not required to record a request.
- The landing page and the dashboard tab are served by the same Tower that serves the routes, so
  they are never older than it.
- The volume is small (a few requests a day per workspace), so listing open requests with a prefix
  match on `attention_thread`'s existing index is cheap enough for the 2 s poll.

## Solution Approaches

### Approach 1 (recommended): a request is a Tower-made thread in `attention_thread`; owner-side routes of its own; Done in a new insert-only table

As in Desired State. The architect's side reuses the answer and show commands and routes, which
branch on the `request.` prefix. The owner's side gets one route for words (new or reply) and one
for Done, both answering the workspace's open requests. That shape does not depend on the decisions
file.

- Pros: reuses the recording, delivery, delivery-state and rendering code whole. No change to
  `attention_thread`'s shape. An older Tower ignores the new table. Works for workspaces with no
  decisions file.
- Cons: a new table and migration, and new routes beside `ask`.
- Risk: low to medium. Most of the risk is in the views' wiring on two pages.

### Approach 2: record Done as a new `kind` in `attention_thread`

- Pros: one table, as "recorded as a row" might suggest.
- Cons: the kind is held by a `CHECK`, so widening it is a table rebuild (as v22/v25/v27/v31).
  Every reader of the rows (`recordedEntries`, `readThreads`' ordering, canonicalization's per-kind
  moves) must learn the new kind. An older Tower reading a newer database would take a `done` row
  for a question without a message.
- Rejected for the rebuild and the older-reader hazard.

### Approach 3: replies through the existing `ask` route

- Pros: an embedding page's existing `ask` would reply with no change.
- Cons: `ask` answers with the decisions document, which a workspace without a file does not have,
  and its contract (an id from the file, an item under `## Open`) would gain a second meaning.
- Rejected. The requests route answers with the requests, which every workspace has.

### Approach 4: write requests into the decisions file as items

- Rejected by the issue (asking or answering never writes the file). The file is the hub's.

### Approach 5: no new surface; the owner uses `afx send` or a conversation view

- Rejected: that is today's state, with no thread, no pending state and nothing on the Attention
  page.

## Where the code disagrees with the issue

1. **"The existing 'no secrets' note and check apply."** There is a note but no check. Spec 2209
   found a secret cannot be detected. This spec shows the note and applies the existing input
   checks (empty, length, send limit, repeated press). It adds no secret detector.
2. **"A workspace's own page … goes to that workspace's main."** A workspace's Attention tab exists
   only when its decisions file does. A workspace without one has no tab, so requests to it are made
   and read on the landing page. This spec does not make the tab appear for requests.
3. **"The owner replies … with the form an item already has."** The same box, but not the same
   route. Item questions go through `ask`, which answers with the file's document. Replies go
   through the requests route (Approach 3).
4. **"Counting what waits on the owner"** is applied where requests can be seen. A workspace-scoped
   count (`attention.waiting`, `openDecisions`) adds them only when it is about a workspace whose
   Attention view exists, as set out above.
5. **A prefix "the file's ids cannot take":** the parser accepts any token as an id, so the rule is
   enforced by the lint, and by the overlay keeping such an item out of the request path. The dot
   in `request.` keeps it clear of every protocol-shaped id.
6. **"An answer may itself be a question back":** the existing superseding rule (#2248) means a
   second answer to the same question replaces the first. `main` asks back inside its answer. The
   request's message says so.

## Open Questions

**Critical (block progress):** none. The design is prescribed, and each choice above has a default.

**Important (shape the design): answered by the architect, 2026-12-14:**

1. Should a workspace with no decisions file get an Attention tab while it has open requests?
   **No:** its requests are on the landing page only.
2. Should Done tell `main` when `main` still owes an answer? **Yes:** the one-line `DONE` notice
   (Desired State). No notice when `main`'s answer was the last entry.
3. Should the VS Code Attention panel's host gain `sendRequest` and `endRequest`? **Not in this
   issue:** it shows requests read-only.

The architect also agreed the `request.<8 hex>` id, the reserved-prefix lint, the new requests
route, the note without a check, and asking back inside the answer.

**Nice to know:**

- Whether requests should appear in `afx machine attention`'s output. Default: no; it prints items
  as today.
- Whether a done request should be reopenable. Default: no; Done is final, and `show` reads it.

## Test Scenarios

**Unit (Tower):**

1. Recording a new request: it gets a `request.` id and question 1. A repeated press (sequential and
   concurrent) returns the same id and saves one message. A reused press id with other words is
   refused. A forced id collision (an id generator that first returns a used id, whether by a
   thread row or a Done row) draws again.
2. A reply on an open request takes the next number, including while the latest question is
   unanswered. A reply on a done request is refused inside the transaction. A repeated reply press
   after Done answers as the first press did.
3. Done: adds one row, is idempotent, and refuses an unknown id. The notice is saved and offered to
   `main` only when the row is new and the latest question is unanswered. A failure to send it
   leaves the Done recorded and answered.
4. Answer route with a request id: records an answer from `main` and from another registered
   architect, refuses `request-done`, `request-unknown`, `question-unknown`, and refuses an answer
   `from` an unregistered name. It never reads the file (a workspace with no file and a broken
   decisions config still answers).
5. Thread route with a request id: open, then done. The file is not read.
6. `ask` refuses a `request.` id.
7. Requests route refusals: empty text, too long, over the send limit, `no-recipient`,
   `workspace-stopped`, malformed body, oversized body.
8. Overlay: `requests` on the document and on each machine workspace (including one with
   `open: null`). `version` changes when a request, an answer or a Done is added. `waitingOn` follows
   the latest question, including when `main` re-answers an earlier question after a newer one was
   asked.
9. Counts: `attention.waiting` with and without a file, and `openDecisions` null stays null.
10. Message text: heading, quoting, control characters removed, shell-word id, ends with the answer
    command, hint only on #1.
11. Lint and overlay: an item id starting `request.` is reported by the lint. The overlay gives it
    no recipient and no request's thread. The parser's output for it is unchanged.
12. Workspace removal deletes both tables' rows. Canonicalization moves `attention_request_done`
    rows.
13. Migration: v32 creates the table on an existing database. A fresh database gets it from
    `GLOBAL_SCHEMA`. The migration-number test passes.
14. CLI: `afx attention requests` output (none; waiting on `main`; waiting on the owner; ordering),
    `answer` success line for a request, and `show` "(done)".

**Unit (views):**

15. Form: label, selector contents (running, with `main`), the preselection rule, Send disabled until
    chosen, words kept on refusal, a new press id when the words or workspace change, the no-`main`
    line.
16. Requests group: oldest first, the waiting-on-owner count, the card (id, thread, reply box, Done),
    and read-only rendering when the host lacks `sendRequest`/`endRequest`.
17. A reply draft held when its request leaves, with the ended-request wording.
18. Landing panel: request rows, opening in place (a lone request opens), the menu listing a
    workspace that has only a request and narrowing them, tree and Overview counts.

**Browser (Playwright, scratch Tower, stub `main`), phone width first, then desktop:**

19. The acceptance path on the landing page: choose, send, `main` receives (the inbox row
    delivered, the message in the stub's terminal), the answer appears, reply, second answer,
    Done.
20. The same from a workspace's Attention tab.
21. `main` stopped: the held line shows, then delivery after `main` starts.
22. A workspace with no decisions file: sent and shown on the landing page.

**Non-functional:** the poll stays one request per 2 s per view (the requests travel inside the
existing reads). The new list query is bounded by one workspace's rows.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The owner types a secret into a request | Low | High | The note under the form and in each card, and the protocol's rule. It cannot be enforced (Spec 2209). |
| Done pressed by mistake (phone) | Medium | Low | The button is separate from Send and is never the form's submit. `afx attention show` still reads the thread. The owner can start a new request. |
| `main` answers in its terminal instead of with the command, so the owner never sees it | Medium | Medium | Every message ends with the command, and the protocol doc teaches it. The thread keeps saying "waiting for main". |
| Migration number taken by another merge first | Medium | Low | Renumber on merging main. The existing migration-number test fails a duplicate. |
| Conflicts with Issue #2268's `Thread.tsx` changes | High | Low | Merge main when #2268 lands. Requests only consume `Thread`. |
| Counts drift between surfaces | Medium | Medium | One shared predicate (`waitingOn === 'owner'`) used by every count. Unit tests per surface. |
| An embedding page breaks on the new optional field or host types | Low | Medium | Fields and actions optional, and a type test that the old host shape still satisfies `DecisionsViewHost`. |
| The poll gets slower with many done requests | Low | Low | Open requests only. Done rows are excluded by the primary key lookup. |

## References

- Issue #2269 (this), Issue #2268 (thread folding, pending word), Issue #2248 (superseded answers)
- Spec 2209 (Attention tab, questions on items), Spec 1819 (Decisions tab), Spec 2045 (landing
  page), Spec 1313 (inbox-first delivery), #2155 (the shipped `workspace-views/` folder), #2156
  (nothing read of a stopped workspace)
- `codev/resources/arch.md`: Attention View, `attention_thread`, Message Delivery
- `docs/workspace-views.md`
- `packages/codev/src/agent-farm/servers/decisions/thread.ts`, `routes.ts`;
  `packages/codev/src/agent-farm/db/attention-thread.ts`;
  `packages/codev/src/agent-farm/commands/attention.ts`;
  `packages/workspace-views/src/components/DecisionsView.tsx`, `decisions/Thread.tsx`,
  `decisions/AskForm.tsx`; `apps/web/src/machine/DecisionsPanel.tsx`
