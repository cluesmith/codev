# Owner decisions: one file, one hub

How a workspace's owner and its architects make decisions through one markdown file,
`codev/state/pending-decisions.md`. The dashboard's **Decisions** tab is a view of that file:
see the Decisions tab section of [`commands/agent-farm.md`](commands/agent-farm.md). This is a
working agreement between people and agents, not a porch protocol; nothing is spawned from it.

- **The owner** is the human whose word clears a gate, a merge, a spend or a product choice.
- **The hub** is one architect, named `main`. It is the only agent that edits the file.
- **Every other architect** sends its asks to the hub and acts on the ruling the hub relays.

Anything that needs the owner's word goes through the file, one item per question. Status
reports and FYIs do not.

Before writing an item at all, ask what the owner could notice that the agents could not. If
nothing, do not post a decision: propose a standing rule instead, so that kind of step stops
coming to the owner.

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

The first line is `DECISION <name>-<n>: <question>`; append ` [urgent]` only when a live user
or running work is blocked. In the quoted form, single-quote the message, because inside double
quotes the shell runs the item's backticks; write an apostrophe inside it as `'\''`. A file
needs no quoting, and the architect can run `afx decisions lint <file>` on it before sending.
Ids are `<architect name>-<running number>` (`web-4`, `main-12`): each architect keeps its own
counter and never reuses a number.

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
  `Recommendation` (section 3).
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

### Two worked examples

A fix with two options:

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

A choice among three, with its table:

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

### What the tab reads

The Decisions tab parses the file by these rules. An item that follows them gets a click box
per option and a comment box.

- **Items are the `###` headings under `## Open`.** An item runs to the next `#`, `##` or `###`
  heading, so inside an item use `####` or bold labels, never a higher heading. The file has
  exactly one `## Open`.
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
  them on the card as a thread (section 3c).
- **Images** are ordinary markdown in the body, above the `**Your word:**` line:
  `![Compact layout](decision-assets/web-4-compact.png)`. A relative path is read from the
  decisions file's directory and a path starting with `/` from the workspace root; keep the files
  in `decision-assets/` beside the decisions file. The tab shows PNG, JPEG, GIF, WebP and SVG
  files up to 10 MB that are inside the workspace (symlinks followed), and `http(s)` URLs as
  they are. An image it cannot show (missing, outside the workspace, another type, too large, or
  a `data:` URL) appears as its alt text and path, marked not loaded. A click opens an image full
  size in a new tab.
- **Whatever follows the `**Your word:**` line is the ruling.** While nothing follows it, the
  card takes a submit, which writes the chosen word on the next line and then the comment after
  a blank line, exactly as the owner would type them. Once any text follows the line, typed by
  hand or written by the tab, the card shows it as the current ruling and takes no new submit.
- **`## Ruled`** is shown read-only, as written.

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
   `afx decisions lint <file>` on the item, writing an item that came quoted in a message to a
   file first, and posts only when the lint reports nothing to fix.
2. **Post.** The hub puts the item at the top of `## Open`, updates the status line
   (`N open — <ids>`), and tells the owner in chat (3e), marking it `[urgent]` if the architect
   did. The item's stamp is in UTC (section 2), and
   the file's `_Zone: UTC_` line stays UTC (section 4).
3. **Learn of rulings.** The owner rules in the tab, by typing in the file, or in chat. A ruling
   made in the tab reaches the hub as a message from Tower: `RULED <id>: <word>`, or
   `QUESTION <id>:` when no word was chosen, with the comment on the lines after it. The notice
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
   appends ` → DONE <time> UTC: <what happened>` to the item's line in `## Ruled`.
6. If the owner rules in chat to another architect directly, that architect sends the hub
   `RULED <id>: <word> (owner, <time> UTC, in chat)`, and the hub records it the same way.
7. The hub's own asks use the same format, under `main-<n>`.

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

### 3c. The owner's question gets the architect's answer, in the item

When the owner writes a question instead of a word (in the tab's comment box, under the word
line, or in chat), the hub, in order:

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
   a submit again. The item stays open, and the owner rules after reading the answer. If the
   answer changes the choice, the item is rewritten (3d).

A second question gets a second pair of lines under the first.

### 3d. A change to an open item is a rewrite

A change to an open item is a rewrite in place: the architect sends the whole item again under
the same id with a new stamp, and the hub checks it (step 1) and replaces the open item with
it. Nothing is appended to the old text. The question-and-answer lines of 3c are the one
exception and stay as they are. A rewrite changes the item, so a submit the owner started on
the old text is refused, with a request to review the item and submit again.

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

## 4. The file

Create it with `afx attention init` (or `afx decisions init`), which writes the template below to
`codev/state/pending-decisions.md`, or to the path `dashboard.decisionsFile` names, and never
replaces a file that is already there. The Attention tab appears once the file exists.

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
`## Open` holds only what still needs a word; `## Ruled` keeps one line per item.
