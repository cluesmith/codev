# Specification: Attention: a kept log of every decision and request, and a command to read it

## Problem Statement

The owner asked, through the Attention page:

> Is a log kept of all requests, answers decisions etc? Is it saved centrally?

Told what is and is not kept today, the owner said: "Log." Asked about showing it on the page, the owner said:
"It does not have to be visible in the ui."

What is missing is the record of decisions. An architect writes an item of ten to forty lines, the owner
gives a word, and the architect then reduces the item to one line. The text the owner ruled on is gone. A
month later nobody can read what was asked, what the options were, or what the owner was told.

Requests are kept, but nobody can look through them: an ended one can be printed only by someone who still
has its id.

Who is affected: the owner; the architects, who cite earlier rulings ("your ruling on web-2 on 15 October
was `fix`") and cannot show what was ruled on; anyone who installs Codev and uses the Attention page.

## Current State

- **Requests, replies, questions and answers are kept.** Each is a row of `attention_thread` in Tower's
  database, for every workspace, only ever added. Done adds a row to `attention_request_done`.
- **Decisions are kept only while open.** They live in each workspace's decisions file
  (`codev/state/pending-decisions.md`), which is not in git. After a ruling the workspace's `main` moves the
  item to `## Ruled` as one line: id, time, title, word. **The full text of a ruled item is kept nowhere.**
- **The file is read when something asks.** A page showing the Attention list reads it every 2 seconds. The
  landing page, the workspace overview and `afx machine` read it through one shared cache
  (`DecisionsParseCache`), which parses a file only when it has changed. The workspace's own tab and the
  ruling route read it for themselves. With nothing asking, nothing is read.
- **A ruling reaches the file in one of three ways**: the Attention page writes it under the item's word
  line; the owner types it there; or the owner says it in chat, and `main` writes only the closing line.
- **Nothing reads back what was decided.** A workspace's tab has a collapsed **Closed** list, which is the file's
  `## Ruled` section as written: one line an item, that workspace only. `afx attention show <id>` prints a
  closed item's questions and answers if it had any, and never the item.
- **Removing a workspace** (`afx workspace remove`) deletes its questions, answers and ended requests with
  Tower's other records of it.
- **Moving a workspace** (`afx workspace export`, Spec 2104) carries none of it: the archive holds four kinds
  of rows (the workspace, its architects, builders and scheduled tasks).

## Desired State

### In one paragraph

`main` files a decision. The owner's page reads it, and Tower keeps its whole text. The owner rules `retry`,
and Tower keeps the word, the time and that it came from the Attention page. `main` reduces the item to one
line. A month later `afx attention history` lists it, `afx attention show web-2` prints it as the owner saw it
with the ruling and the questions and answers, and `afx attention history --json` writes the whole log out.

### What is smaller than the issue

Issue #2303 also designed a History group on the Attention page. **On the owner's word it is dropped, with
every page change**: no group, no search box, no paging, no new member, export or style in the shipped views
package, no browser test and no screenshot of one. The Attention page looks and behaves exactly as it does
today. What is left is the record, two commands, and the workspace export.

### 1. What Tower keeps

For each item of any kind (decision, task, information, operational), of every workspace:

| Kept | Detail |
|---|---|
| **Its text** | The item exactly as written in the file, from its heading to the end of its word line. Each different text Tower saw is kept with its time. The last one is the item's text |
| **When it was first seen** | Tower's clock. What the heading says is in the text |
| **Each ruling** | The text under the word line; the word, when its first line is one of the item's options; when; and the route: `tab` (the Attention page, wherever it is shown) or `file` (found under the word line in the file). Text with no word in it is kept the same way and called a comment, not a ruling, wherever it is printed. One later taken out from under the word line, as `main` does with a question typed there, is kept and marked with when |
| **When it left the open list** | And its line in the file's `## Ruled` section (`- **<id>** …`), as written. It is taken when it appears, at the same save or a later one, and follows the file while it is there, because `main` adds what happened to it (`→ DONE …`). Once the line is gone from the file, the last one seen stays |

Requests and their threads, and the questions and answers on items, are already kept. The log reads them
where they are and makes no second copy.

**A ruling given in chat.** Tower never sees the word: `main` writes only the closing line. That is why the
line is kept. The log says "closed" for such an item, not a word Tower did not see, and prints `main`'s line,
which has it. The same line says why a cleared or withdrawn item closed.

**What an entry is.** An entry is one stay of an item on the open list. While it is listed, the same id is
the same entry, however often its text changes. If an id that left comes back with the text it had, its entry
is open again. If it comes back with another text, it is a new entry, and the earlier one stays as it was: an
id used twice never overwrites anything. Questions and answers belong to the id, as they do today, so both
entries show them.

**Nothing is deleted.** There is no expiry, and no command that deletes from the log.

### 2. When Tower records it

**Where it already reads, and nowhere else.** No timer and no extra read are added.

- **At the shared read.** Whatever goes through the shared cache is recorded as it passes: the landing page,
  the overview, `afx machine`.
- **At the tab's own read**, the same function records what the tab was shown.
- **At the ruling.** The moment the word is written, the route records the item's text and the ruling
  together. An item filed and ruled before any page had read it is therefore kept whole.

One function does all of it: given a workspace's list as just read, it stores whatever is not stored yet. A
list already stored costs a comparison of one hash in memory, and no query.

**A list is recorded once the file has read the same for a second**, so a file caught half-written is not
taken for items closing. A page reads every 2 seconds, so in practice this is its second read. The ruling
route does not wait: it wrote the file.

**The log follows the page.** What the page would list is what is open. A decisions file that is gone, or has
lost its `## Open` heading, lists nothing, so its items are recorded as having left, and are open again when
the file is back with the same text. A file that cannot be read, or a workspace that is not running, says
nothing about its items, and nothing is recorded.

**Recording never gets in the way.** If the database refuses a write, the page still gets its answer and the
ruling still stands. Tower's log gets one line naming the workspace and the reason, with nothing of the item,
once until it works again. The next read records what is missing. A ruling missed this way is found in the
file, and its route is then `file`.

#### What is not captured

Until #2296, Tower sees only what something asked it to read. So these are missed:

- an item filed and removed while nothing was reading;
- an edit that nothing read before the item changed again or left;
- a word typed into the file, if `main` moved the item before anything read it (its closing line is kept);
- what only one read saw. A page reads again after 2 seconds, but a single `afx machine`, or a page opened and
  closed at once, records nothing by itself;
- a ruling the database refused to store, if `main` moved the item before the next read that could store it
  (its closing line is kept).

Times are when Tower saw a thing, not when it was typed, except a ruling made on the page, which is exact.

**Decisions closed before this version are not recovered.** Their text no longer exists. Their closing lines
stay where they are, in the **Closed** list. Requests ended before it are all there, whole.

#### Where this meets #2296

#2296 compares every running workspace's list every 5 seconds with no page open, and its plan reads through
the same shared cache. **So it feeds this log with no call of its own**, and the three gaps above shrink to a
few seconds. The two stores have different jobs and share no table:

| | #2296 | This log |
|---|---|---|
| Holds | What was last compared, and changes not yet told to the Machine Manager | The text, the rulings, the times |
| Words | Titles only; digests otherwise | Everything |
| Kept | Told changes for 30 days | For good |

#2296 compares only while the Machine Manager is on and is told of changes. With it off, the gaps above stay
as they are. Closing them there would need a reader that does not depend on the Machine Manager, which is not
part of this work.

### 3. The commands

```
afx attention history [--workspace <name>] [--since <date>] [--json]
afx attention show <id> [--workspace <name>]
```

**`history`** runs from any terminal and covers every workspace Tower has a record of: running, stopped or
removed. It lists what is over, one line an entry, newest first: when, workspace, id, how it ended, title.

| Entry, the first row that applies | How it ended | When |
|---|---|---|
| An item with a ruling, that left or whose workspace was removed | the word; with no word, the first line of the comment | the ruling |
| An item that left without one Tower saw | "closed" | when it left |
| A request the owner ended | "ended" | Done |
| Anything else still open when its workspace was removed | "workspace removed" | the removal |

So an item ruled on the page whose workspace is removed before `main` moves it is listed by its word.

- With several rulings, the last one still under the word line when the item left is the one shown.
- What is still on the Attention page is not listed, including an item that has its word and is waiting for
  `main` to move it.
- Without `--since` it prints the latest 50 and says when there are more. With `--since` it prints all of them
  since then, however many. With nothing to list it prints "Nothing yet."
- **`--workspace`** takes a name as `afx workspace list` prints it, or a full path. Removed workspaces are found
  by the name or path they had, and are listed together with one that has it now, marked "(removed)". An
  unknown name is refused. One that two workspaces Tower still has share is refused, naming both paths.
- **`--since`** takes `2026-12-01` (from the start of that day, in the terminal's time zone) or a full time
  (`2026-12-01T09:00:00Z`). Anything else is refused.

**`history --json` is the complete export**: every entry the log holds, the open ones too, each with every
text, ruling, question and answer. It is one read of the database, so it is the state of one moment, and one answer
held whole in memory: some 20 MB for a busy machine's year.
`--workspace` and `--since` narrow it in the same way; an open entry's time is when it was first seen.

**`show <id>`** works for a closed item: its title and kind, when it was first seen and when it left, its
rulings with their times and routes, its full text, its closing line, then its questions and answers. If the id
was used more than once, each closed entry is printed, newest first. For an open item and for a request, ended
ones included, it prints what it prints today. It reads the workspace it is run in, which must be running, as
today.

**`show <id> --workspace <name>`** reads the log alone, so it works for a stopped workspace and for a removed
one, from any terminal. The name is taken as `history` takes it. It prints each entry of that id, an open one
too, and a request's thread.

**Text is printed as text**: control characters other than line breaks and tabs are removed, so an item cannot
move the cursor or colour the terminal. `--json` has every character as stored, escaped as JSON escapes it.

**Words, not pictures.** An image in an item is kept as its name and path in the text. The file is not copied.

### 4. Removing a workspace keeps its log

`afx workspace remove` deletes every other record of the workspace, as now, and **keeps the log**: its items,
questions, answers and requests. This changes today's rule, under which its threads went too. The owner asked
for a record that is kept, and the removed workspace's folder is exactly when no other copy is left.

- What was still open counts as ended at the removal.
- Its entries say "(removed)" after the workspace's name.
- **They can never join another workspace.** The kept rows are moved, in the removal's own transaction, to a
  key that no folder can have: `removed:` and a new UUID. An absolute path begins with `/` or `\`, or on Windows
  with a drive, which is one letter before its colon. A workspace later made at the same path starts with an empty log, and none of
  the removed one's requests appear open on it.
- The command says what it kept: "Kept: its Attention history, 41 items and 12 requests (afx attention
  history --workspace shop)." Its preview says so before anything is deleted.
- Tracked marks (#2299) and #2296's comparison rows go with the workspace, as their specs say. They are not
  the log.

### 5. Moving a workspace carries its log

`afx workspace export` includes the workspace's log, and `afx workspace import` puts it in the other Tower.

- **What travels**: its items with every text and ruling, its questions and answers, its requests open and
  ended. Open requests stay open on the copy, as everything else on a copy is.
- **The archive** holds it in `rows.json` as one more part, `attention`, present only when the workspace has
  something logged. **An older Codev refuses an archive that has the part**, naming it, as it refuses anything
  it does not know. Export says so: "Attention history: 41 items and 12 requests. Importing this archive needs
  a Codev with Attention history." One without the part is as it is today.
- **`afx workspace export --no-attention-history`** leaves it out, and says so. It is for importing on an older
  Codev, and for a log too large to travel: an archive's rows may be 64 MiB, and an export whose rows are over
  that because of the log is refused before anything is written, naming this option and `history --json`.
  Nothing is lost either way, since an export never deletes the source.
- **Import treats it as untrusted**, like the rest: every field's type, every fixed word, every number, and
  that rulings and answers belong to something in the archive. Anything else refuses the import, naming the
  row. It refuses, too, if Tower already holds log rows for that path. It is written in the import's one
  transaction.
- **Message records do not travel**, as today, so on the copy a question's delivery state is not known and
  reads as sent. One still undelivered on the old machine must be asked again.
- A source whose Tower has not been started on this version has no log to carry, and export says so. Export
  still changes nothing on the source.

### Edges

| Situation | What happens |
|---|---|
| The same list read by several pages at once | Stored once. Tower is one process, and the store's check and its writes are one transaction |
| Tower restarts | Everything stored is in `global.db`. The first read after it is compared with what is stored, once for each workspace |
| Tower stops between writing a ruling to the file and storing it | The next read finds it in the file: route `file`, with that read's time |
| The owner rules on the page, then `main` moves the item within the second | Both kept: the ruling at once, the move at the next read |
| A word typed by hand into a file that is being saved as it is typed | Each text that stood for a second is a ruling. The last is the one shown |
| The same word given again after it was taken out | On the page: a second ruling. By hand: a second one too, since the first is marked as taken out |
| Two open items with one id | Each is its own entry, matched by its text. Both are kept |
| Two closed entries with one id | Each line in `## Ruled` goes to one entry, the newest first. A line already held by an earlier entry is not taken again |
| An item with no id | Not recorded, since nothing can name it again. The page already says it has no id |
| An item with no word line, or two | Its whole text is kept. It has no ruling |
| An item edited back to an earlier text | The earlier text is stored again as the latest |
| A very long item | Kept whole. The log sets no limit of its own |
| A stopped workspace | `afx attention history` lists its entries, and `afx attention show <id> --workspace <name>` prints one, from the database alone. Plain `afx attention show` in it is refused, as today |
| A workspace renamed | Its entries show the new name. One already removed keeps the name it had |
| A workspace's path spelled two ways (Windows) | The log's rows move with the workspace's others when Tower starts |
| Tower is not running | Both commands say so, as the other `afx attention` commands do |

### Mixed versions

| Who is older | What happens |
|---|---|
| Tower, newer `afx` | `history` says Tower is older and to restart it. `show` works as it did |
| `afx`, newer Tower | `show` works as it did |
| An older Tower run on the upgraded database | Ignores the new tables. It records nothing, and its `workspace remove` deletes threads as it used to |
| A page embedding the views, or VS Code | Nothing changes for either: no route they use answers differently |

### Contracts

**Storage.** One migration, adding tables and changing none, in one transaction; the next free number in merge
order (#2299 and #2296 each add one). Rows are only added, but for what must follow the file: when an item
left, its closing line, and when a ruling was taken out. The tables are in the plan.

**Route**: one, `GET /api/machine/attention-history`, behind the local key. It is refused when the request came
through Codev Cloud's tunnel, before anything is read, with the 403 body every such refusal has
(`{ error: "NOT_OVER_TUNNEL", message }`): only `afx` on this machine asks for it, so no reader of the route
meets that body.

| Parameter | Meaning |
|---|---|
| `workspace` | A name or a path; absent, every workspace |
| `id` | Only entries of this item id |
| `since` | ISO 8601 with a zone; only entries whose `at` is then or later |
| `limit` | 1 to 1000, the newest so many; absent, all of them, with no ceiling |
| `open` | `1`: open entries too |

It answers `{ ok: true, entries: AttentionHistoryEntry[], more: boolean }` or `{ ok: false, code, message }`:
`invalid-request` (400) for a parameter that is none of these or not of its form, `workspace-unknown` (404),
`workspace-ambiguous` (409). No existing route's answer changes.

**The entry** (in `@cluesmith/codev-types`, read through the SDK's Tower client):

| Field | Meaning |
|---|---|
| `type` | `item` or `request` |
| `id`, `title` | As on the page |
| `kind` | An item's kind, from its last text; null for a request |
| `workspace` | `{ path, name, removedAt }`, `removedAt` null unless it was removed |
| `outcome` | `ruled`, `closed`, `ended`, `workspace-removed`, `open` |
| `word` | The word, or the comment's first line; null unless `ruled` |
| `at` | The time the entry is listed and ordered by. For an open entry, `startedAt` |
| `startedAt`, `endedAt` | First seen (an item) or sent (a request); left or ended, null while open |
| `texts` | `{ at, text }`, oldest first; empty for a request |
| `rulings` | All that stood under the word line: `{ at, route, word, text, liftedAt }`, oldest first; empty for a request. `word` is null for a comment with none, which may be a question |
| `closingLine` | Or null |
| `qa` | The questions and answers Tower recorded, as the thread route gives them. Those written in the item itself are in its text |

All times on the wire are ISO 8601 UTC.

**The export file** (`--json`): `{ "format": "codev-attention-history", "version": 1, "exportedAt",
"entries" }`, each entry as above. A later version that changes a field's meaning raises `version`.

**`afx workspace remove`**: its answer's `threadEntries` and `requestsEnded`, which counted deletions, are no
longer sent, and `attentionKept: { items, requests }` is new. All three are optional to a reader.

**`rows.json`**: the optional part `attention`, `{ items, thread, requestsDone }`: each item with its texts
and rulings inside it, each thread row without its message and press ids (import makes new ones), and the
ended requests.

**Docs, in both trees**: the decision protocol (what is kept, and that the closing line is too), the command
reference and the `afx` skill copies; and `arch.md`.

## Success Criteria

- [ ] A decision is filed, read by the page, ruled on the Attention tab, and reduced to one line by the
      architect. `afx attention history` lists it with the word and the time, and `afx attention show` prints its
      full original text.
- [ ] The same for a decision ruled before any page had read it.
- [ ] A ruling typed into the file is kept with route `file`. A decision closed with only a closing line shows
      "closed", and its closing line in `show` and `--json`.
- [ ] An ended request is listed, and `--json` has its whole thread, including one ended before the upgrade.
- [ ] The log is the same after a Tower restart, and after an upgrade of a database at today's version, whose
      other tables are unchanged.
- [ ] `--json` holds every text, word and time exactly as stored, compared row by row with the database,
      including Windows line endings, non-English text and emoji.
- [ ] An item edited twice has three texts, and `show` prints the last. An id used again for another item
      leaves the first one's entry as it was.
- [ ] A file caught half-written records nothing. A file deleted and restored leaves its items open, with no
      second entry.
- [ ] A read of an unchanged list makes no query for the log. No timer is added, and no read of any file.
- [ ] Two reads of one version through the shared cache, a second or more apart and with no page open, record it:
      what #2296's comparison makes every 5 seconds. One read records nothing.
- [ ] With the log's tables made unwritable, the page still shows its list, a ruling is still written, and
      Tower's log has one line with nothing of the item in it.
- [ ] No word of an item, ruling, question or request is in Tower's log file.
- [ ] `history` lists a running, a stopped and a removed workspace's entries, newest first; `--workspace` and
      `--since` narrow them; an unknown name, and one two present workspaces share, are refused.
- [ ] An item holding escape sequences prints as plain text.
- [ ] The route is refused through the tunnel.
- [ ] `afx workspace remove` keeps the log, says what it kept, and a new workspace at the same path shows none
      of it. `afx attention history --workspace <its name>` still lists it, and `show <id> --workspace <its name>`
      prints an item of it whole.
- [ ] A workspace exported and imported on a second trial Tower has the same log, entry for entry. An archive
      with a malformed `attention` part is refused, naming the row, and nothing is written. An export with
      `--no-attention-history` is one an older Codev takes.
- [ ] No file of the dashboard, the landing page, the shared views package or the VS Code extension changes, and
      the answers of the routes they use are the same, byte for byte, as before.
- [ ] With 5,000 entries, `history` answers in under a second and `--json` in under five, measured and written in
      the review.
- [ ] The dashboard's existing browser suite passes on the branch before the `pr` gate, since the reads its
      pages make now record.

## Constraints

- **The architect's design** in issue #2303 bounds this spec. The issue has no "Baked Decisions" section.
- **No timer and no second comparison.** Capture is where Tower already reads (issue, point 2).
- **No UI** (the owner's). No page shows the log or says that it exists.
- **Additive**: one migration, insert-only where possible, one transaction.
- **Text is shown as text**, never as markup or as terminal control.
- **Who can read it**: whoever holds this Tower's local key, on this machine. No other Tower can ask for it, and
  nothing of it goes to Codev Cloud or to Tower's log file.
- **Only running workspaces' files are read** (#2156). `history` reads the database alone.
- **Storage is SQLite through the existing connection.** Nothing new is installed.
- **Testing** (the architect's): never the live Tower; a trial Tower has both `CODEV_AGENT_FARM_DIR` and
  `SHELLPER_SOCKET_DIR` in a scratch folder, its own port and no IDE. Never the real decisions file or the live
  Machine Manager. No real Codex, agy or Claude as a test subject. No downloads. Heavy runs only when the
  1-minute load is under 30. Nothing left running.
- **Public text** carries no machine names, paths, session ids, load figures or other workspaces' item ids.

## Assumptions

- Spec 2269 is as merged on this branch's base. #2294, #2295, #2296 and #2299 are unmerged, and nothing here
  needs them. Whichever merges later takes the next migration number.
- The architect who closes an item writes its line as the decision protocol says, beginning `- **<id>**`. A
  line written another way is not found, and the entry has none.
- The volume is small: hundreds to a few thousand items over a workspace's life, a few KB each.

### Where this meets the work in flight

With no page change, this no longer touches the Attention page that all four are changing.

| Change | Where they meet |
|---|---|
| #2294, Stuck | Nowhere. A Stuck item is made by Tower, has no ruling and is not in the file: it is not in the log |
| #2295, Responding | Nowhere |
| #2299, Track | The migration number, and `workspace remove`'s report. A tracked request that is ended is in the log like any other; whether it was tracked is not. Its rows are deleted on removal and, unless it merges first, not exported |
| #2296, the Machine Manager's notifications | The shared read, above; the migration number; `workspace remove`'s report |

## Solution Approaches

### Approach 1 (recommended): entries with their texts and rulings, recorded at the shared read

As in Desired State.

- For: every reader feeds it, #2296's included, with no change to them. Each text and ruling is a row that
  never changes. The list it needs is already in memory.
- Against: it sees only what is read. Three columns are updated.
- Complexity: medium, all of it in Tower and `afx`. Risk: low.

### Approach 2: one table of events (filed, edited, ruled, left)

- For: purely insert-only.
- Against: what is open, what an entry's text is and which ruling stands must all be worked out from the
  order of rows, at every read. An id used twice makes that harder still.
- Not chosen: the same facts, with every reader more complicated.

### Approach 3: keep one row an item and overwrite its text

- For: the least to store.
- Against: an id used again, or an edit made after the owner read the item, replaces what was ruled on. That is
  the fault being fixed.
- Rejected.

### Approach 4: the architect appends each closed item to a file in git

- For: travels with the repository, readable without Tower.
- Against: it depends on an agent remembering, is not central, and puts private words in a repository that may
  be public.
- Rejected.

### Approach 5: build the log from #2296's changes

- Against: those hold titles and digests, are deleted after 30 days, and stop when the Machine Manager is off.
- Rejected.

### On removal: keep, or delete as today

| Option | Why (not) |
|---|---|
| **Keep, under a key no workspace can have (chosen)** | The record survives, and cannot be mistaken for a new workspace's |
| Keep under the same path, with a mark | Every existing query on requests would have to learn the mark. One that forgot would show a removed workspace's open request on a new one |
| Delete, as today | The last copy of what was decided goes with the folder |

## Open Questions

**Critical**: none.

**Important** (each has a default, taken here; the architect accepted both, and that removal keeps the log, on
14 December 2026):

1. **Should an item that left with no word Tower saw be listed?** The issue names ruled decisions and ended
   requests. **Default: yes, as "closed".** A ruling given in chat looks exactly like this to Tower, so leaving
   them out would lose real decisions.
2. **Is it right that an older Codev refuses an archive that carries the log?** **Default: yes.** Leaving the
   log out silently would lose it on the move. Export says what is needed, and `--no-attention-history` makes an
   archive an older Codev takes.

**Nice to know**:

- Whether the owner wants a way to delete an entry. Default: no. The log is kept, and the tab already says not
  to type a password or key there.

## Test Scenarios

**Unit, the store** (temporary databases):

1. An item first seen; seen again unchanged; edited; edited back; ruled on the page; ruled in the file; a
   ruling taken out and the word given again; left with a closing line, and without; back with the same text;
   back with another.
2. Two items with one id, then one renamed; an item with no id; no word line; two word lines; a comment with
   no word; a word that is not an option; all four kinds and an unknown one.
3. The one-second rule with an injected clock: half-written, then whole; a missing file; a lost `## Open`;
   several readers at once; an older read arriving after a ruling.
4. No query on an unchanged list, counted. First read after a restart. A database that refuses, then accepts.
5. Migration of a database at today's version, and a new one; run twice; the migration-number test.

**Unit, reading**:

6. Order and `limit` over items and requests of several workspaces, with equal times; `since` at its edge; `id`;
   `open`; every refusal, the tunnel's included.
7. The export against the database, row by row.
8. The existing decisions routes' answers, unchanged with the log present.
9. Removal: rows moved, open ones closed, a new workspace at the path empty, the same path removed twice, the
   counts in its answer. The Windows path step moves live rows and leaves removed ones alone.

**Unit, the commands and the archive**:

10. `history` with each option, an older Tower, no Tower, a name that is unknown, shared, or removed; `show` for
    a closed item with and without questions, an id used twice, an open item, a request; `show --workspace` for
    a stopped and a removed workspace; escape sequences.
11. Export and import whole; with nothing logged; from a database before this version; each kind of malformed
    row; rows already there.

**End to end** (a scratch Tower on its own port, a stand-in `main`, the real commands):

12. The acceptance path: file, read, rule through the tab's route, reduce to one line, `history`, `show`,
    `--json`. End a request, and see it listed.
13. The same after a Tower restart. Remove the workspace, and read its log.

**Non-functional**: the timings above on 5,000 entries; Tower's log searched for planted words; Windows through
the on-demand workflow, since stored paths are touched.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The owner takes the log for complete when nothing was reading | Medium | Medium | Said here, in the docs and in the PR. The ruling route always records. #2296 closes most of the gap |
| Something private typed on the page is now kept for good | Low | Medium | The page already says not to. The log stays on the machine, with the same access as today. The docs say it is kept |
| Nobody knows the log exists, since no page shows it | Medium | Low | The decision protocol and the `afx` skill name the command, so an agent asked "what did I decide" finds it |
| A workspace is removed to be rid of its words, and they stay | Low | Medium | The command says what it keeps, before and after |
| Two open changes add to the same migration list | High | Low | Merge main before the PR; take the next free number |
| The shared cache is also what #2296 tests by counting its reads | Medium | Low | Recording adds no read of the file. A changed file is parsed once more, outside the cache; an unchanged one is not. Its builder is told what changes there |
| The database grows | Low | Low | A thousand items a year with their edits is some 20 MB |
| The closing line's form drifts from the protocol | Medium | Low | Only its first word, the id, is looked for. Without it the entry still has everything else |

## References

- Issue #2303 (this); #2294 (Stuck), #2295 (Responding), #2296 (the Machine Manager's notifications), #2299
  (Track).
- Specs 1819 and 2209 (the Attention tab), 2269 and PR #2285 (requests), 2045 (the landing page and its shared
  cache), 2041 (`afx workspace remove`), 2104 (export and import), 1658 (stored paths on Windows); #2156
  (stopped workspaces are not read).
- `codev/resources/decision-protocol.md`; `codev/resources/arch.md`.
