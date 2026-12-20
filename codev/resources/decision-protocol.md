# The Attention tab: one file, one hub

How a workspace's owner and its architects handle everything that waits on the owner through one
markdown file, `codev/state/pending-decisions.md`. The dashboard's **Attention** tab is a view of
that file: see the Attention tab section of [`commands/agent-farm.md`](commands/agent-farm.md).
This is a working agreement between people and agents, not a porch protocol; nothing is spawned
from it.

- **The owner** is the human whose word clears a gate, a merge, a spend or a product choice.
- **The hub** is one architect, named `main`. It is the only agent that edits the file.
- **Every other architect** sends its items to the hub and acts on the word the hub relays.

Anything that waits on the owner goes through the file, one item per thing, and each item is one
of four kinds (section 2a): a **decision** to make, a **task** only the owner can do,
**information** to see, or an **operational** problem with the running system. Routine status
reports do not.

Before writing an item at all, ask what the owner could notice that the agents could not, or do
that they could not. If nothing, do not post it: propose a standing rule instead, so that kind of
step stops coming to the owner.

The owner can ask about any open item before giving a word, as often as they like. A question
asked on the tab goes straight to the architect that owns the item, and that architect answers it
on the item with `afx attention answer` (section 3c).

The owner can also start something from the Attention page: a request to the workspace's `main`
architect. A request is not an item and never enters the file; `main` answers it with the same
command, in a thread of its own (section 3f).

## 1. The intake message (architect → hub)

An architect sends the item in one message, either quoted in it:

```bash
afx send architect:main 'DECISION <name>-<n>: <question>
<the item, exactly as it should appear>'
```

or written to a file, with the file's path (absolute, or from the workspace root) on the line
after the first:

```bash
afx send architect:main 'DECISION <name>-<n>: <question>
<path to the file holding the item>'
```

The first line is `<KIND> <name>-<n>: <title>`. `<KIND>` is the item's kind (section 2a):
`DECISION`, `TASK`, `INFORMATION` or `OPERATIONAL`. For a decision the title is its question, so
the line reads `DECISION <name>-<n>: <question>`. The `**Kind:**` line inside the item is what
counts; the first word tells the hub what is coming. Append ` [urgent]` only when a live user or
running work is blocked. In the quoted form, single-quote the message, because inside double
quotes the shell runs the item's backticks; write an apostrophe inside it as `'\''`. A file
needs no quoting, and the architect can run `afx attention lint <file>` on it before sending.
Ids are `<architect name>-<running number>` (`web-4`, `main-12`): each architect keeps its own
counter, across all four kinds, and never reuses a number. The id also decides who is asked:
a question on `web-4` goes to the architect named `web` (section 3c).

Two more messages close an open item without the owner's word: `CLEARED <id>: <what happened>`
when an operational problem has gone away, and `WITHDRAWN <id>: <why>` when an item of any kind
no longer needs the owner (section 3, step 6).

## 2. The item

An item is written for an owner who last thought about its topic a week ago, and who can often
rule from its title and word line alone. Some of its parts are fixed and the rest are chosen to
fit it:

```markdown
### <name>-<n> · <YYYY-MM-DD HH:mm UTC> · <The decision and its consequence, in plain words>

- **Impact:** <what changes for you, or for a person using the product, on a yes: where it lands and what a person would notice>
- **Context:** <what the thing is, why it exists, and the earlier ruling that led here, by its word and date>
- **<Label>:** <the item's own parts, each labelled to fit it>
- **Hub's check:** <added by the hub before it posts the item>
- **Recommendation (<name>):** <the recommended word and why, in one or two sentences>
- **Links:** <every artifact the item rests on, pinned to a commit>

**Your word:** `<recommended word>` = <what happens on that word> / `<other word>` = <what happens on that word>
```

- **Fixed parts.** `Impact` is the first bullet and `Context` the second; `Recommendation`,
  `Links` and the `**Your word:**` line close the item, in that order, with only the questions
  and answers of 3c between `Links` and the word line. The labels between `Context` and
  `Recommendation` are chosen to fit the item: `Cause`, `Fix`, `Testing` and `Not checked`
  below serve most items that propose a fix. The hub adds `Hub's check` just above
  `Recommendation` (section 3). The template is a decision's; an item of another kind starts
  with its kind line, and a task, an information item or an operational item with one action
  has no `Recommendation` (section 2a).
- **Title.** The heading's question states the decision and its consequence in plain words, as
  a question or a statement.
- **Impact.** What changes for the owner, or for a person using the product, on a yes, in about
  two lines and before any problem or mechanism: where the change lands (a branch, staging,
  production, this machine) and what a person would notice, including "nothing".
- **Context.** What the thing is, why it exists, and the earlier ruling that led here, by its
  word and date.
- **Cause**, on any item that proposes a fix: why the fault happens at its source, read in what
  actually runs, and whether the fix **removes** the cause or only **tolerates** it. Several
  faults get a small table: fault, cause, removes or tolerates.
- **Fix**, or what changes, in product terms. When wording that a person or a model sees
  changes, give the exact wording before and after, in a table.
- **Testing.** Each number carries a few words saying what it counts, before and after side by
  side. A result that went against the change is stated as plainly as one for it; a result
  that did not pass first time shows every run.
- **Not checked.** A named list of what nobody has checked, and of what cannot be shown until
  after the merge.
- **Hub's check.** One paragraph by the hub: what it read or ran itself, what it did not, and
  anything that must happen before the decision is carried out. Each claim says who checked it:
  "read by me", "the architect's figure, not re-checked by me".
- **Options.** Every word on the word line is an option, `hold` included, so an item that
  offers `hold` beside two other words has three options. Two options are on the word line
  only. Three or more also get a table whose rows are the options and whose columns are what
  differs for the owner (what happens, what it costs, what a person sees), never mechanisms.
  The table sits between `Context` and `Recommendation`, with no label: `**Options:**` is the
  older form for descriptions (see What the tab reads), not a heading for the table.
- **Recommendation.** Exactly one option, in backticks, owned by the architect that wrote the
  item, in one or two sentences. A hub that disagrees says so in its check; it does not swap the
  recommendation.
- **Links.** Every artifact the item rests on, pinned to an exact commit, never to a moving
  branch.
- **The word line is last.** The recommended option comes first, each option followed by ` = `
  and what happens on that word, and nothing follows the line. Do not write "(recommended)"
  after the first option: the tab already marks it, and text between a word and its ` = ` stops
  the tab reading the description.

Three writing rules hold throughout. Name a thing by what a person sees, not by what the code or
the team calls it. Never leave an id on its own: the thing first, then its id ("the login fix,
pull request 412"). An item stands alone: no "see the other item", no "as discussed".

An item has no line limit. A plain merge of a small fix is about ten lines; a doubtful result
or a choice among three can run to forty, most of it tables. The limit is on chat (section 3e)
and on messages between agents.

The stamp is when the item was written, in UTC on the 24-hour clock, as
`date -u '+%Y-%m-%d %H:%M UTC'` prints it; the tab shows it in each viewer's own time. The hub
bounces a malformed item back, naming what is missing, and does not post it.

### 2a. Four kinds

Every item is one of four kinds, and every kind keeps exactly one `**Your word:**` line, so every
item is still answered with one word.

| Kind | What it is | What the owner does | Word line | What closes it |
|---|---|---|---|---|
| **Decision** | A choice the owner makes | Asks; gives a word, with or without a comment | The options, two or more | The owner's word |
| **Task** | Something only the owner can do: sign in, approve a code on a device, supply a value | Asks; does it; says so | `done` / `cannot` | The owner's word. The architect then checks that it worked, and raises a new task if it did not |
| **Information** | Something to see, with nothing to choose: an experiment's results, a report | Asks; reads it; says so | `seen` | The owner's word |
| **Operational** | Something wrong with the running system: a hold, a load limit, a service down | Asks; gives a word | One or more actions, or `seen` when there is nothing to choose | The owner's word, or the architect reporting that it cleared (`CLEARED`), whichever comes first |

Each kind is opened the same way, by an architect's message to the hub (section 1); an
operational item comes from the architect that saw the problem. The hub does the closing for
every kind, moving the item to `## Ruled` as one line (section 3). Tower closes nothing and raises
nothing by itself.

**The kind line.** An item that is not a decision says its kind in a line `**Kind:** <kind>`,
alone, as the first non-blank line under its heading: `task`, `information` or `operational`
(`decision` may be written too, and any letter case reads). An item without one is a decision,
so a file written before kinds reads as it always did. A kind line anywhere else is ordinary
text, and the lint says so. A kind that is not one of the four is named on the card, which takes
no word until the hub fixes it; it still takes questions.

**What changes by kind.** The rest of section 2 holds for all four: the heading, `Impact` first,
`Context`, `Hub's check`, the links, and a ` = <what happens>` after every word. What differs:

| Kind | Word line | `Recommendation` | Table at three or more options |
|---|---|---|---|
| Decision | Two or more options | Required, names the first | Required |
| Task | Exactly `done`, then `cannot` | Not needed | n/a |
| Information | Exactly `seen` | Not needed | n/a |
| Operational | One or more actions, or `seen` | Required when there are two or more | Required |

The fixed words still say what they mean on that item: `` `done` = you are signed in / `cannot` =
say why in the comment ``, `` `seen` = close it ``. `Impact` fits the kind: what a yes changes
(decision), what is stuck until it is done (task), what the result means for the owner
(information), what is broken and for whom (operational). The tab labels the word for what is
wanted: "Your word" on a decision or an operational item, "When it is done" on a task, "When you
have read it" on an information item, whose one word starts chosen.

**A task never asks for a secret through the tab.** Whatever the owner types on the tab is
written to a file or sent as a message. A task that needs a password or key says where the owner
puts it (a sign-in command, a keychain, a settings file), and `done` means it is there. The tab
says so on every task: "Do not type a password or key here."

### Worked examples

A decision: a fix with two options.

```markdown
### web-4 · 2026-10-18 01:40 UTC · Keep the page when a session expires mid-edit, so nobody loses a draft?

- **Impact:** on production, after the next deploy: a person whose session expires while editing keeps the page and the draft, and sees nothing unless the sign-in cannot be refreshed. Nothing changes for anyone whose session does not expire.
- **Context:** when a session expires, the editor reloads the page and the unsaved draft is lost; two people reported lost work this month. Your ruling on the lost-drafts report (web-2) on 2026-10-15 was `fix`, for a fix that never loses a draft.
- **Cause:** the editor treats an expired session as a signed-out person and reloads at once. `retry` removes the cause: it refreshes the sign-in in the background and reloads only if that fails. `signout` tolerates it: the reload still happens, with the draft kept on the device first.
- **Testing:** login tests, 41 before the change and 42 after, all passing; the new one expires a session during an edit. A forced expiry on staging lost the draft before the change and kept it after. The first staging run after the change failed on a timeout in the page load, unrelated to sign-in; the second passed. Both runs are linked.
- **Not checked:** a session that expires while the person is offline. How often sessions expire on production shows only after the deploy.
- **Hub's check:** read by me: the new test and the logs of both staging runs. The 41 and 42 are web's figures, not re-run by me. Nothing has to happen before the merge.
- **Recommendation (web):** `retry`: it removes the cause, and nobody sees a sign-in page they did not ask for.
- **Links:** the login fix, pull request 412, at commit `3f2c1ab`: https://github.com/example/app/pull/412/commits/3f2c1ab; its spec at that commit: https://github.com/example/app/blob/3f2c1ab/codev/specs/412-session-expiry.md; both staging runs of that commit: https://github.com/example/app/actions/runs/7351 and https://github.com/example/app/actions/runs/7352

**Your word:** `retry` = merge the fix as built: refresh the sign-in in the background and keep the page / `signout` = rework the fix to sign the person out and keep the draft on this device
```

A decision among three, with its table:

```markdown
### ops-3 · 2026-10-20 16:05 UTC · Backups stop on 2026-11-02 when their storage fills: pay for more, keep fewer days, or leave out uploaded files

- **Impact:** decides what a restore of production can bring back. With `storage` nothing changes but the bill; with `fewer` a restore reaches back 14 days instead of 30; with `noattach` it brings back every record but no uploaded file.
- **Context:** production is backed up every night, and each backup is kept 30 days: your ruling on backup retention (ops-1) on 2026-03-02 was `30days`. Uploads have grown fourfold since; the storage holding the backups is 90% full and fills on 2026-11-02, after which the nightly backup fails.

| Option | What happens | What it costs | What a person sees |
|---|---|---|---|
| `storage` | Storage doubles; backups kept 30 days, as now | $40 a month more | Nothing |
| `fewer` | Backups kept 14 days instead of 30 | Nothing | A restore cannot reach back past 14 days |
| `noattach` | Uploaded files left out of backups | Nothing | A restored record shows its uploads as missing |

- **Measured:** backup storage in use, read once a day: 2.7 TB on 2026-09-20 and 3.6 TB on 2026-10-20, of 4 TB; at that rate it is full on 2026-11-02. A restore of last night's backup into a scratch copy took 40 minutes and matched production row for row; it is the restore log's last entry.
- **Not checked:** whether anyone has needed a restore from further back than 14 days. The restore log keeps 90 days and shows none in that time; nothing older is known.
- **Hub's check:** read by me: the storage readings and the restore log. The $40 a month is ops' figure, copied from the provider's price page on 2026-10-20, not re-checked by me. Before `storage` is bought, the card on the account needs room for the new charge.
- **Recommendation (ops):** `storage`: it is the only option nobody notices, and $40 a month is inside the operations budget you set.
- **Links:** all at commit `9e41d0c`: the storage readings: https://github.com/example/app/blob/9e41d0c/ops/backup-usage.csv; the restore log: https://github.com/example/app/blob/9e41d0c/ops/restore-log.csv; the price as ops copied it: https://github.com/example/app/blob/9e41d0c/ops/backup-price.md; the backup settings: https://github.com/example/app/blob/9e41d0c/ops/backup.yaml

**Your word:** `storage` = buy double the storage and keep 30 days / `fewer` = keep 14 days, from tonight / `noattach` = leave uploaded files out of backups, from tonight
```

A task: something only the owner can do, with no secret through the tab.

```markdown
### web-9 · 2026-10-21 09:10 UTC · Sign in to the app store again, so the iOS update that keeps drafts can go out

**Kind:** task

- **Impact:** the iOS update that keeps the page when a session expires waits until you sign in; the web update is out already.
- **Context:** the app store asks the account holder for a code from their phone every 30 days, and your last sign-in ran out on 2026-10-20. Your ruling on keeping the page when a session expires (web-4) on 2026-10-18 was `retry`.
- **What to do:** in a terminal on this machine, run `npm run store:signin`, sign in as the account holder, and enter the code your phone shows. The sign-in is kept in this machine's keychain: type nothing from it here.
- **Hub's check:** read by me: the failed upload's log, which stops at the sign-in. Nothing else has to happen first.
- **Links:** the failed upload of the iOS update: https://github.com/example/app/actions/runs/7360

**Your word:** `done` = you are signed in, and web uploads the update / `cannot` = say why in the comment, and web asks how else to send it
```

Information: a result to see, with nothing to choose.

```markdown
### ops-8 · 2026-10-22 18:30 UTC · The new search holds 400 people at once under a second, and slows past 600

**Kind:** information

- **Impact:** the launch you set for 2026-11-05 expects at most 300 people at once, which the test held with room to spare; nothing needs your word but that you have seen it.
- **Context:** you asked for a load test before the new search goes live, in your ruling on the search launch (ops-5) on 2026-10-15: `test`. It ran on staging on 2026-10-22, against a copy of production's data.

| People at once | Slowest page in 100 | Errors |
|---|---|---|
| 200 | 0.4 s | none |
| 400 | 0.9 s | none |
| 600 | 2.8 s | 3 in 1,000 |

- **Not checked:** searches in languages other than English; the test sent English searches only.
- **Hub's check:** read by me: the test's report. The figures are ops', not re-run by me.
- **Links:** the test's report at commit `b7d20e4`: https://github.com/example/app/blob/b7d20e4/ops/load-test-search.md; the run itself: https://github.com/example/app/actions/runs/7375

**Your word:** `seen` = close it
```

Operational: something wrong with the running system, with two actions.

```markdown
### ops-7 · 2026-10-24 16:40 UTC · The nightly backup has failed twice: run it again now, or wait for tonight's

**Kind:** operational

- **Impact:** nothing is lost yet: the last good backup of production is from 2026-10-22. A third failure would leave it three days without one.
- **Context:** production is backed up every night and each backup kept 30 days; your ruling on backup storage (ops-3) on 2026-10-20 was `storage`. The backups of 2026-10-23 and 2026-10-24 failed.
- **Cause:** the storage provider replaced the key the backup signs in with on 2026-10-23. Ops has put the new key in the backup settings, and a test sign-in with it succeeds.
- **Hub's check:** read by me: both failed runs' logs, which stop at the sign-in, and the test sign-in's output. Nothing has to happen before a retry.
- **Recommendation (ops):** `retry`: the cause is fixed, and waiting leaves one more day without a backup.
- **Links:** both failed runs: https://github.com/example/app/actions/runs/7381 and https://github.com/example/app/actions/runs/7389; the backup settings at commit `c41e9a2`: https://github.com/example/app/blob/c41e9a2/ops/backup.yaml

**Your word:** `retry` = run the backup again now / `wait` = leave it for tonight's run
```

Had tonight's backup succeeded before the owner gave a word, ops would send the hub
`CLEARED ops-7: tonight's backup succeeded with the new key`, and the hub would record it in
`## Ruled` (section 3, step 6) as:

```markdown
- **ops-7** · The nightly backup has failed twice: run it again now, or wait for tonight's → CLEARED 02:14 UTC: tonight's backup succeeded with the new key
```

### What the tab reads

The Attention tab parses the file by these rules. An item that follows them gets its words to choose
from, none of them chosen until the owner presses one, and taken back by pressing it again (the
recommended one keeps its tag); one box, "Your own answer, a note, or a question"; a send button that
names what it sends (`Send “<word>”`, with the box's text as its note, or `Send my own answer` for the
text alone); and **Ask its architect**, which sends what is in the box to its architect as a question
(3c); and **Put on ice**, which parks it unanswered (3i). The tab never sends a word the owner did not press.

- **Items are the `###` headings under `## Open`.** An item runs to the next `#`, `##` or `###`
  heading, so inside an item use `####` or bold labels, never a higher heading. The file has
  exactly one `## Open`. An item outside `## Open` and `## Ruled`, above `## Open` or under any
  other heading, is refused: the tab does not show it but names it as a problem of the file, and
  `afx attention lint` reports its line.
- **The kind is the `**Kind:**` line** that is the first non-blank line under the heading
  (section 2a); without one, the item is a decision. An older Tower shows the line as text and
  treats the item as a decision, which it can still answer. The tab groups the open items by
  kind, in this order: Operational, Tasks, Decisions, Information, each group with its count and
  in the file's order within it; an empty group is not shown. The count on the tab, as on the
  Tower page and in VS Code, is how many items wait on the owner: those with nothing written
  under their word line, whatever their kind.
- **The heading is id · stamp · question.** The first word is the id; ` · ` (space, middle dot,
  space) separates the id, the stamp and the question. A heading without a stamp is id ·
  question, and a first part the tab cannot read as a stamp stays in the question, shown as
  written. Open items that share an id are read-only until the ids differ.
- **The stamp carries its zone; nothing assumes one.** Agents write it as `YYYY-MM-DD HH:mm UTC`,
  24-hour and in UTC (section 2). The tab converts the stamp using only the zone written in it
  and shows its date and time in the viewer's local time. For anything a person types it also
  reads `YYYY-MM-DD h:mm am` (or `pm`), or 24-hour `YYYY-MM-DD HH:mm`, then the zone the time
  was read in: the North-American generic zones `PT`, `MT`, `CT`, `ET`, `AKT` and `HT`
  (daylight saving follows the stamp's date), fixed abbreviations such as `UTC`, `GMT`,
  `EST`/`EDT`, `CET`/`CEST`, `JST` and `AEST`/`AEDT` (`CST` is North-American Central), offsets
  such as `+05:30`, `UTC+5:30` or `GMT-3`, and IANA names such as `Europe/Berlin`. Any other
  zone, including ambiguous abbreviations such as `IST`, `BST` and `AST`, is shown as written
  and marked not converted, as is a time the clocks skipped or repeated that day.
- **A file may name its zone once.** A line `_Zone: <zone>_` above `## Open`, from the same
  list of zones, is the zone of every stamp that names none; the file template's is
  `_Zone: UTC_` (section 4). A bare time, `h:mm am` or `HH:mm`, is read as today in that zone
  when the tab reads the file, and shown as the time alone: as written, converted to your
  clock, with no date because none was written. Without a file zone, a stamp that names no
  zone is shown as written. A bare time is always read as today, so one written before
  midnight and read after it lands on the wrong day: the full form stays the one to write.
- **Exactly one `**Your word:**` line**, starting a line, outside a code block. The options are
  the backticked words on it, separated by ` / `. The first is the recommended one, and the tab
  marks it. A description follows a word after ` = ` and runs to the next ` / ` before a
  backtick: `` `retry` = keep the page / `signout` = sign out ``. Text between a word and its
  ` = `, such as "(recommended)", makes the tab skip that description; other text on the line
  is ignored.
- **A bare word takes its description from `**Options:**`.** Section 2 puts every description
  on the word line, and the tab also reads this older form: a word written without ` = …` on
  the word line is described by the body's `**Options:**` entry for the same word: ``(a) `word` = …``
  or ``(a) `word`: …`` after the label, or ``- `word` = …`` list items under it. A
  description on the word line wins; a word with neither shows bare.
- **Questions and answers** are body lines above the word line, `- **You asked (<time>):** …`
  and `- **<Name>'s answer (<time>):** …`, continued on lines indented two spaces. The tab shows
  them on the card as a thread (section 3c). Questions asked in the tab's own box are not in the
  file: Tower keeps them, and shows them after these.
- **Images** are ordinary markdown in the body, above the `**Your word:**` line:
  `![Compact layout](decision-assets/web-4-compact.png)`. A relative path is read from the
  decisions file's directory and a path starting with `/` from the workspace root; keep the files
  in `decision-assets/` beside the decisions file. The tab shows PNG, JPEG, GIF, WebP and SVG
  files up to 10 MB that are inside the workspace (symlinks followed), and `http(s)` URLs as
  they are. An image it cannot show (missing, outside the workspace, another type, too large, or
  a `data:` URL) appears as its alt text and path, marked not loaded. A click opens an image full
  size in a new tab.
- **Whatever follows the `**Your word:**` line is the ruling.** While nothing follows it, the
  card takes a word: its send button writes the chosen word on the next line and then the note
  after a blank line, exactly as the owner would type them. Once any text follows the line, typed
  by hand or written by the tab, the card shows it as the current ruling and takes no new word.
- **`## Ruled`** is shown read-only, as written, in the group "History" at the bottom of the
  page, with Tower's record of what has ended there (section 3g). History is closed on every load
  and counts nothing. Opened, it lists the last fifty topics, ruled items and requests the owner
  ended, newest first, each with how it ended and when; a row opens in place to the card it had,
  read-only. Then come the lines of `## Ruled` the record does not hold, each as written: nothing
  more of them was kept. A line the record holds is shown as its item, never twice. One box at the
  top searches every topic, not only the fifty. A page that does not show History (the VS Code
  panel) shows `## Ruled` as written under the label "Closed", since not everything in it was
  ruled.

In a file that names its zone, a bare time converts, and a heading without a stamp is an id
and a question (the item bodies are left out here):

```markdown
_Zone: UTC_

## Open

### web-6 · 01:40 · Should the export keep the old column names?

### web-5 · Should the nightly report move to the morning?
```

## 3. What the hub does

1. **Check.** Before posting, the hub checks the item itself: it reads or runs what it can of
   what the item rests on, and adds the `Hub's check` paragraph (section 2). It then runs
   `afx attention lint <file>` on the item, writing an item that came quoted in a message to a
   file first, and posts only when the lint reports nothing to fix. The lint checks each kind's
   words (section 2a).
2. **Post.** The hub puts the item at the top of `## Open`, updates the status line
   (`N open — <ids>`), and tells the owner in chat (3e), marking it `[urgent]` if the architect
   did. The item's stamp is in UTC (section 2), and
   the file's `_Zone: UTC_` line stays UTC (section 4).
3. **Learn of rulings.** The owner rules in the tab, by typing in the file, or in chat. A ruling
   made in the tab reaches the hub as a message from Tower, under a `[USER via Attention tab]`
   header: `RULED <id>: <word>`, or `ANSWERED <id> in the owner's own words:` when no word was
   chosen, with the comment on the lines after it. Words with no word are the owner's answer
   ("neither: do X"), relayed and recorded as a ruling (step 4); if they carry a question, 3b
   applies. A question the owner asks on the tab goes to the item's architect as
   `QUESTION <id> #<n>:` (3c), never as a ruling. The notice
   goes only to an architect named `main`, and waits for it to come back if it is not running;
   a workspace without one gets no notice, so its hub must scan the file. A ruling typed
   into the file reaches the hub when the owner says so in chat (a short agreed word, such as
   `ddu` for "decisions doc updated") or when the hub's own watch on the file sees the change.
   Either way the hub scans every open item for text on the lines under its `**Your word:**`
   line and replies with one line per ruling found. A word in chat counts the same, within the
   rule for a plain "ok" (3e).
4. **Relay and record.** For each ruling the hub relays at once,
   `afx send architect:<name> 'RULING <id>: <word> (owner, <time> UTC)'`, with the owner's
   comment verbatim on the lines after it when there is one, and moves the item out of
   `## Open` into `## Ruled` as one line, the comment quoted after the word when there is one:
   ``- **<id>** · <time> UTC · <question> → `<word>` — "<comment>"``.
   A ruling that carries a question goes through 3b first.
5. **Done.** The architect acts and replies `DONE <id>: <one line of what happened>`; the hub
   appends ` → DONE <time> UTC: <what happened>` to the item's line in `## Ruled`. On a task's
   `done`, the architect first checks that the task worked; if it did not, it raises a new task
   saying what is still missing.
6. **Cleared and withdrawn.** An open item can close without the owner's word. An architect
   whose operational problem has gone away sends `CLEARED <id>: <what happened>`, and the hub
   moves the item to `## Ruled` as
   ``- **<id>** · <title> → CLEARED <time> UTC: <what happened>``. An item of any kind that no
   longer needs the owner goes the same way with `WITHDRAWN <id>: <why>`, recorded as
   ``- **<id>** · <title> → WITHDRAWN <time> UTC: <why>``. If the owner gave a word first, the
   word stands: the architect acts on it and replies `DONE`, as for any ruling. Begin every line
   in `## Ruled` with ``- **<id>**``: Tower keeps the line with the item (section 3g), and finds
   it by that.
7. If the owner rules in chat to another architect directly, that architect sends the hub
   `RULED <id>: <word> (owner, <time> UTC, in chat)`, and the hub records it the same way.
8. The hub's own items use the same format, under `main-<n>`.

The hub writes the file as little as possible: one write per scan, recording every ruling
found, and new items in batches. It re-reads the file immediately before each write. Every
time it writes, in the file or in a message, is UTC on the 24-hour clock, read from the clock
with `date -u '+%H:%M UTC'`: that is the `<time> UTC` above, and the Q&A times in 3c. A stamp
adds the date (section 2).

### 3b. A ruling that carries a question comes back as an item

When the owner's word carries a question or a choice ("retry, but could this sign people out
twice?"), the hub does not answer it in the relay and move on. It posts a new item with the
options and its recommendation before directing anyone, unless the answer is a plain fact with
no design behind it. The same holds for a gap the hub finds after a ruling (a receipt that did
not cover what was ruled on, a step the ruling implied but did not say): it goes into the file,
as an item or as a line under the ruled item, not into chat alone. Chat tells the owner the
file changed; the file is where the decision lives.

### 3c. Questions and answers, in the item

The owner can ask about an open item any number of times before giving a word. A question
reaches an architect in one of two ways.

**Asked in the tab, to the item's architect.** On an item that takes a word, the owner types the
question in the card's one box, "Your own answer, a note, or a question", and presses
**Ask its architect**; the word chosen,
if any, stays chosen and nothing is ruled. An open item that takes no word has a box of its own,
"Ask web". A question asked either way goes, through the inbox and its gate, to the architect the
item's id names (`web` for `web-4`), or to the hub when no architect of that name is registered in
the workspace. The hub is not involved and the file is not touched: Tower keeps the questions and
answers under the item's id, in its own database, and shows them on the item in the order asked.
The architect receives:

```text
### [USER via Attention tab → web | 2026-10-18T02:05:11.000Z] ###
QUESTION web-4 #1: Keep the page when a session expires mid-edit, so nobody loses a draft?
> Could retry hide a real sign-out from the user?

Answer it on the item, in plain words: afx attention answer web-4 1 --file <file>
###############################
```

The owner's words are the lines after `> `. The quoting is there so that nothing pasted into a
question can pass for the message's own header, end or command. The architect answers from its
own terminal, with the answer in a file or in quotes:

```bash
afx attention answer web-4 1 --file answer.md
afx attention answer web-4 1 'No. A refresh that fails still signs the user out and says why.'
```

- **The answer** shows on the item under its question at the tab's next read. Write it as an
  item is written (section 2): plain words, for an owner who last thought about this a week
  ago, saying who checked what. If the answer changes the item, send the hub the rewritten item
  as well (3d).
- **A correction** is another answer to the same question, and it replaces the earlier one,
  whoever gave either. The earlier answer stays where it was, dimmed, struck through and marked
  Superseded (`(superseded)` in `afx attention show`); the command says that the new answer
  replaces it. Nothing is deleted.
- **A second question** while the first waits gets its own number, and each answer goes under
  its own question, whichever is answered first.
- **Only an architect answers.** The command refuses any other terminal. It is refused, too, once
  the item has left `## Open`; `afx attention show <id>` still prints the item's questions and
  answers, open or closed.
- **What the owner sees while waiting.** Each question says whether it is waiting for the
  answer, not yet delivered (with the inbox's reason, for example that the architect is not
  running), or dismissed from the inbox, in which case the owner is asked to ask again. A held
  question reaches the architect when it comes back, as any held message does.
- **Limits.** A question or an answer holds at most 10,000 characters, and an empty one is
  refused.

**Reaching the hub another way.** A question typed into the file under the word line, a comment
with no word that asks something, or a question in chat comes to the hub, which, in order:

1. Relays it verbatim to the owning architect:
   `afx send architect:<name> '<id>: no word yet. The owner asks: "<question>". Answer in one short plain-words message.'`
2. Pastes the answer into the item, above the `**Your word:**` line, as two labelled lines,
   adding its own check where it can make one:

   ```markdown
   - **You asked (02:05 UTC):** "Could retry hide a real sign-out from the user?"
   - **Web's answer (02:12 UTC):** No. A refresh that fails still signs the user out and says why.
     Main checked the test that forces a failed refresh: it signs out and shows the message.
   ```

3. Lifts the question out from under the word line, so that nothing follows the
   `**Your word:**` line. The scan no longer reads the question as a ruling, and the tab takes
   a word again. The item stays open, and the owner rules after reading the answer. If the
   answer changes the choice, the item is rewritten (3d).

A second question gets a second pair of lines under the first.

### 3d. A change to an open item is a rewrite

A change to an open item is a rewrite in place: the architect sends the whole item again under
the same id with a new stamp, and the hub checks it (step 1) and replaces the open item with
it. Nothing is appended to the old text. The question-and-answer lines of 3c are the one
exception and stay as they are; the questions asked in the tab belong to the item's id, so a
rewrite keeps them too. A rewrite changes the item, so a word the owner sends from
the old text is refused, with a request to review the item and send it again.

- **A wrong figure that reached the owner is corrected in the item, by name:** "Earlier you
  were told X. That was mine and it was wrong; this replaces it."
- **A departure from something the owner approved is named as one**, even when small.

### 3e. Chat

- **A new item.** The chat line for a new item is its title in bold and four to six short
  points: what it does, what the hub checked itself, what it did not, and any result that went
  against it. The item is not repeated.
- **Waiting on you.** Every chat report to the owner ends with a "Waiting on you" list: one line
  per open item with its words, the recommended one first. When nothing is open the report says
  so, and names anything parked on an earlier word of the owner's.
- **A plain "ok"** approves only when exactly one thing is waiting. With several, the hub asks
  which, in one line, and touches nothing. Never attribute a decision to the owner without a
  turn of the owner's that can be cited.

```text
**Keep the page when a session expires mid-edit, so nobody loses a draft?**
- Refreshes the sign-in in the background instead of reloading the page.
- I read the new test and the logs of both staging runs myself.
- I did not re-run the login tests; their counts are web's.
- The first staging run failed on a timeout unrelated to sign-in; the second passed.

Waiting on you:
- Keeping the page when a session expires (web-4): `retry` / `signout`
- Backups stopping on 2026-11-02 (ops-3): `storage` / `fewer` / `noattach`
```

### 3f. Requests from the owner, to `main`

The owner can start something from the Attention page: a request to the workspace's `main`
architect, typed into the box at the top of the view ("Ask <workspace>'s main architect"), or on
the machine's landing page for a workspace they choose. A request is not an item. It has no kind
and no word, and nothing about it goes into the file: Tower keeps it as a thread of its own, under
an id it makes, `request.` and eight hex characters. No item's id begins `request.`, and
`afx attention lint` reports one that does. Asking, answering, replying and ending a request never
read or write the file, and the hub has nothing to relay.

The page also lists each terminal that cannot go on without a person, such as an agent at a
permission prompt, under **Stuck**. Tower makes those entries itself and removes each when its cause
ends. Never write one in the file, to report it or to clear it. Their ids begin `stuck.`, which no
item's does either: the lint reports one.

`main` receives it through the inbox and its gate, as a question:

```text
### [USER via Attention tab → main | 2026-10-18T03:10:42.000Z] ###
REQUEST request.3f9a2c1b #1 from the owner
> Why did last night's backup fail? Run it again if it was the network.

Your answer shows in the owner's thread on the Attention page; to ask the owner something, ask it in your answer.
Answer it in plain words: afx attention answer request.3f9a2c1b 1 --file <file>
###############################
```

- **Answer it** with the command the message ends with, as a question on an item is answered
  (3c): `afx attention answer request.3f9a2c1b 1 --file answer.md`. The answer shows under the
  owner's words in the request's thread. Write it as an item is written (section 2): plain words,
  saying who checked what. Requests go to `main`, but any architect of the workspace may answer,
  and the thread names who did. An answer that reports work started for the request names what
  exists, as your role says: the issue, as a link the owner can open, and the builder started on
  it, or plainly why one of them has not happened.
- **To ask the owner something back, ask it inside the answer.** A later answer to the same
  question replaces the earlier one (3c), so a second answer is not the place for a question.
- **The owner's reply** is the next number, and arrives headed
  `REQUEST request.3f9a2c1b #2, the owner's reply (afx attention show request.3f9a2c1b prints the thread)`,
  ending with the command that answers it. The owner may reply before an answer arrives: the
  request waits on `main` until its latest question is answered. If that question's message is
  dismissed from the inbox before `main` gets it, the request waits on the owner, to ask again or end it.
- **Done.** The owner ends a request with Done, and it leaves the page. If it was still waiting
  for an answer, `main` is sent one line,
  `DONE request.3f9a2c1b: the owner ended this request; no answer is needed.` An answer or a reply
  on an ended request is refused, and says that the owner ended it.
- **Track.** The owner can also track a request, beside Done: it leaves their open list for a
  collapsed Tracking list, where it stays until an architect answers it again, and the machine's
  Machine Manager is told to follow it. `main` is not told, and nothing changes for it: an answer it
  owes is still owed, and is given with the same command. Each new answer brings the request back to
  the owner's open list, so answer again when there is news the owner would want. A later answer to
  a question replaces the earlier one, so write the whole answer, not an addition.
- **The Machine Manager may ask how a tracked request stands**, or ask for the news to be put in its
  thread. It cannot answer there itself. Asked how it stands, tell it; asked for the news, answer the
  request. It may also ask for word when the work reaches a gate, merges or is finished, since
  nothing else tells it. When the owner ends a request they had tracked, the Machine Manager is told
  to stop.
- **`afx attention requests`** lists the workspace's open requests: whether `main` is responding (with
  the number of the question owed) or it waits on the owner, when it started, and the first line of the
  owner's latest words. Those the owner has set aside follow under "Tracking". `afx attention track
  <request-id>` is the owner's Track from a terminal, for when they ask for it in words.
  `afx attention show <request-id>` prints a request's thread, `(open)` or `(done)`.

### 3g. What is kept

The file holds an item in full only while it is open. Tower keeps the rest, in its database on this
machine, for every workspace. It deletes nothing from this record, also when the workspace is removed.

- **Of an item**: its whole text, and each different text it had while it was open; each word or
  comment that stood under its `**Your word:**` line, with the time and whether it came from the
  Attention page or from the file; when it left `## Open`; and its line in `## Ruled`, as written,
  with what the hub adds to it later. Its questions and answers are kept as well.
- **Of a request or follow-up**: its whole thread, ended or not.
- **A word given in chat is kept only by the closing line.** Tower never sees the chat. Such an item
  is listed as "closed", not with a word, and the hub's line in `## Ruled` is all that says what the
  owner decided: write the word and the comment in it (step 4).
- **What nothing read is not kept.** Tower records a list when a page or a command reads it and the
  file has stayed the same for a second, and a ruling made on the Attention page at once. An item
  filed and closed while nothing was reading is not there. An image is kept as its name and path, not
  as a picture.

`afx attention history` lists what is over, in every workspace, newest first, and
`afx attention show <id>` prints a closed item as it was, with its rulings. Use them to cite an
earlier ruling. `afx attention history --json` writes the whole record out. The Attention page
shows the workspace’s closed items and ended requests in History (What the tab reads); reading
it there records nothing. Read ended follow-ups with the CLI commands above.

### 3h. Follow-ups an architect opens

A follow-up is a promise the architect owes, not a way to ask for the owner's word. If the owner
needs to decide or act, open an item. From the architect's own terminal:

```bash
afx attention follow --title "Check the migration" --owes "Report the result to the owner" --due 2026-12-18T17:00:00Z
afx attention answer <followup-id> --file <file>
afx attention done <followup-id>
```

Open prints `followup.` and eight hexadecimal digits. The prefix is reserved: lint reports it on
an item, and a request never uses it. Builders and the Machine Manager cannot open one.
The title and obligation are required; `--due` takes a date and time with `Z` or an offset, and
`--file` on open is optional first news. To change the promise or time, end it and open another.

The owner sees it in the existing Tracking list, beside tracked requests: the architect's name
and “follows up,” title, what is owed, due time if given (marked overdue after it passes), and
latest news time when there is news. It has no kind or word line, and is never in the owner's
open list, waiting count or responding count. The opener adds news with `answer`, without a
question number. Each post is kept. The existing thread's reply box sends the owner's words to
the opener through the inbox; any answer there is news, not another turn the owner owes.

The opener or the owner's Done ends it. Owner Done sends the opener one line, `DONE <followup-id>`.
Tower puts `DUE <followup-id>: <title>` in the opener's inbox once, even after a restart, if the
follow-up has not ended before enqueue. If the workspace or registration is gone at due time,
it waits until the workspace runs and that architect is registered again. A held notice is not
recalled by Done. The Machine Manager is not told to follow or stop following it.

`afx attention requests` and `afx attention tracked` include active follow-ups; `afx attention show`
prints the thread even after Done, and `afx attention history` lists ended follow-ups. The machine
Attention read, local or with `--tower`, has a separate `followups` list per workspace for active
ones: id, architect, title, owes, dueAt, openedAt and latestNewsAt only. It never reads a
follow-up's posts, and does not change what either machine read carries about requests.

### 3i. Items the owner puts on ice

The owner can set an open item aside without answering it: **Put on ice**, on the card, until they
say or until a date, or **Put on ice…** above the open list for every open item of one architect or
one workspace. The item leaves every count of what waits on the owner (the tab's badge, the Tower
page, `afx machine`, the machine and peer Attention reads, the Machine Manager's `WAITING` wake) for a
short **On ice** list under the open list, where it can still be read and answered, and where
**Bring back** returns it. A dated one comes back by itself when its date comes.

The item's architect (the one its id names, else `main`) is told once each way, as the owner's words
from the Attention tab, with nothing to answer:

```text
ON ICE web-4: parked by the owner, not answered, until 2026-12-22 08:00 UTC
OFF ICE web-4: brought back by the owner
```

`ON ICE` carries no `, until …` when it is until the owner says. `OFF ICE` says `its date came` for a
dated return and `answered by the owner` when the owner answers it from the On ice list (the ruling
then reaches the hub as any other, step 3).

- **An item on ice is not ruled.** Neither act on it nor withdraw it: it stays under `## Open` as it
  is, and waits for the owner.
- **Tower keeps the ice, not the file.** Editing the item does not take it off ice; closing it (moving
  it to `## Ruled`) does, and sends nothing. An item filed again under the same id is not on ice.
- **From a terminal, only on the owner's word**: `afx attention ice <id>... [--until <date>]
  --a-human-explicitly-approved-this` (refused without the flag) and `afx attention unice <id>...`.
  `afx attention show` and `history` say when an item was on ice and how it came back.

## 4. The file

Create it with `afx attention init`, which writes the template below to
`codev/state/pending-decisions.md`, or to the path `dashboard.decisionsFile` names, and never
replaces a file that is already there. The Attention tab appears once the file exists.
`afx decisions init` is the same command, under its old name.

```markdown
# Attention: what waits on the owner — all architects (hub: main)

Rule inline: one word on the line under an item's **Your word:** line, or in the Attention tab.
Newest first. Only main edits this file; architects send items with `afx send architect:main 'DECISION …'`.

_Status: 0 open._
_Zone: UTC_

## Open

## Ruled
```

The `_Zone: UTC_` line stays UTC. Agents write every stamp in UTC, and the line is the zone of
any stamp that names none, bare times included; a person who types a time in another zone
writes the zone after it. Newest first in both sections.
`## Open` holds only what still needs a word; `## Ruled` keeps one line per item. The item's full
text is in Tower's record (section 3g).
