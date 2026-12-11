# Specification: The Attention tab

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

The owner asked for this on 2026-12-10, in these words:

> What I'd like to do next is expand the decisions tab. Please rename it to the attention tab.
> That's decisions I need to make, tasks I need to do, information I need to see, operational
> issues. So please introduce those 4 types: operational, decision, tasks (e.g. you want me to log
> in, get you a password or something), information I need to see -- results of experiments etc.
> Secondly, I want there to be a Q+A section for each issue. So I can just type in questions, the
> questions go to the agent and the answers come back. This comes before the decision.

Two things are missing today:

1. **The tab holds only decisions.** A sign-in only the owner can do, a result to look at, or a
   service that is down reaches the owner in chat, if at all, and scrolls away.
2. **Asking a question is slow and blocks the item.** A question today is typed into the place
   where the ruling goes, which locks the item, and another agent has to carry the question, the
   answer and the unlocking by hand.

It affects the owner, usually on a phone; the architects that raise items; and the hub, the
architect named `main` that keeps the file.

## Current State

**One file per workspace.** Items live in `codev/state/pending-decisions.md` (or the path
`dashboard.decisionsFile` names). `## Open` holds items, one `###` heading each, ending in one
`**Your word:**` line with the options. `## Ruled` keeps one line per closed item. The file is
personal state: git ignores it.

**Who writes it.** The hub, and Tower in one case: a ruling made on the page is written under the
item's word line. So the rule today is "the hub, plus Tower for a ruling", with Tower's writes
queued, checked and atomic.

**How a ruling travels.** Tower writes the word into the file, then sends the hub a message,
`RULED <id>: <word>`, through the inbox and its gate. The hub relays it to the architect named in
the item's id (`web-4` is web's) and moves the item to `## Ruled`.

**How a question travels today**, six steps:

1. The owner types it in the comment box, chooses no word, and submits.
2. Tower writes it under the word line. The item is now locked: no second question, no ruling.
3. The hub gets `QUESTION <id>:` and relays it to the owning architect.
4. The architect answers the hub in a message.
5. The hub pastes the question and the answer into the item by hand.
6. The hub removes the question from under the word line, which unlocks the item.

If the hub is busy or stopped, nothing moves and the page does not say why.

**Where the name shows.** There are two tabs called Decisions: the one in each workspace's
dashboard, and the one on the Tower page that lists every workspace's items. The name is also in
the Tower page's Overview, the VS Code Cockpit and panel, and the `afx decisions` commands.

**What the counts count.** They disagree. The Tower page counts items with nothing written under
the word line. The dashboard and `afx machine decisions` count every item under `## Open`,
answered ones too. The VS Code Cockpit shows no count (issue #1970).

### Open issues read for overlap

| Issue | Overlap | What this spec does |
|---|---|---|
| #1970, decisions count in the overview and Cockpit | It asks for the count this spec has to define | **Absorbs it** (D5) |
| #1839, show times in the viewer's clock | Its second half covers question and answer times | **Absorbs that half.** Times in the `## Ruled` list stay with #1839 |
| #1843, options separated by ` · ` read as one option | Same word line, separate fault | Leaves it open |
| #1838, report a bad `_Zone:` line once | Same file, separate fault | Leaves it open |
| #1891, impact-first items and lint | Rules 1 to 4 and the options-table lint are already in the protocol and `afx decisions lint` | Nothing to absorb. Only its idea for porch's verify gate is left; recommend closing it with that split out |

## Desired State

**In short.** The tab is called **Attention**. Each item is one of four kinds and says which. Every
item has a question box above the ruling. A question goes straight to the architect that owns the
item; the answer appears under the question on the same item. Asking never locks the item. The
hub's file keeps its format and its writers.

### D1. The four kinds

Every kind keeps exactly one `**Your word:**` line, so every item is still answered with one word.

| Kind | What it is | What opens it | What the owner does | Word line | What closes it |
|---|---|---|---|---|---|
| **Decision** | A choice the owner makes | An architect sends it, the hub posts it, as today | Asks; gives a word, with or without a comment | The options, two or more | The owner's word |
| **Task** | Something only the owner can do: sign in, approve a code on a device, supply a value | The same | Asks; does it; says so | `done` / `cannot` | The owner's word. The architect checks; if it did not work, it raises a new task |
| **Information** | Something to see, with nothing to choose: results, a report | The same | Asks; reads it; says so | `seen` | The owner's word |
| **Operational** | Something wrong with the running system: a hold, a load limit, a service down | The same, from the architect that saw it | Asks; gives a word | One or more actions, or `seen` when there is nothing to choose | The owner's word, **or** the architect reporting that it cleared, whichever is first |

- **The hub does the closing**, for every kind: it moves the item to `## Ruled` as one line, as
  today. Tower closes nothing and raises nothing by itself.
- **Cleared.** The architect sends the hub `CLEARED <id>: <what happened>`. The hub moves the item
  to `## Ruled` with `→ CLEARED <time> UTC: <what happened>`.
- **Withdrawn.** An item of any kind that no longer needs the owner goes the same way, with
  `WITHDRAWN <id>: <why>`.
- **A task never asks for a secret through the tab.** What is typed there is written to a file and
  sent as a message. A task that needs a password or key says where the owner puts it (a sign-in
  command, a keychain, a settings file), and `done` means it is there. On a task, the page says
  under both boxes: "Do not type a password or key here."

### D2. How a kind is written in the file

A line `**Kind:** <kind>`, alone, as the first non-blank line under the item's heading:

```markdown
### ops-7 · 2026-12-11 16:40 UTC · The nightly backup has failed twice

**Kind:** operational

- **Impact:** nothing is lost yet; a third failure leaves two days without a backup.
…
**Your word:** `retry` = run it again now / `wait` = leave it until tonight
```

- `<kind>` is `decision`, `task`, `information` or `operational`, in any letter case.
- **No kind line means decision.** Every file written before this change reads as it does today.
- **An unknown kind** is reported on the card, naming the four. The item takes no word until it is
  fixed, as with the other faults the tab reports; questions still work.
- A kind line anywhere else is ordinary text, and the lint says so.
- **An older Tower** shows the line as text and treats the item as a decision. It can be answered.

**The message that opens an item** starts with its kind: `DECISION`, `TASK`, `INFORMATION` or
`OPERATIONAL`, then `<id>: <title>`, as `DECISION <id>: …` does today. The kind line in the item
is what counts.

**The lint** checks each kind. The heading, `Impact` first, one word line, the word list and the
links are checked for all four, as today. What differs:

| Kind | Word line | Recommendation | Table at three or more options |
|---|---|---|---|
| Decision | Two or more options | Required, names the first | Required |
| Task | Exactly `done`, then `cannot` | Not required | n/a |
| Information | Exactly `seen` | Not required | n/a |
| Operational | One or more | Required when there are two or more | Required |

Every word still needs its ` = <what happens>`, the fixed ones too, so that each says what it means
on that item: `` `done` = you are signed in / `cannot` = say why in the comment ``,
`` `seen` = close it ``. `Impact` fits each kind: what a yes changes (decision), what is stuck until
it is done (task), what the result means for the owner (information), what is broken and for whom
(operational).

### D3. Questions and answers

**Asking.** Above the ruling, each item that is still waiting has a box, "Ask web", naming the
architect who will get it, and an **Ask** button. The box can be used any number of times. It does
not touch the ruling being written below it.

**Who gets it.** The architect the item's id names. If no architect of that name is registered in
the workspace, the hub gets it, and the box says "Ask main" before anything is typed. If there is
no hub either, or the item's id is missing or shared with another item, there is no box and the
card says why.

**What the agent receives**, through the inbox and its gate, as a ruling notice travels today:

```text
### [USER via Attention tab → web | 2026-12-11T02:05:11Z] ###
QUESTION web-4 #2: Keep the page when a session expires mid-edit, so nobody loses a draft?
> Could retry hide a real sign-out from the user?

Answer it on the item, in plain words: afx attention answer web-4 2 --file <file>
###############################
```

The owner's text is quoted, every line after `> `, so nothing pasted into a question can pass for
the message's own header, end or command. The page shows it unquoted.

**Answering.** The architect runs that command, or `afx attention answer <id> <number> '<answer>'`.
Tower records the answer and the page shows it at its next read (two seconds on the workspace's
tab). An architect may answer the same question again, for a correction: both are shown, the later
one last.

**What the page shows**, in the order asked, each question with its own answers under it:

| State | What the question says |
|---|---|
| The message reached the agent's prompt, no answer yet | "Waiting for web's answer · asked 2:05 PM" |
| The message is held | "Not yet with web: <the inbox's own reason>", for example that web is not running |
| Someone dismissed the message from the inbox | "Web did not get this. Ask again." |
| Answered | The answer, "web · 2:12 PM" |
| The inbox has since cleared out its record of the message (30 days, as for any message), no answer yet | "Waiting for web's answer · asked 40 days ago" |

A second question is asked the same way while the first waits, and gets its own number and state.
On the Tower page a collapsed item says "asked, waiting for web" or "answered", so the owner can
tell without opening each one. Times show in the viewer's clock.

**Questions already in files.** The `You asked` and `<Name>'s answer` lines the hub has pasted
into items still show, first, with their times in the viewer's clock.

**Where it is kept, and the one-writer rule.** Tower keeps the questions and answers in its own
database, not in the hub's file. The file's writers do not change: the hub, plus Tower for a
ruling. The thread has one writer, Tower, which records a question when the page sends one and an
answer when the command sends one. Asking or answering never alters the file, so it cannot collide
with the hub's edit, and an answer arriving does not throw away a ruling half typed.
(Choice 2 gives the alternatives.)

**The hub's part.** The hub no longer carries questions asked on the page. A question typed into
the file by hand, or asked in chat, it still carries as today. When an answer changes the item,
the architect sends the hub the rewritten item, as today.

#### Contracts

These are additions, but for one field. The document's `version` was a hash of the file; it now
covers the thread too. Pages only ask whether it changed, and that stays true, so the version number
of the decisions routes (`DECISIONS_API`) stays 1.

| What | Shape |
|---|---|
| Ask | `POST …/api/decisions/ask`, body `{ id, question, requestId }` → the re-read document, or a refusal |
| Answer | `POST …/api/decisions/answer`, body `{ id, number, answer, from }` → the re-read document, or a refusal |
| On each item | `kind`; `questionTo`: the architect a question goes to, or null when none can be asked. Absent from an older Tower, so a newer page shows no box |
| On each recorded question | An entry in the item's existing `qa` list, in today's shape: `{ kind: 'asked', time, markdown, answered }`, plus `number`, `instant` (ISO time), `delivery` (`delivered`, `held` or `dismissed`) and `deliveryReason` (the inbox's, when held). `answered` is true from the first answer on |
| On each recorded answer | The same list: `{ kind: 'answer', name, time, markdown }`, plus `number` and `instant` |
| The `qa` list's order | The hub's pasted entries first; then each recorded question by number, with its own answers after it, oldest first. `time` is written out (`2026-12-11 02:05 UTC`), so an older page reads the whole thread as it reads pasted entries |
| On the document | `version` covers the file and the thread, so a page that skips an unchanged document still shows a new answer |
| `requestId` | Made by the page for one press of Ask, and unique in a workspace. The same id, item and text again returns the document and records and sends nothing, even if the item has since closed; two at the same moment count as one. The same id with another item or text is refused as `invalid-request` |
| The same answer again | Same question, architect and text: recorded once |
| In Tower's database | One table, only ever added to: workspace, item id, question number, whether it is a question or an answer, who, the text, when, the request id, and the message it was sent as |
| Commands | `afx attention answer <id> <number> ['<answer>' \| --file <path>]`; `afx attention show <id>`, which prints an item's thread |

New refusals: `empty-question`, `empty-answer`, `text-too-long`, `no-recipient`,
`question-unknown` (no such number on that item), `not-an-architect`. The existing ones cover the
rest: `heading-missing`, `heading-duplicate`, `already-ruled`, `workspace-stopped`, `not-found`.

#### Edges

| Case | What happens |
|---|---|
| The owning architect is stopped | The question is recorded, its message is held, and the card says so. It is delivered when the architect returns, as any held message is |
| Tower restarts | Questions, answers and held messages survive: all are in the database |
| The page reloads | Recorded questions stay. A question typed but not sent is lost, as an unsent ruling is today |
| Asking fails, or the connection drops | The text stays in the box with the reason. Pressing Ask again cannot record it twice: the retry carries the same request id |
| Two questions, or two answers, at once | Both are recorded, with different numbers for questions |
| Tower fails between recording and sending | Cannot leave a half: the question and its message are saved together in one transaction |
| The item is ruled or closed while a question waits | The architect can still answer while the item is under `## Open`; the page shows it. After that the command is refused and says the item is closed. The thread is kept, and `afx attention show` prints it |
| The item changes or is rewritten | The thread stays: it belongs to the item's id |
| The item leaves the page with a question half typed | The text is kept at the top of the page as a held draft, as a ruling is today |
| The workspace is stopped | Asking and answering are refused, and nothing of the workspace is read |
| A newer page on an older Tower, or the reverse | No question box; everything else works. Older pages show recorded questions and answers as they show the hub's pasted ones |
| An item id is used a second time | It would show the first item's thread. Ids are never reused, by the existing rule |
| Text that is empty or over 10,000 characters | Refused. Anything else is accepted, headings and code blocks included |

### D4. The ruling, under the questions

On each card, top to bottom: the kind, the title, the body, the questions and answers, the
question box, the word and its comment. The word form works as today for every kind. Its label
says what is wanted:

| Kind | Label |
|---|---|
| Decision, operational | Your word |
| Task | When it is done |
| Information | When you have read it |

Today's comment box is labelled "Comment or question". It becomes "Comment", since questions have
their own box. A comment with no word is still accepted, as a ruling in the owner's own words
("neither, do X"). The hub's notice for it stays `QUESTION <id>:`, as today: the owner wrote
something and chose no word, and the hub reads which it is. A question to an architect is told apart
by its number, `QUESTION <id> #<n>:`, and its answer command.

### D5. Order, filters and counts

**One meaning for every count: what is waiting on the owner.** An item is waiting while nothing is
written under its word line, whatever its kind and whether or not a question is unanswered. An
item with a fault counts too, until the hub fixes it. The tab, the headings, the Overview, the
Cockpit and `afx machine attention` all use it.

| Where | Reads |
|---|---|
| Both tabs' labels | "Attention 5"; "Attention" when none wait. The dashboard's tab gains its count here |
| Tower page Overview | "Attention · 5 waiting", then the first five, each with its kind |
| A workspace's row on the Tower page | "3 waiting on you" |
| Cockpit entry | "Attention", with the number beside it; "no file" when the workspace has none |
| Empty | "Nothing needs your attention." |

The Cockpit and dashboard numbers come from one addition to the overview Tower already serves:
`attention: { hasFile, waiting }`, or null when it cannot be read. It is read from the
parsed copy Tower already keeps, so an unchanged file is not read again. The Cockpit's
activity-bar badge and the workspace row's own summary stay as they are.

**Order: by kind, then by age.** Groups, in this order, each with its heading and count:
**Operational**, **Tasks**, **Decisions**, **Information**. Within a group, today's order: oldest
first on the Tower page, the file's order on the workspace's tab. An empty group is not shown.

**Filter.** On the Tower page, a workspace menu when more than one workspace has something waiting.
It is not remembered: a reload shows everything, so nothing stays hidden by accident. There is no
filter by kind, since the groups already separate them; a row of kind buttons can be added at the
gate, at the cost of a row of a phone's screen.

### D6. The rename

**The rule: what a person reads changes; what a program reads stays.**

| Changes to Attention | Old name still works | Keeps its name |
|---|---|---|
| Both tabs' labels, headings and messages | `afx decisions init` and `lint`, the same commands as `afx attention init` and `lint` | The file, `codev/state/pending-decisions.md`, and its setting, `dashboard.decisionsFile` |
| The Tower page's Overview block and workspace rows | `afx machine decisions`, the same as `afx machine attention` | Inside the file: `## Open`, `## Ruled`, `**Your word:**`, and `DECISION <id>:` as a message |
| VS Code: the Cockpit entry, "Codev: Open Attention", the panel's title | | `decision-words.md`, `decision-assets/`, and the protocol's own file name, `decision-protocol.md` |
| The commands `afx attention …` and `afx machine attention` | | Links to an item (`?tab=decisions&item=…`) and the remembered tab |
| The header on messages from the tab | | The routes, their fields, the SDK, the packages' exports |
| The docs, the roles and the skills that describe it, in both trees | | Reading another Tower: the `decisions` read and the `--read-decisions` grant |
| The heading of a newly created file | | VS Code's internal ids, so saved panels and key bindings survive |

- The old commands print the same output and no notice.
- `## Ruled` is shown on the page under the label "Closed", since not everything in it was ruled.
- Finished specs, plans, reviews and release notes are history and are not edited.

### D7. Every surface

- **Phone.** Both tabs are used at phone width: see the item, ask, read the answer, give the word,
  without sideways scrolling, hovering or zooming.
- **VS Code** shows the same cards, so it has the same kinds and the same question box.
- **Codev Cloud** reaches the Tower page through its proxy; asking works there as ruling does.
- **Another Tower's read** (`afx machine attention --tower`): what that Tower sends is unchanged,
  the title and the word, without kinds or threads. It is printed as this Tower's own is, with the
  same count, which that Tower's answer already allows.

## Success Criteria

**End to end**

- [ ] S1. At 390 × 844, on the Tower page: open an item, ask a question, see it waiting, see the
  answer appear without reloading, choose a word, submit. The word is in the file. The same on a
  workspace's own tab.
- [ ] S2. The question arrives at the owning architect's terminal through the inbox, with the
  command that answers it, and running that command puts the answer on the item. With the hub
  stopped, the whole exchange still works.
- [ ] S3. A second question asked before the first is answered shows as its own entry, and each
  answer lands under its own question, whichever is answered first.
- [ ] S4. An answer arriving while a ruling is half typed leaves it as it was, and it submits.

**Kinds**

- [ ] S5. One item of each kind shows its kind in words, its label and its words; each takes its
  word, and the hub is told.
- [ ] S6. A file from before this change shows the same items, options and threads as before, all
  as decisions.
- [ ] S7. An unknown kind is named on the card, takes no word, and takes a question.
- [ ] S8. The lint passes one good item of each kind, and reports each fault in D2's table.

**Counts, order, rename**

- [ ] S9. With one workspace running, the two tabs, the Overview, the Cockpit and
  `afx machine attention` show the same number.
- [ ] S10. A new operational item appears above older items of other kinds. The workspace
  menu narrows the list; a reload clears it.
- [ ] S11. No text a person reads on the pages, in VS Code or in the commands' help calls the tab
  Decisions. Every name in D6's second and third columns still works.

**Safety**

- [ ] S12. Nothing in this change writes to a terminal except through the inbox and its gate.
- [ ] S13. Asking and answering leave the hub's file byte for byte the same.
- [ ] S14. Each row of D3's edge table behaves as written.
- [ ] S15. Question and answer text is rendered by the same safe renderer as an item's body: a
  script or a raw tag in it does not run.
- [ ] S16. A question holding a message header, a message's closing line and a command of its own
  reaches the agent as quoted text, inside one message.

**Both trees**

- [ ] S17. The protocol, the command reference, the architect's role and the `afx` skill describe
  the four kinds and the questions, the same in `codev/` and `codev-skeleton/`. The architecture
  notes no longer say the file is the only state.

## Constraints

- Messages to an agent go through the inbox and its gate; nothing writes a terminal directly.
- The hub stays the one agent that edits the file.
- Only running workspaces are read.
- A decision is still answered with one word; the question box does not replace the word line.
- New state goes in Tower's existing database; the change adds a table and alters none.
- The views stay free of anything tied to one host: the box shows only where the host can send.
- **Who can reach the new routes:** whoever can reach Tower today, locally or signed in through
  Codev Cloud, the same as for ruling. The name on an answer is **not
  verified**: Tower checks only that it is an architect registered in that workspace. The command
  fills it in from the terminal it runs in, and refuses in a builder's; a caller that skips the
  command can give any architect's name. That is the trust `afx send` has today.
- **What removes a thread:** nothing in this change, and nothing limits how many are recorded. This
  is accepted: each is at most 10,000 characters, and whoever can add one can already rule and
  message agents.
- **Moving to another machine:** `afx workspace export` carries the file but not the thread, as it
  carries no held messages.

**Not in this change:** Tower raising or closing items by itself; showing porch's gates as items;
telling the owner about an answer when no page is open; kinds or threads in another Tower's read;
renaming the file.

## Assumptions

- Ids keep their form, `<architect>-<number>`, and are not reused.
- The hub is the architect named `main`.
- Architects run in terminals Tower started, which is how the command knows which one it is.

## Solution Approaches

### Approach 1: The file stays; Tower carries the questions (recommended)

A kind line in the hub's file, and threads kept by Tower and sent straight to the owning architect.
Small change to the file, none to its writers, and the hub drops out of every question.
**Cost:** an item's thread is not in the file, so a person reading the file itself does not see it.
**Risk:** low.

### Approach 2: Everything in the file, through the hub

Add the kinds and a question box, and leave the hub to carry questions as it does today.
**Cost:** least code, but it keeps what the owner is asking to lose: answers wait on the hub, and
the file is edited by two writers far more often. **Risk:** medium.

### Approach 3: Items move into Tower's database

Architects raise and close items with commands; the file goes away.
**Cost:** the hub's role, every workspace's file and the protocol all change. Cleanest in the long
run, far more than was asked for. **Risk:** high.

### The choices

Each is a real choice. The recommendation is first, and is what the rest of this spec says.

**Choice 1. How a kind is written**

| Option | Cost |
|---|---|
| **A line under the heading (recommended)** | One more line per item; older Towers show it as text |
| A word in the heading | Older Towers lose the item's date, and a title starting with that word is misread |
| A section per kind in the file | Older Towers show none of the items; every hub re-learns the layout |
| Guessed from the words on the word line | Nothing to write, but a decision offering `done` becomes a task |

**Choice 2. Where questions and answers are kept**

| Option | One-writer rule | Cost |
|---|---|---|
| **Tower's database (recommended)** | Unchanged | Not visible in the file; stays behind on a move to another machine |
| In the item, written by Tower | Tower becomes a frequent second writer, and can collide with the hub's edits | Answers may not contain headings or code blocks, which would break the file; each answer discards a ruling half typed unless that check is loosened |
| A second file beside it, written by Tower | Unchanged | Like the database, plus a new format and place to manage; a question and its message can no longer be saved together |
| In the item, written by the hub (today) | Unchanged | Waits on the hub every time |

**Choice 3. How the answer gets back**

| Option | Cost |
|---|---|
| **A command (recommended)** | An agent that replies in chat instead leaves the question waiting; the message ends with the exact command to prevent that |
| A reply message Tower matches to the question | No new command, but a wrong match puts an answer on the wrong item |
| A message to the hub, which pastes it (today) | Waits on the hub |

**Choice 4. What closes an operational item** (the owner's to settle)

| Option | Cost |
|---|---|
| **The owner's word, or the architect reporting it cleared (recommended)** | If the owner answers and the problem persists, it leaves the list until the architect raises it again |
| Only when it clears | It stays listed after the owner has answered, so the list is no longer just what waits on them |
| By itself, when Tower sees it clear | Tower has to learn to watch each kind of problem; a project of its own |

**Choice 5. How far the rename goes** (the owner's to settle)

| Option | Cost |
|---|---|
| **What a person reads, with the old commands kept (recommended)** | The file is still called `pending-decisions.md` |
| That, and the file | Two file names to support for good; every hub's notes name the old one |
| That, the file, and the internals | Also breaks older VS Code extensions, the Codev Cloud page and read grants already given |

**Choice 6. What the count counts** (the owner's to settle)

| Option | Cost |
|---|---|
| **Everything waiting, all four kinds (recommended)** | Something to read counts the same as something urgent |
| Leave information out | The number no longer matches the list |
| A number per kind | Too wide for a tab on a phone; the headings show it anyway |

**Choice 7. The order** (the owner's to settle)

| Option | Cost |
|---|---|
| **By kind, operational first, then by age (recommended)** | An old decision sits below a new operational item |
| By age only, as today | Oldest first puts a service that just went down at the bottom |
| By workspace | The same problem, once per workspace |

**Choice 8. The Work tab's "Needs Attention" list** (the owner's to settle). It lists pull requests
and builders waiting at a gate, and would sit beside a tab called Attention.

| Option | Cost |
|---|---|
| **Rename that list "Pull requests and builders" (recommended)** | One heading changes that was not asked for |
| Leave it | Two things called Attention, holding different items |

## Open Questions

**Critical:** none.

**Important:** choices 4 to 8 are the owner's. Each has a recommendation; approving the spec takes
them, and any can be changed at the gate.

**Nice to know:**

- Should the owner be told of an answer when no page is open, by a phone notification? Not in this
  change; nothing here stands in the way.
- Should Tower raise operational items itself, from what it already measures? A later spec.

## Test Scenarios

**In a browser, against a scratch Tower on its own port, with a throwaway workspace**

1. The headline path (S1, S2), on both pages, at phone width and at desktop width.
2. Two questions, answered out of order (S3). An answer during a half-typed ruling (S4).
3. The owning architect stopped: the question says it is held; on start it is delivered.
4. Four kinds, their groups and counts, and the workspace menu (S5, S9, S10). Screenshots at both widths.
5. A connection dropped during Ask, then a retry: one question recorded.

**In unit tests**

6. The parser: each kind, none, unknown, misplaced; a set of files written before this change,
   unchanged but for the kind (S6, S7).
7. The lint: each row of D2's table (S8).
8. Asking and answering: each refusal; a repeated request id, before and after the item closes, and
   with other text; a repeated answer; numbers under concurrent asks; the question and its message
   saved together or not at all; the file untouched (S13, S14).
9. Who a question goes to: the id's architect, the hub when it is gone, no box when neither exists.
10. The document's version changes on a question, an answer and a delivery; a page polling an
    unchanged file shows the answer.
11. Text holding a script, raw tags, headings, code blocks and a message's own header and closing
    line, as a question and as an answer (S15, S16).
12. Old names: each in D6's second and third columns (S11).
13. Mixed versions: a document without `questionTo` shows no box; a document with the new fields
    passes through the views as they are today.

**In VS Code's test harness**

14. The panel asks and shows an answer. The Cockpit entry shows its number, and "no file".

**Docs**

15. The two trees match; the protocol's examples parse and pass the lint, one of each kind.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| An agent answers in chat, and the question waits forever | Medium | Medium | The message ends with the exact command; the protocol says so; the page shows how long it has waited, and the owner can ask again |
| An answer is recorded but an open page never shows it, because the page skips unchanged files | Medium if missed | High | The document's version covers the thread; scenario 10 tests it |
| The owner types a password into the tab | Low | High | The line on each task, and the protocol's rule. It cannot be enforced |
| A hub working from its old instructions meets the new kinds | High at first | Low | Every message it gets today keeps its form; `done` or `seen` is relayed like any other word |
| The thread table grows without limit | Low | Low | Accepted (see Constraints) |
| Reading the file for the overview slows Tower (#2038) | Low | Medium | It uses the parsed copy Tower keeps; an unchanged file costs one file check |
| A rename misses a place | Medium | Low | S11 searches both trees and the built pages |

## References

- Issue #2209. Related: #1970, #1839, #1843, #1838, #1891, #2038.
- `codev/resources/decision-protocol.md`: how items are written and ruled today.
- Specs 1819 (the Decisions tab), 1963 (the views in VS Code), 2045 and 2093 (the Tower page), 2125 (reading another Tower), 1313 (the inbox).
