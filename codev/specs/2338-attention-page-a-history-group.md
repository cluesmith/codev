# Specification: Attention page: a History group with the last 50 topics, expandable, with a filter over all of them

## Problem Statement

The Attention page shows what waits on the owner now. Once an item is ruled or a request is done, it leaves
the page. Today the only way to see it again is a command, `afx attention history` (Spec 2303), which the owner
does not use from his phone.

The owner asked for it twice:

> I decided I do want a history on the attention page that has the last 50 discussion topics.

And, looking at the page's Closed list on 2026-12-15:

> The history items should be expandable similar to the top one. It should show a max of the 50 large decisions
> and it should have a filter/auto complete that searched over all of thrm

("large" is read as "last".) This reverses his earlier answer on #2303 ("It does not have to be visible in the
ui."), on which a History group was taken out of that work.

Who is affected: the owner, who opens the Attention page from a phone through Codev Cloud's tunnel, and anyone
who installs Codev and uses the Attention page.

## Current State

- **The Closed list.** At the bottom of a workspace's Attention page is a collapsed group, **Closed**: the
  decisions file's `## Ruled` section rendered as written, one line an item. A line is what the architect wrote
  when the item left (`- **ops-7** · <title> → CLEARED …`); the item's text, its questions and answers and the
  owner's full ruling are not there. Requests the owner marked Done are not in it at all.
  (`packages/workspace-views/src/components/DecisionsView.tsx`, the `<details>` whose summary is "Closed".)
- **The kept log** (Spec 2303, merged). Tower keeps, for each item it read, every text it had, each ruling with its
  time and route, when it left the open list and its line in `## Ruled`. Requests and their threads are kept
  in `attention_thread`, and Done in `attention_request_done`. Nothing is deleted.
- **The log is young.** It holds only what Tower read since the version that added it was installed, on this
  machine the evening of 2026-12-14. Every item closed before that exists only as its one line in `## Ruled`.
  An empty History is what a log-only group would show the owner first.
- **The log's read is machine-wide.** `GET /api/machine/attention-history` answers every workspace, removed
  ones too, and the whole export. It is refused through Codev Cloud's tunnel (`NOT_OVER_TUNNEL`), so a page
  opened from the phone cannot use it.
- **The workspace's decisions routes** (`/workspace/<enc>/api/decisions…`) are what the Attention page reads and
  rules through, and they work through the tunnel. Every one refuses a stopped workspace before anything is
  read (#2156).
- **Two pages show Attention.** A workspace's own page (the dashboard's Attention tab, and the VS Code panel,
  both drawing the shared `DecisionsView`) shows open items as full cards and has the Closed list. The
  machine-wide Attention view lists every workspace's items as rows with a chevron that open in place to the
  same card; it has no Closed list.

## Desired State

### In one paragraph

The owner opens a workspace's Attention page on his phone. At the very bottom is **History**, closed. He opens
it: the last fifty topics that ended there, newest first, each a row with its title, how it ended and when. He
taps a row's chevron and the item opens in place as the card he ruled on, with its pictures, its questions and
answers and his ruling, and nothing he can press. Older items, closed before the history was kept, are there
too, each as its one line. He types "backup" in the one box at the top: the list narrows to the topics that
mention it, the oldest of them months back, and the titles that hold the word drop under the box. He taps one,
and that topic is shown, open. He clears the box and the last fifty are back.

### 1. The group

- **One group, "History"**, at the very bottom of a workspace's own Attention page, where Closed is today, below
  Tracking. **It replaces the Closed list.** No other page changes: the machine-wide Attention view gains
  nothing (the architect's decision, in the issue).
- **Closed by default**, on every load. It is never remembered open. It has no count, and adds nothing to the
  page's own count or to any badge.
- **Read when opened**, and again, while it stays open, whenever the page's document changes (an item or a
  request left, or anything else in the file or its threads). It is not polled otherwise, and nothing is read
  while it is closed.

### 2. What is a topic

A topic is anything discussed on the page that has ended:

| Topic | Comes from | How it ended | When |
|---|---|---|---|
| **An item that left the open list** (decision, task, information, operational) | The kept log | The word that stood under the word line when it left; with none, the first line of the comment that stood there; with nothing Tower saw, "closed" | The ruling; for "closed", when it left |
| **A request the owner marked Done** | The kept log (`attention_thread`, `attention_request_done`) | "done" | Done |
| **A line of `## Ruled` the log does not hold** | The decisions file, read when History is | Whatever the line says | Whatever the line says |

Ruled items and done requests are in one list (the architect's decision, in the issue). The first two rows are
what `afx attention history` lists for the workspace, with the same words and times (an item still open,
ruled or not, is not a topic). The third is what makes History whole for what ended before the log existed.

**A line the log holds** is shown as its item, never twice. Which lines the log holds is decided by the log's own
rule for closing lines (Spec 2303, `takeClosingLines`): for each id, a closed entry keeps the line it holds if
the file still has it; one whose line has grown (`→ DONE …` added) takes the line that begins with it; an entry
with none takes the newest line left. History applies that rule, in memory, to the file as it reads it, and
writes nothing. So History and the log never disagree about which item a line belongs to.

**A History read writes nothing**: no row and no file. It reads the decisions file as `GET …/api/decisions`
locates and contains it, but, unlike that read, does not tell the log what it read (Spec 2303's recorder). The
log keeps being fed by the page's own reads, every 2 seconds while the page is shown.

**A line** is each top-level line of `## Ruled` that is not blank, with the indented lines that continue it, as
today's Closed list shows them. One that begins `- **<id>**` has that id; any other has none and is never held.
Nothing in `## Ruled` that Closed shows today goes missing from History.

**Only this workspace's.** Topics are read by the workspace's own key, exactly. A removed workspace's kept rows
(`removed:<uuid>`) are never answered, even when it had this path: a workspace made again at a path starts with
an empty history, as Spec 2303 promises.

### 3. The order and the fifty

- **Kept topics first, newest first**, in the order `afx attention history` lists them (by their time; equal
  times, items before requests, then the later row first).
- **Then the lines, in the file's order**, which is newest first by the decision protocol.
- **At most fifty**, with no paging and no count of the rest. The answer says whether there were more. With the
  box empty, nothing more is said: its placeholder, "Search all history", already says the box reaches the rest.
  With text in the box and more than fifty matches, one line under the list says *"More match than these fifty:
  add a word to narrow them."* Without it, a search matching fifty kept topics would hide every older line that
  also matches, with nothing on screen to say so.

Lines go after kept topics because a line has no time Tower can trust: the protocol's lines carry a time of day
that may have no date, and some carry none. Every line the log does not hold closed before the log existed,
except an item filed and closed while nothing read it (Spec 2303, "What is not captured"); such an item is
shown, but lower than its time would put it.

### 4. A row

- **A kept topic's row**: a chevron, the title, how it ended (a word in code type, or "closed", or "done") and
  when, as a short date and time in the viewer's own zone. The title and the chevron both open it. A title that
  is empty (a heading that is an id alone) is the id.
- **A line's row**: the line as written, its continuation lines with it, rendered as markdown by the views' own
  renderer as today's Closed list renders the section, with no chevron. Each line is its own row, so where Closed
  drew one list, History draws one row a line, ruled off as the other rows are. Above the first line row, one
  note: *"Kept only as their line in the decisions file: nothing more to open."* That note is what says plainly
  that there is nothing more, once for all of them.
- **At phone width (390 px)** a row wraps its title; how it ended and when sit on a line under it. Nothing
  scrolls sideways.

### 5. A row opened

It opens in place, under its row, the way a row of the machine-wide Attention view does: the chevron turns, and
the card is drawn below. Several can be open at once. The card is fetched when the row is opened, and is shown
as it was then until the row is closed.

- **An item**: the card the open item had, drawn from the text it had when it left: its id and stamp, its
  question, its body with its pictures, its questions and answers (folded as on an open card), its options; then
  the ruling: "Ruled `<word>`" (or "Comment", with no word), when, and where ("on the Attention page" or "in the
  file"), with the text that stood under the word line, verbatim; or, for "closed", "Closed with no word Tower
  saw" and when it left. Then its line in `## Ruled`, when the log has one, as written.
- **A request**: the card it had, with its whole thread (folded as on an open card), and "Done" with when.
- **Pictures** load through the workspace's image route, as an open card's do. The log keeps an image's name and
  path, not the image (Spec 2303); one deleted since shows the card's existing "not loaded" note.
- **Read-only.** A History card has no ruling form, no question box, no reply box, no Track and no Done; the only
  control in it is the fold of its questions and answers. What makes it so is that History draws its cards
  without any of the page's actions: it never hands them the ruling handlers or the draft store. `writable: false`
  on the item is true but is not the mechanism: an open card shows its question box on an item it cannot rule
  on, until a ruling stands, and a "closed" item has none. Tower enforces the same on its side: ruling and asking
  act only on an item that is open in the file, and a reply on an ended request is refused (`request-done`).
  Nothing in History can be ruled, answered or reopened.

### 6. The filter

- **One box at the top of the group**, placeholder *"Search all history"*, at most 200 characters. Nothing else:
  no date pickers, no kind switches, no counts.
- **It searches every topic, not only the fifty shown.** The search runs on Tower: the page sends the box's text
  and gets back at most fifty matches. The page never loads the whole log.
- **What matches.** The box's text is split at spaces; a topic matches when every word appears in it, anywhere
  (a word may be part of a longer one), in any order, with case ignored (as JavaScript's `toLowerCase` folds it,
  so for every script that has case). That rules out SQLite's `LIKE` and `lower`, which fold A to Z alone: the
  matching is done in Tower's JavaScript, over every topic of the workspace. Searched:
  - a kept item: its id, its title, how it ended, the text it had when it left, every ruling that stood under its
    word line, its line in `## Ruled`, and its questions and answers;
  - a done request: its id, its title, and every message of its thread;
  - a line: the line.
- **As the owner types**, the list narrows to the matches, in the order of section 3, at most fifty. The page asks
  after a pause of a quarter of a second, and shows only the answer to what the box holds now.
- **Suggestions are the matching titles.** While the box has focus and text, up to eight titles drop under it:
  those of the matches whose title or id holds every word, in the list's order, each with its date when it has
  one (a line has none). Lines are suggested like any topic: a line's title is its first line. Arrow keys move
  through them, Enter or a tap chooses, Escape or a tap elsewhere closes them.
- **Choosing one shows that topic**: the box takes its title, and the list shows that one topic alone: a kept
  topic open, a line as its row, since it has nothing to open. Typing in the box again goes back to the
  narrowing list.
- **The box never sends more than 200 characters.** A chosen title longer than that is cut to its first 200 in the
  box; a cut word still matches, since a word may be part of a longer one.
- **No match** says *"Nothing matches “<text>”."*
- **Cleared** (emptied, by the box's clear button or by deleting), the list is the last fifty again.
- **Closed and opened again**, the group keeps what it held: the box's text, a chosen topic, the rows that were
  open. It is read again on opening, as on the first. A reload starts afresh: closed, the box empty.
- **While a chosen topic is shown**, a change to the page's document does not replace it: it has ended, and is
  shown by its key. The list read again is the one the box's text gives, once the owner types or clears.

### 7. What the group says otherwise

| State | Shown |
|---|---|
| Reading, with nothing shown yet | "Loading…" |
| Nothing has ended in this workspace, and `## Ruled` is empty | "Nothing has ended here yet." |
| A read refused or failed | Its message, as the page shows a refusal; the list last shown stays under it |
| A row's card refused or failed | Its message, in place of the card |
| A search with more than fifty matches | "More match than these fifty: add a word to narrow them." under the list |

### 8. Where the page reads from

**A route of the workspace's own decisions API**, beside the others the page already reads and rules through:

```
GET /workspace/<enc>/api/decisions/history?q=<text>     the topics, at most fifty
GET /workspace/<enc>/api/decisions/history?topic=<key>  one topic's card
```

It is behind the same key as every decisions route, and it answers through Codev Cloud's tunnel, as they do,
because the owner opens the page through it. The machine-wide route is not touched: it stays refused through the
tunnel.

**Why it is safe through the tunnel when the machine read is not:**

1. **One workspace, the page's own.** It answers only the workspace named in its URL, by its exact key. It never
   answers another workspace, a removed one, or the export. The machine read answers all of them.
2. **Nothing the page did not already show.** An item's text and ruling were on the page while it was open, and
   the questions and answers written in the item are in that text. The questions and answers Tower recorded on an
   item, and an ended request's whole thread, can be read through the tunnel today, closed or not
   (`GET …/decisions/thread?id=`). An item's line is in today's Closed list.
3. **Read-only, and no path from the request.** It writes nothing, and does not even tell the log what it read.
   The only file it reads is the configured decisions file, located and contained exactly as
   `GET …/api/decisions` does. A `topic` key names a row of the log, and is answered only when that row is of
   this workspace and has ended.
4. **A stopped workspace is refused before anything is read** (#2156), as by every decisions route.

The PR says this, in these words.

### Edges

| Situation | What happens |
|---|---|
| The log holds nothing yet (tonight's case) | History lists the file's `## Ruled` lines, under their note. It is never empty while `## Ruled` has lines |
| More than fifty topics | The newest fifty in the order of section 3. Older ones are reached by the filter only |
| An item ruled on the page, not yet moved by `main` | Still on the page, not in History |
| `main` moves an item while History is open | The document changes, History is read again, the item appears at the top |
| A line `main` extended with `→ DONE …` | Still held by its item (the grown-line rule); the card shows the line as it is now |
| The same id used by an old line and a kept item | The log's rule decides which item holds which line; the other line is its own row |
| A line with no `**<id>**`, or text in `## Ruled` that is no list | Its own row, never held |
| The decisions file cannot be read (gone, outside the workspace, config error) | The History read is refused with the page's own refusal for it; History shows the message. The page itself shows the same problem above |
| No decisions file at all | The page shows what it shows today, which has no document, so no History |
| The workspace is stopped | Refused (`workspace-stopped`), shown in the group, as the page shows it |
| Tower restarts while History is open | The next read fails, then succeeds; the list shown stays until it does |
| A `topic` key of another workspace, of a removed one, of an open item, or unknown | `not-found` |
| A row opened, then its topic changes (a line grown) | The card stays as fetched until the row is closed and opened again |
| Two tabs open | Each reads for itself |
| Typing fast | One read after each quarter-second pause; an answer to older text is dropped |
| A search matching fifty kept topics and some older lines | The fifty kept topics, and the line saying more match |
| A line chosen from the suggestions | That line alone, as its row, with nothing to open |
| A title of more than 200 characters chosen | The box holds its first 200; the topic is shown by its key |
| The page's own read records a version while History is open | History is not affected: it reads the log and the file afresh at its next read |
| A host that does not provide History (VS Code, an older embedding page) | The view shows today's Closed list, unchanged |
| A host that provides it, against a Tower without the route | The read fails; History shows Tower's message |

### Mixed versions

| Who is older | What happens |
|---|---|
| Tower, newer page | Cannot happen for the dashboard, which Tower serves. An embedding page sees History's read fail with Tower's 404 |
| Page or embedding host without the new members | Closed list, as today |
| VS Code extension, either way | No change: its host gains no History member in this work |

### Contracts

**The route** (`packages/codev/src/agent-farm/servers/decisions/routes.ts`, dispatched in `tower-routes.ts` as a
`read` route of `DECISIONS_ROUTES`):

| Parameter | Meaning |
|---|---|
| `q` | The box's text, at most 200 characters. Absent, or only spaces: the latest fifty |
| `topic` | One topic's key, from a topic of an answer |

Exactly one of the two may be given, or neither; each at most once; nothing else. Anything other is
`invalid-request` (400). Its other refusals are the decisions routes' own codes, with their statuses:
`workspace-stopped`, `config-error`, `outside-workspace`, and `not-found` (the file, or a `topic` that names
nothing ended here). No new refusal code, and `DECISIONS_API` stays 1 (a new route does not raise it, #2155).

Answers (types in `packages/types/src/api.ts`, beside the decisions types):

```ts
// ?q= or nothing. `more`: there were more topics, or more matches, than the fifty answered.
type DecisionsHistoryResponse =
  | { ok: true; topics: DecisionHistoryTopic[]; more: boolean }
  | { ok: false; code: DecisionsRefusalCode; message: string };

// ?topic=
type DecisionsHistoryTopicResponse =
  | { ok: true; topic: DecisionHistoryCard }
  | { ok: false; code: DecisionsRefusalCode; message: string };
```

**`DecisionHistoryTopic`**, one row:

| Field | Meaning |
|---|---|
| `key` | `item:<n>` (the log's entry), `request:<id>`, or `line:<n>` (its place in `## Ruled`, 1 the first). Unique in an answer; only `item:` and `request:` keys can be opened |
| `type` | `item`, `request` or `line` |
| `id` | The item's or request's id; a line's bold id, or `''` |
| `title` | An item's question (its id when it has none); a request's first line, as the page names it; a line's first line, its list marker removed |
| `outcome` | `ruled`, `closed` or `ended`, the words `AttentionHistoryOutcome` uses for the same things; null for a line. The page says "done" for `ended`, as the owner pressed Done |
| `word` | For `ruled`: the word, or the first line of the comment with none. Otherwise null |
| `at` | ISO 8601 UTC: the ruling, the leaving, or Done. Null for a line |
| `line` | For a line: the block as written in `## Ruled`, its list marker and continuation lines included, which the row renders as markdown. Null otherwise |
| `inTitle` | Only in an answer to `q`: whether the title or the id holds every word. The page's suggestions are these |

**`DecisionHistoryCard`**, one row opened:

```ts
type DecisionHistoryCard =
  | {
      type: 'item'; key: string;
      /**
       * The text it had when it left, parsed as an open item is (with the file's zone line as it is now), with its
       * questions and answers. `writable` is false, which is true, but the card is read-only because History
       * draws it without actions (section 5).
       */
      item: DecisionItem;
      outcome: 'ruled' | 'closed';
      /** What stood under the word line when it left, or null. */
      ruling: { word: string | null; text: string; at: string; route: 'tab' | 'file' } | null;
      closingLine: string | null;
      leftAt: string;
    }
  | { type: 'request'; key: string; request: DecisionRequest; doneAt: string };
```

**The views' host** (`packages/workspace-views/src/host.ts`, `DecisionsViewHost`), two optional members, as every
optional member is: a control renders only when its host provides it.

```ts
history?(q: string): Promise<DecisionHistoryResult>;
historyTopic?(key: string): Promise<DecisionHistoryTopicResult>;

// In host.ts, beside the other results; a refusal's code is open (#2155), as theirs are.
type DecisionHistoryResult =
  | { kind: 'topics'; topics: DecisionHistoryTopic[]; more: boolean }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };
type DecisionHistoryTopicResult =
  | { kind: 'topic'; topic: DecisionHistoryCard }
  | { kind: 'refused'; code: OpenRefusalCode; message: string }
  | { kind: 'error'; message: string };
```

Never thrown, as the other members. **Which group a host gets follows from what it offers, never both**: a host
that gives both members shows History and no Closed list; one that gives neither shows today's Closed list and no
History (the architect's word, 2026-12-15). The dashboard's host (`apps/web/src/lib/decisionsHost.ts`) gives both.
The VS Code host does not, in this work (Open Questions, 1). The PR says this, and lists both members as additions
an embedding host may provide.

**Docs**: in both trees, the decision protocol's "What the tab reads" (`## Ruled` is now shown in History, with the
items the log holds) and its test that names the label "Closed"; and `docs/workspace-views.md`, which documents
the host's members and the decisions routes, and must name any new `--codev-wv-*` style token (its test fails the
build otherwise).

## Success Criteria

- [ ] A workspace's Attention page has, at its very bottom, one group "History", closed on load, with no count;
      the page's count and badge are the same with History as without it. The Closed list is gone from it.
- [ ] Opened on a workspace with more than fifty topics, it lists exactly fifty: kept topics newest first, then
      `## Ruled` lines the log does not hold, in the file's order, under their one note.
- [ ] A ruled item and a done request are side by side in that list, in time order, each with its title, how it
      ended ("`<word>`", "closed", "done") and when.
- [ ] A line the log holds is shown once, as its item; a line it does not hold is its own row, with no chevron.
- [ ] A row opened shows the item's card as it stood, with its picture, its questions and answers and its ruling,
      or a request's card with its thread and Done; it has no button, box or form but the thread's fold.
- [ ] The filter finds a topic older than the fifty shown, by a word only in its thread; a suggestion chosen
      shows that topic alone, open; a text nothing holds says "Nothing matches"; cleared, the last fifty return.
      A search with more than fifty matches says so, in its one line.
- [ ] Each of these holds at 390 px wide, with nothing scrolling sideways, and at desktop width.
- [ ] Looked at by the builder at 390 px: the suggestion list does not read as a second copy of the narrowing
      rows, nor cover the rows it suggests. If it does, the architect has a picture and a proposal before the gate,
      and decides (the architect's word, 2026-12-15).
- [ ] The route answers through the tunnel for the page's own workspace; the machine route is still refused there.
- [ ] The route never answers another workspace's topics, a removed workspace's at the same path, or a `topic`
      key that is not this workspace's and ended. It refuses a stopped workspace before reading anything.
- [ ] Nothing is written by a History read: no table, no file, and the log is not told of it. No migration is
      added.
- [ ] With the log empty and `## Ruled` holding lines, the group is not empty.
- [ ] A host with both History members shows History and no Closed list; one with neither shows Closed and no
      History. In VS Code, the Attention panel is unchanged, Closed list included.
- [ ] With 5,000 kept topics and 1,000 lines in one workspace, Tower answers a History read, with and without a
      search, in under half a second; measured, and written in the review. (The search is a scan in Tower's
      JavaScript, section 6. If it misses, the plan's remedy is a per-workspace store of the searched text in
      memory, rebuilt when the log or the file changes; the measurement says which was needed.)
- [ ] The dashboard's browser suite (`dashboard-e2e.yml`) passes on the gate's head, first run.

## Constraints

- **The issue and the architect's brief bound this spec.** The issue has no "Baked Decisions" section. Two
  decisions in it are the architect's: ruled items and done requests are one list; the workspace's own page only.
- **Least UI** (the owner's and the architect's): one collapsed group and one box. No panels, no extra switches,
  no counts.
- **Do not loosen the machine read.** History reads through the workspace's own decisions API.
- **No schema change.** History stores nothing of its own; the architect is told before any migration, and none is
  planned.
- **Only running workspaces are read** (#2156).
- **Text is shown as the page shows it**: markdown through the views' own renderer, where no script or raw tag
  runs; verbatim text (a ruling) as text.
- **Testing** (the architect's): never the live Tower on port 4100; a trial Tower has both `CODEV_AGENT_FARM_DIR`
  and `SHELLPER_SOCKET_DIR` in a scratch folder, its own port and no IDE. Never the real decisions file or the
  live Machine Manager. No real Codex, agy or Claude as a test subject. No downloads. Heavy runs only when the
  1-minute load is under 30. Nothing left running. Look at the page at 390 px before calling it done.
- **Public text** carries no machine names, paths, session ids, load figures or other workspaces' item ids.

## Assumptions

- Spec 2303 is merged as it is on this branch's base: its tables, `takeClosingLines`, `readAttentionHistory`'s
  order and outcomes.
- The decision protocol keeps `## Ruled` newest first, and each closing line begins `- **<id>**`. A line written
  another way is still shown, as its own row.
- The volume is small: hundreds to a few thousand topics over a workspace's life.
- The owner's phone runs a current Safari or Chrome.
- #2296 (Notify) may merge before this. It touches neither the group nor the route; History needs nothing of it.

## Solution Approaches

### Approach 1 (recommended): a route of the workspace's decisions API; Tower merges, searches and caps; a card on opening

Tower reads the workspace's kept topics and its file's `## Ruled` lines, merges them in the order of section 3,
filters by the box's words, and answers at most fifty rows. Opening a row asks for that one topic's card.

- For: works through the tunnel with no change to the machine read; one workspace only; the page sends a few
  words and gets a few KB; the search reaches everything; the rule for which line is whose is the log's own.
- Against: one more read when a row is opened; Tower reads the file once more when History is read.
- Complexity: medium. Risk: low; it reads only.

### Approach 2: the page reads the machine route

- Against: refused through the tunnel, by design. Allowing it would open every workspace's log, removed ones and
  the whole export, to anyone who reaches this Tower through Codev Cloud. The architect said not to.
- Rejected.

### Approach 3: load every topic once and filter in the page

- For: the filter is instant, with no read per word.
- Against: the issue says the page does not load the whole log. Over the tunnel, on a phone, a busy workspace's
  log is megabytes.
- Rejected.

### Approach 4: answer each row whole, with its card, and no second read

- For: one read; opening a row is instant.
- Against: fifty whole items, their threads and rulings, sent for every quarter-second pause in typing, over the
  tunnel. A list of rows is a few KB.
- Not chosen.

### Sub-choices

| Choice | Taken | Why |
|---|---|---|
| Lines among kept topics | After them, in the file's order | A line's time often has no date; the log's time is exact. Everything the log does not hold is older but for one rare case, said in section 3 |
| Suggestions | The views' own list under the box, of title matches | A native `<datalist>` draws differently on each phone, cannot be shown in a screenshot or driven in the browser suite, and filters by its own rule. Title matches only, since that is what completing a word means; the list below already narrows by everything |
| "Nothing more to open" | One note above the line rows | Said once, plainly; fifty repetitions would be noise |
| Read again | When the page's document changes while History is open | What left the page appears without a poll of its own |

## Open Questions

**Critical**: none.

**Important** (each had a default; the architect accepted both in words on 2026-12-15, after reading the draft):

1. **VS Code.** The VS Code panel draws the same view, but its host relays every read through the extension, and
   the issue names the workspace's page. **VS Code keeps its Closed list**, unchanged, until its host relays
   History: which group shows follows from what the host offers, never both. Adding it is the two host members
   and their relay in the extension; a follow-up issue if wanted.
2. **Lines after kept topics**, in the file's order. The alternative, reading a date out of each line, would place
   undated lines by guesswork; the architect adds that some of today's lines carry a wrong date.

**Nice to know**:

- Whether an edited item's earlier texts should show on its card. Default: no; the card is the item as it stood.
  `afx attention show <id>` prints them all.

## Test Scenarios

**Unit, Tower's read** (temporary databases with the real schema, a decisions file in a temporary folder):

1. Order: ruled, closed and done topics of one workspace by time, equal times as `afx attention history` orders
   them; then lines in the file's order.
2. The limit and `more`: 49, 50 and 51 topics; fifty kept topics and twenty lines; ten kept topics and a hundred
   lines; a search matching fifty-one.
3. A ruled item and a done request side by side; a comment with no word; "closed".
4. An empty log with lines; an empty log and no `## Ruled`; an open item, ruled or not, is not a topic.
5. Lines held: an exact line, a grown line, a line taken by an entry with none, an id with an old line and a kept
   item, a line with no id, text that is no list item. Each line is shown once.
6. Only this workspace: another workspace's topics and a removed workspace's at the same path are not answered;
   their `topic` keys are `not-found`, as are an open item's and an unknown one.
7. Search: each searched field alone finds its topic; every word must match; case ignored in Latin and Greek;
   a match older than the fifty; `inTitle`; at most fifty; 200 characters accepted, 201 refused.
8. Parameters: `q` with `topic`, either twice, an unknown one, an empty `topic`: `invalid-request`.
9. A stopped workspace refused before the file is read; a config error and a file outside the workspace refused
   with the page's own refusals.
10. The card: an item's last text parsed as an open item, writable false, with its questions and answers, the
    standing ruling and the closing line; a request's thread and Done.
11. The machine route through the tunnel: still refused. The new route through the tunnel: answered.
12. No write: the database's rows and the file's bytes are the same after every read, also two reads a second
    apart of a file the log has not recorded (the recorder is not told).

**Unit, the view** (the views package's test host):

13. Closed by default; no count; the page's count unchanged; opening reads once; a document change while open
    reads again; nothing read while closed.
14. Rows, the line note, the chevron opening a card, the card read-only (no textarea, no radio, no button but the
    fold), including a "closed" item with no ruling and a host that gives `ask`; a refused card.
15. The box: a quarter-second pause before a read; an old answer dropped; suggestions of title matches only, at
    most eight; arrow keys, Enter, Escape, a click; choosing shows one topic, open; a line chosen; a title over
    200 characters chosen; no match; more than fifty; cleared; closed and opened again.
16. A host with both members: History and no Closed. A host with neither: the Closed list, as today, and no
    History.

**Browser, the dashboard's suite** (a trial Tower; phone width, 390 × 844, first; then 1280 wide):

17. Closed by default; opened, fifty of more than fifty; a row opened, nothing actionable inside.
18. The filter: a match older than the fifty; a suggestion chosen; no match; cleared returns the last fifty.
19. The pictures for the gate, in the review folder: closed; opened with fifty; a row open; the filter with a
    match older than the fifty; no match; then one wide.

**Non-functional**: the timing above, with 5,000 kept topics and 1,000 lines; nothing scrolls sideways at 390 px.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The owner opens History tonight and sees nothing useful | Medium | High | Lines of `## Ruled` fill it; a test with an empty log and lines; checked on a trial Tower before the gate |
| A topic of another workspace or a removed one leaks through the tunnel | Low | High | Read by the exact key; `topic` keys checked against the workspace; tests for both, and for a removed workspace at the same path |
| History and the log disagree about whose line a line is, and show it twice or not at all | Medium | Medium | One rule, the log's own, applied in memory; tests of every case in Spec 2303's table |
| A search on a large workspace is slow over the tunnel | Low | Medium | Tower answers rows only, at most fifty; measured with 5,000 topics; the page asks after a pause and drops stale answers |
| Suggestions cover the list on a phone, or read as a second copy of the narrowing rows | Medium | Medium | At most eight, closed by Escape, a tap outside, or a choice. Looked at by the builder at 390 px; if it reads badly, a picture and a proposal go to the architect before the gate, who decides (not built differently in the meantime) |
| The VS Code panel and the dashboard differ | Certain | Low | Said here and in the PR; Open Question 1 |
| #2296 or another page change merges first and conflicts in `DecisionsView.tsx` | Medium | Low | Merge `main` before the PR; the dashboard suite on the merged head |

## References

- Issue #2338 (this); issue #2303 and Spec, plan and review 2303 (the kept log); the architect's brief of
  2026-12-15.
- Specs 1819 and 2209 (the Attention tab), 2045 (the machine-wide view), 2269 (requests), 2299 (Tracking), 1963
  (the shared views and their hosts); #2155 (`DECISIONS_API`); #2156 (stopped workspaces are not read).
- `codev/resources/decision-protocol.md`; `codev/resources/arch.md`.
