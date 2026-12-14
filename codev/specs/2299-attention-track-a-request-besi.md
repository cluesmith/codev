# Specification: Attention: Track a request (beside Done), a collapsed Tracking list, and a line to the Machine Manager

## Problem Statement

On the Attention page a request the owner sent to a workspace's `main` architect (Spec 2269) has
one way to leave the list: **Done**, which ends it. Often that is the wrong word. The architect has
answered, the owner has what they need for now, and they still want to see what comes of it. Today
they either end the request and lose sight of it, or leave it in the open list, where it counts as
waiting on them although nothing waits.

The owner's request, through the Attention page:

> Done isn't quite the right option for the attention interface. There should be a track button as
> well that notifies the machine manager that I want to keep an eye on what happens next. At the
> bottom of the attention page there should be a collapsed tracking list.

Who is affected: the owner; the Machine Manager, which is told; each workspace's `main`, whose next
answer brings a tracked request back; anyone reading the Attention view (the dashboard tab, the
landing page, the VS Code panel, a page that embeds the shipped `workspace-views/` folder).

## Current State

- **A request** is a thread in `attention_thread` under a Tower-made id `request.<8 hex>`. The
  owner's words are its questions, the architects' its answers. It waits on the owner when its
  latest question has an answer (`waitingOn: 'owner'`), otherwise on the architect.
- **Done** adds one row to the insert-only table `attention_request_done` (migration v32). The
  request leaves every view, and takes no more answers or replies. If `main` still owed an answer it
  is sent one `DONE <id>` line through the inbox.
- **Open requests** travel as `DecisionRequests.open`, inside `GET api/decisions`, each workspace of
  `GET /api/machine/decisions`, and the requests routes. Every surface counts from that list: the
  workspace view's "N waiting", the landing page's panel, menu, tree chips and Overview. Tower's own
  counts (`attention.waiting`, `openDecisions`) apply the same rule to the stored rows.
- **The card** holds the request's id, title, folded thread, reply box and Done.
- **The Machine Manager** (Spec 2041) is addressed in machine scope (`workspace_path` null, agent
  `manager`). Mail to it goes through the inbox and the render gate like any other. Nothing on the
  Attention page reaches it today.
- **`afx attention requests`** lists a workspace's open requests. There is no command to end or set
  aside one.

## Desired State

### Track, on the card

- A request in the open list shows **Track** beside Done: the same button, the same size, in the same
  row, with Done where it is today and Track before it. Nothing else is added to the card of a
  request that was never tracked.
- Pressing it says "I have what I need for now, and I want to see what comes of it". The request
  leaves the open list and goes to the Tracking group. No reload and no confirmation. While the press
  is in flight both buttons and the reply's Send are disabled and the button reads "Tracking…". A
  refusal or a transport failure shows where Done's shows today, and the request stays where it was.
- Track can be pressed on any open request, answered or not.
- A reply typed but not sent stays in the request's box, in whichever list the request is.

### What tracked means

- **Set aside.** A request is set aside from the moment it is tracked until an architect answers it
  again. Set aside, it is in the Tracking group, not in the open list. It counts in neither the
  waiting count nor, when #2295 adds it, the responding count.
- **Still alive.** An architect can still answer, and the owner can still reply from the Tracking
  group. The owner's reply goes to `main` as today and leaves the request set aside: the owner's own
  words are not news to them.
- **A new answer brings it back** to the open list, whoever answers and whichever question it
  answers. It is then judged as any open request is: it waits on the owner when its latest question
  has an answer, which is the ordinary case. (If the owner had replied, and the new answer is to an
  earlier question, it is back in the open list but still waiting on the architect, by today's rule.)
- **It keeps its mark.** A request that came back says "Tracked" beside its id on the card, and
  offers Track and Done as any open request does. Track again sets it aside again.
- **Done ends it** from either list, exactly as today. There is no separate way to stop tracking.

### The rule, and why it is stated this way

Issue #2299 asks for the rule "a new answer brings it back" and for a better one if there is one. The
rule stands, with one refinement: **a press of Track covers the answers the owner had been shown, not
those that exist when the press arrives.** The page sends how many answers it was showing. A request
is set aside while it has no more answers than its latest Track covered.

- An answer that arrives between the page's last read (up to 2 s old) and the press is therefore not
  hidden: the press is recorded, and the request stays in the open list with the new answer and its
  mark. Without this, the one answer the owner asked to see would go into a collapsed list unseen.
- Nothing has to change when an answer arrives. "Set aside" is worked out from rows that are only
  ever added, so there is no flag to clear and nothing to get out of step.
- A repeated press (a double tap, a retry after a lost reply) covers the same answers, so it records
  nothing and tells nobody again.

### The Tracking group

- At the bottom of the Attention page, collapsed by default, its heading "Tracking" with the number of
  requests set aside. With none it is not shown. Open or collapsed is not remembered across a reload.
- Opening it shows each request set aside, oldest first: its title, its folded thread, the reply box
  and Done. It offers no Track, since the request is tracked already.
- **On a workspace's Attention tab** it is below the item groups and directly above the existing
  collapsed "Closed" list: what is alive is above what is finished.
- **On the landing page** it is the last thing in the Attention panel and covers every running
  workspace. Each request is the row the Requests group uses (its workspace, title and age) with its
  card already open under it, so one press on the group shows everything; a row can be folded. The
  panel's workspace menu narrows the group as it narrows the rest, and a workspace with only a
  tracked request is in the menu, with a count of 0.
- With nothing open but something tracked, the page says "Nothing needs your attention.", which is
  true, above the Tracking group. A tracked request does not count as the list's only row for the
  rule that opens a lone row.

### Telling the Machine Manager

- **Pressing Track** sends the Machine Manager one line:

  `TRACK request.3f9a2c1b in codev, "Look into the failing build": the owner wants to keep an eye on what happens next.`

- **Done on a request that was ever tracked**, set aside or back in the open list, sends:

  `DONE request.3f9a2c1b in codev, "Look into the failing build": the owner ended this request, so there is nothing more to keep an eye on.`

- Each is framed `[USER via Attention tab → manager]`, as the owner's other words from this page are,
  and goes through the inbox and its render gate. Nothing is written to a terminal directly.
- `in codev` is the name the workspace is addressed by (`afx workspace list`), so the Machine Manager
  can use it in an address; where it has none, its directory name. The title is the first line of the
  owner's first words, with control characters removed, cut to 120 characters with "…" when longer.
- The mark and its line are saved in one transaction, both or neither; so are a tracked request's Done
  and its line. Delivery is attempted after the page has its answer.
- **If no Machine Manager is running** (stopped, starting, failed, at a prompt, or turned off) the
  press works the same and the line waits in the inbox, as `no-live-pty` or `busy`. It is delivered
  when a Machine Manager next reaches its prompt. This differs from `afx send manager`, which refuses
  mail to a Machine Manager that is turned off; the issue asks for the press to work and the message
  to wait.
- **No architect is told the line is stuck.** When mail to the Machine Manager is held for long, Tower
  tells its senders, falling back to the sender's workspace architect. The owner's press has no agent
  behind it, so an architect would be told of "a message you sent" that it did not send. Tower leaves
  the Attention page's lines out of that notice.
- What the Machine Manager does with the line is #2296's, and its role text does not change here.
- The existing `DONE <id>` line to `main`, when `main` still owes an answer, is unchanged and
  independent. `main` is not told a request was tracked.

### Command line

- `afx attention track <request-id>` (new) tracks one, covering every answer recorded so far. It runs
  from any terminal in the workspace, and says where the request now is. On one already set aside it
  changes nothing and says the same.
- `afx attention requests` lists those set aside too, under a "Tracking" heading after the open ones,
  each with the same line an open one has (so an architect still sees an answer it owes) and when it
  was tracked. With none open but some tracked it says "No open requests." and then lists them.
- `afx attention answer` and `show` are unchanged and work on a tracked request.

### Edges

| Situation | What happens |
|---|---|
| Answer races Track | Whichever commits first. The press covers only the answers the page showed, so either way the request is in the open list with the new answer. |
| Done races Track | Done first: Track is refused `request-done`, nothing is recorded or sent. Track first: both stand, and the Machine Manager gets both lines. |
| Track pressed twice, or sent again after a lost reply | The first records and sends. The second answers the same, records and sends nothing. |
| A stale page presses Track, covering fewer answers than a Track already recorded | Answered as already tracked. Nothing is recorded or sent. |
| Page claims more answers than are recorded | `invalid-request`. |
| Same architect gives the same answer to the same question again | Not a new answer (today's rule: nothing is recorded), so the request stays set aside. |
| A further answer to a question already answered | A new answer: the request comes back. By today's rule (#2248) the earlier answer shows as superseded, so an architect reporting progress writes the whole state in it. The decision protocol says so. |
| Unknown request, or an item's id | `request-unknown` (404); `invalid-request` (400). |
| `main` not registered | Track works: it needs no recipient in the workspace. The reply box says so, as today. |
| Workspace stopped | The press is refused `workspace-stopped`: "… and this request was not tracked. Start it, then press Track again." Its tracked requests leave the landing page with the rest of its Attention, and return, still tracked, when it starts. |
| Tower restarts | Marks and lines are in `global.db`. Held lines are offered again by the existing drainer. |
| Saving the line fails | The press fails as a whole: nothing recorded, the card shows the failure. |
| Delivery fails after the press | Logged; the line stays held. |
| Workspace has no decisions file | Track works, and the request shows on the landing page, as requests do there. |
| Workspace removed | Its Track rows are deleted with its other request rows. Lines already in the Machine Manager's inbox stay, as any sent message. |
| Path respelled (Windows boot canonicalization) | Track rows move with the workspace; a row both spellings hold is kept once. |
| Many presses while the Machine Manager is away | One line each, in order. They are not merged here; merging bursts is #2296's. |

### Mixed versions

| Who is older | What happens |
|---|---|
| Tower (no `tracked` in its answer), newer views | No Track button and no Tracking group, even where the host could send one. |
| Views in an embedding page, newer Tower | It reads only `open`: requests set aside are not shown there until it updates, and its counts are right. A reply being typed there on a request tracked elsewhere is held with "This request was ended, so your reply was not sent."; it can be copied. |
| Host without `trackRequest`, newer views | No Track button. The Tracking group shows, with Done and the reply box as far as the host provides those. |
| VS Code's Attention panel | Gains no action here: it shows the Tracking group read-only, as it shows requests today. |
| Another Tower's read | No requests at all, as today. |
| An older Tower on a database that has the new table | Ignores it: tracked requests show as open. |

### Contracts

**Table** (the next free migration number when this merges; v33 today. #2294 may also add one, and
whichever merges second takes the next):

```sql
CREATE TABLE IF NOT EXISTS attention_request_tracked (
  workspace_path TEXT NOT NULL,
  item_id TEXT NOT NULL,      -- the request's id, as in attention_thread.item_id
  answers INTEGER NOT NULL,   -- how many of its answers this press covers
  at INTEGER NOT NULL,        -- epoch ms
  PRIMARY KEY (workspace_path, item_id, answers)
);
```

Rows are only added. A request is set aside when it has a row, is not done, and its recorded answers
(superseded ones included) are no more than the highest `answers` of its rows.

**Route** (under `/workspace/<enc>/`, behind the workspace-stopped guard):

| Route | Body | Success |
|---|---|---|
| `POST api/decisions/requests/track` | `{ id: string, answers?: number }`; `answers` is a whole number from 0, how many of the request's answers the page was showing; absent, all recorded so far | `{ ok: true, id, requests: DecisionRequests }` |

No new refusal code: it answers `invalid-request`, `request-unknown`, `request-done` and
`workspace-stopped`. `GET` and `POST api/decisions/requests`, `…/requests/done`, `GET api/decisions`
and `GET /api/machine/decisions` carry the new fields below; nothing else in them changes.

**Wire types** (`@cluesmith/codev-types`, exported as types through `workspace-views/host.js`):

```ts
interface DecisionRequest {      // existing, plus:
  trackedAt?: string;            // when it was last tracked (ISO-8601 UTC); absent when it never was
}
interface DecisionRequests {     // existing, plus:
  tracked?: DecisionRequest[];   // set aside, oldest first; [] when none; absent from an older Tower
}
interface DecisionsRequestTrackBody { id: string; answers?: number }
```

`open` keeps its name and narrows to what its readers take it for: the requests in the open list. A
request is in `open` or in `tracked`, never both. The document's `version` covers both lists, so a
poll sees every change. `decisionsApi` stays 1.

**Host** (`DecisionsViewHost`, optional):

```ts
trackRequest?(body: DecisionsRequestTrackBody): Promise<DecisionRequestResult>;
```

Without it there is no Track button. The dashboard's and the landing page's hosts provide it.

**Shipped `workspace-views` package.** Every addition is optional for an existing host. The PR lists
each new host member, export, prop, route, field and refusal code.

**CLI:** `afx attention track <id>`; the "Tracking" part of `afx attention requests`.

**Docs, in both trees:** the decision protocol's section on requests (what tracking is, and that a
further answer brings the request back), the command reference, the `afx` skill copies, and
`docs/workspace-views.md`.

## Success Criteria

- [ ] On the landing page, Track on an answered request moves it to the collapsed Tracking group, the
      waiting count drops by one, and the Machine Manager's inbox holds one `TRACK` line naming the
      workspace, the request's id and its title. No reload.
- [ ] The same from a workspace's own Attention tab.
- [ ] Opening the group shows each tracked request's title, folded thread, reply box and Done.
- [ ] A new answer on a tracked request brings it back to the open list, counted as waiting on the
      owner, marked "Tracked", with Track and Done. No reload.
- [ ] Track again sets it aside again and sends another `TRACK` line.
- [ ] Done on a tracked request, from either list, ends it as today and sends the Machine Manager one
      `DONE` line. Done on a request never tracked sends the Machine Manager nothing.
- [ ] A tracked request counts in no waiting count: the workspace view, the landing panel, its menu,
      tree chips and Overview, `attention.waiting`, `openDecisions`. One the architect still owes an
      answer is not in `open` either, so #2295's responding count leaves it out.
- [ ] The owner can reply on a tracked request. `main` gets the reply, and the request stays tracked.
- [ ] An answer the page had not shown when Track was pressed keeps the request in the open list.
- [ ] A repeated press records and sends nothing.
- [ ] With no Machine Manager running, Track works and the line is held. It is delivered when one
      starts. No architect is sent a held-mail notice about it.
- [ ] The line reaches the Machine Manager framed as the owner's, through the inbox and the gate.
- [ ] `afx attention track <id>` and `afx attention requests` do what is said above.
- [ ] An embedding page's existing host compiles against the new declarations and renders unchanged.
      A document without `tracked` shows neither Track nor the group.
- [ ] `afx workspace remove` deletes the workspace's Track rows.
- [ ] Unit tests cover storage, the route and each refusal, the messages, the counts, the views, the
      landing list and the CLI. A browser suite runs the path at phone width first, then desktop, on
      a scratch Tower.
- [ ] Screenshots, phone width first: the button, the collapsed group and the opened group, in
      `codev/reviews/2299-attention-track-a-request-besi/`.
- [ ] The dashboard browser suite (`dashboard-e2e.yml`) is dispatched on the branch before the `pr`
      gate, and the run is named in the PR.

## Constraints

- **The architect's prescribed design** (issue #2299) bounds this spec. The issue has no "Baked
  Decisions" section. Where this spec adds to the design, it says so.
- **One more control.** Track, the same size and place as Done, and the collapsed group. No panel, no
  setting, no confirmation.
- **Inbox first** (Spec 1313): every line to the Machine Manager is a saved row offered through the
  gate. Lock order and the gate are not touched.
- **Machine scope is not a workspace:** the line's row has `workspace_path` null and is matched by the
  null-safe scope rule every reader already uses.
- **Rows are only added.** Only workspace removal deletes them, and only its own; canonicalization
  moves them.
- **Host additions are optional** (#2155). `decisionsApi` stays 1.
- **Two trees:** architect-facing docs change in `codev/` and `codev-skeleton/` alike.
- **Not built here:** anything the Machine Manager does with the line, and any notification to the
  person (#2296); Stuck items (#2294); the Responding count (#2295).
- **The PR says** where this meets #2294, #2295 and #2296, the migration number, and what changed for
  the embedding page.
- **Testing rules (the architect's):** never the live Tower. A scratch Tower has both
  `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, its own port and no IDE. Never
  the real `codev/state/pending-decisions.md`, and never the live Machine Manager. No real codex, agy
  or claude as a test subject. No downloads. Heavy runs only when the machine's 1-minute load is under
  30. Nothing left running when done.
- **Public text** carries no machine names, paths, session ids, load figures or other workspaces' item
  ids.

## Assumptions

- Spec 2269 is merged as it stands on this branch's base.
- The Machine Manager is on record whenever Tower runs one, and a machine-scope row for `manager` is
  delivered by the existing drainer once it has a terminal at a clean prompt.
- The volume is small: a few tracked requests per workspace.
- Who may press Track is who may press Done: anyone who holds this Tower's key. An agent that runs
  `afx attention track` does it for the owner, as it would pass on any word of theirs, and the line
  reads the same. No new trust is added.

## Solution Approaches

### Approach 1 (recommended): an insert-only row per press, saying how many answers it covers

As in Desired State. "Set aside" is derived, and travels as a separate optional list beside `open`.

- Pros: nothing is updated when an answer arrives, so the answer path is untouched. Repeats are
  harmless by the primary key. An unseen answer is never hidden. Every present and future count that
  reads `open` is right without knowing of tracking, #2295's included.
- Cons: a new table and migration. A page that reads only `open` does not show tracked requests.
- Risk: low.

### Approach 2: a mark with a time, set aside until an answer later than it

- Pros: simpler to say.
- Cons: compares clocks: an answer in the same millisecond is ambiguous, and an answer recorded just
  before a press but not yet shown is hidden in a collapsed list. Needs a press id to make a repeated
  press harmless.
- Rejected: it loses the one thing the owner asked to see.

### Approach 3: a flag on the request, cleared by the answer

- Cons: a request has no row of its own, only its thread's. The answer transaction would have to clear
  the flag, so every path that records an answer must know of tracking. It is an update, against
  "insert-only where possible".
- Rejected.

### Approach 4: keep tracked requests in `open` with a flag

- Pros: an older embedding page would still show them.
- Cons: it would show them as open and count them as waiting. Every reader of `open` (seven counts
  today, more with #2295) would have to learn to leave them out, and one that forgot would count them.
- Rejected.

### Approach 5: end the request with Done and let the Machine Manager watch

- Rejected: an ended request takes no answer, so nothing could bring it back.

## Open Questions

**Critical:** none.

**Important** (each has a default, taken here):

1. Should the Machine Manager's line be kept when it is turned off by its settings? **Default: yes, it
   waits**, as the issue says. The cost is that lines pile up in the inbox of a Machine Manager nobody
   starts. `afx inbox` lists them only in the Machine Manager's own terminal; `afx inbox dismiss <id>`
   dismisses one from anywhere.
2. Should the row on the landing page say "Tracked" too, for a request that came back? **Default: no**,
   only its card, to add as little as possible.

**Nice to know:**

- Whether `main` should be told its request is tracked. Default: no; `afx attention requests` shows it.
- Whether the Tracking group should show the newest first. Default: oldest first, as everywhere else.

## Test Scenarios

**Unit (Tower):**

1. Track: records one row and saves one message. A repeat, sequential or concurrent, and a press that
   covers fewer answers than one recorded, record and save nothing. Unknown, ended and item ids are
   refused; more answers than recorded is refused.
2. Set aside: after Track; not after an answer recorded since; again after Track again; after the
   owner's reply, still; with an answer recorded but not covered by the press, not.
3. A repeated identical answer leaves it set aside; a superseding answer brings it back.
4. Done on a tracked request, set aside or returned, saves the Machine Manager's line in the same
   transaction; on one never tracked, none; repeated, none. `main`'s own DONE line is unaffected.
5. A failure while saving the line leaves no row.
6. `open` and `tracked` in every read; `trackedAt`; `version` changes on Track and on the return.
7. Counts: `attention.waiting` and `openDecisions` leave tracked requests out.
8. Messages: one line whatever the title holds; control characters removed; a long title cut; the
   workspace's address name, and its directory name where it has none; the frame.
9. Machine Manager absent, off, stopped: the press succeeds and the row is held. The held-mail notice
   tells no architect about it, and still tells an agent whose own mail waits beside it.
10. Workspace stopped: the Track wording. Removal deletes the rows. Canonicalization moves them.
11. Migration on an existing database and on a fresh one; the migration-number test.
12. CLI: `track` (set aside, unknown, ended), `requests` with tracked ones and with none.

**Unit (views and landing page):**

13. Track shows only with `trackRequest` and a Tower that sends `tracked`. It sends the number of
    answers shown. In flight, both buttons and Send are disabled. A refusal shows.
14. The Tracking group: absent with none, collapsed, its count, its cards without Track, read-only
    without the host's actions. A typed reply survives the move in both directions.
15. A request that came back shows its mark, Track and Done.
16. Landing: tracked rows across workspaces, narrowed by the menu, open under an opened group, foldable,
    not counted, and not taken for the lone row.

**Browser (scratch Tower, stand-in `main`), phone width first, then desktop:**

17. Landing page: send, answer, Track; the count drops, the group is collapsed with 1, the inbox holds
    the line; open it; reply from it; a new answer brings it back marked; Track again; Done from the
    group.
18. The same from a workspace's tab.
19. A stand-in Machine Manager started after the press receives the held line.

**Non-functional:** no new poll. The tracked list is read in the query that reads open requests, with
one more bounded lookup per workspace.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Track pressed for Done, or the reverse, on a phone | Medium | Low | Done stays where it is, Track is separated from it by a gap. Track is undone by the next answer, or by opening the group. |
| `main` never answers again, so nothing comes back | Medium | Medium | That is what telling the Machine Manager is for (#2296). The group's count stays in view. The decision protocol tells architects a further answer brings it back. |
| Conflicts with #2294 and #2295 on the same page | High | Low | `open` keeps its meaning, so their counts need nothing from this. The group is a separate block at the bottom. Merge main before the PR. |
| Migration number taken first | Medium | Low | Take the next free one on merging main; the existing test fails a duplicate. |
| Lines pile up for a Machine Manager nobody runs | Low | Low | One per press, each short. #2296 settles merging. |
| #2296 also tells the Machine Manager of an ended request | High | Low | Named in the PR: #2296 should send through, or replace, these two lines rather than add a second. |

## References

- Issue #2299 (this); #2294 (Stuck items), #2295 (Responding and Waiting), #2296 (the Machine
  Manager's notifications)
- Spec 2269 and its PR #2285 (requests), Spec 2209 (questions on items), Spec 2041 (the Machine
  Manager), Spec 1313 (inbox-first delivery), #2248 (superseded answers), #2155 (the shipped views)
- `docs/workspace-views.md`; `codev/resources/arch.md` (Attention View, Message Delivery)
