# Specification: Attention: a Stuck item for each stuck terminal, with a way into that session

## Problem Statement

A terminal can stop and wait for a person: an agent at a dialog, at a permission prompt, at a panel
that hides its input box, or with messages it cannot be given. The machine's landing page reports this
as a number on workspaces ("Workspaces 2 asking"). The number does not say which terminal, why, or
since when, and the owner has to find the workspace, then the agent, then its terminal.

The owner asked:

> Instead of workspaces having a count we should have a new type of attention which is stuck. If any
> of the terminals are stuck it should appear as an attention item with a way for me to deep dive into
> that session and to do it directly from the attention interface.

Who is affected: the owner, mostly on a phone; anyone reading a workspace's Attention tab; a page
outside this repository that embeds the shipped Attention view.

## Current State

**Tower already judges that a terminal is stuck, in three places that share words but not one decision.**

| What Tower finds | When | What shows it today |
|---|---|---|
| The agent reported that it asks something (a permission, a question) | At once, on its report | State word: "Needs input" on the builder's card, "Asking" on the landing page |
| A screen Tower recognises as one only a person answers (Claude Code's account dialog, another choice dialog, folder trust, theme, bypass warning, sign-in) | At once, read off the screen | The same state words, with the screen's own words |
| No input box on the screen, while messages are held for the agent | After 10 delivery checks in a row, about 15 s | State word "No input box found" |
| Messages held too long | 3 minutes by default (three times the configured escalation time) | A notice headed "Message delivery is STUCK for …", sent to the agent's architect |

The notice has its own rules: an architect is reported only for an unreadable screen or a dialog, never
for a draft on its line; a builder that was stopped on purpose is reported as "held until it is
resumed", not as stuck; and when the stuck agent is the workspace's front-door architect, nobody can be
told, so no notice is sent.

**What "needs input" covers today.** Claude Code reports it for a permission prompt, a question, and a
form a tool asks to have filled in. An agent that finished its turn is reported idle, also by Claude
Code's own reminder a minute later, so an architect at an empty input box is not "needs input". But
Claude Code reports nothing when a prompt is answered, so the state outlives the prompt in two cases:

- **Approved**: the state stays "needs input" until the command ends, however long it runs (#1851).
- **Refused in the dialog**: the agent is back at an empty input box, and the state stays "needs input"
  until the next prompt.

**What the workspace count counts today.** Each running workspace on the landing page has two chips:

- **"N asking"**: the workspace's live architects and unfinished builders whose state is "needs input",
  whatever the cause, with no delay. The sum over all workspaces is the number on the **Workspaces tab**
  ("Workspaces 2 asking"). The same chip is on the Overview's workspace table, and the Overview lists
  each asking agent above that table. Held messages are not counted.
- **"N waiting on you"**: unanswered items in the workspace's decisions file plus requests waiting on
  the owner. It has never counted terminals. The Attention tab's number is its sum.

This spec reads the owner's "workspaces having a count" as "N asking": it is the number on the
Workspaces tab, and the only workspace count made of stuck terminals.

**Counts served elsewhere.** The workspace overview's `attention.waiting` and the machine report's
`openDecisions` count decisions and requests. Neither counts stuck terminals.

**Getting into the session.** From the landing page the way in is a link that leaves for the
workspace's own page. That page shows each agent as a terminal, and for Claude Code also as a
conversation view with a one-press switch between the two. The landing page already shows one session
in place, the Machine Manager's, with the same component.

## Desired State

### 1. What counts as stuck

A terminal is stuck when it cannot go on without a person. Tower makes **one judgment per terminal**:
"not stuck", or one record with a cause, a time and words. Nothing new is detected: the causes are the
four rows above, and one is narrowed.

| Cause | Counts when | After how long |
|---|---|---|
| `screen` | Tower recognises a screen only a person answers | At once |
| `asks` | The agent reported a permission prompt or a question, and has not got past it (below) | At once |
| `no-input-box` | Tower has found no input box while messages are held | 10 checks in a row, about 15 s |
| `messages-held` | Its oldest deliverable message has been held past the time Tower reports it, and the hold is one Tower words as STUCK | 3 minutes by default |

**Getting past an ask.** A reported ask is over when the agent reports anything else, or when Tower's
copy of the screen proves that the agent has its input box back. Going too early is the worst failure of
this feature, so the proof is strict and every doubt keeps the item:

- A dialog or a panel on the screen always keeps the ask, whatever else is drawn there.
- The proof is a complete frame that shows the input box with the cursor in it (or the box empty), and
  that does not end in a dialog's or a panel's footer. It must be seen twice in a row, at least 1 s apart.
- Readings in the first 5 s after the report do not count, because the report comes before the prompt is
  drawn. If the prompt is seen again, the ask counts again.
- A screen that is half drawn, unparsed or not recognised proves nothing.

The box reading has a known fault, #2290: a command echoed above an open panel could be taken for the
input box. This work relies on the reading as #2290 corrects it, which needs the cursor in the box, and
does not merge before that fix. It changes neither the delivery gate nor the delivery path.

**An agent that finished its turn and sits at an empty input box is never stuck.**

One terminal gives at most one item. When several causes hold, the first in the table's order names it.
An ask that says what it asks (a permission or a question) comes before "no input box": a prompt is what
hides the box, and the agent's own words for it say more. An ask of kind `other`, or one with no detail, says
only "needs input", so there the missing box names it (#2310's rule for the served state, which this shares).
The number of held messages is said whichever names it.

**Changing cause.** The item's `id` stays the same for as long as any cause holds. `why`, `action` and
`since` always describe the cause that names it. If a dialog opens on a terminal whose messages were
held, the item says the dialog and the dialog's time; if the dialog is answered and the messages are
still held, it says the messages and their time again. An agent stuck again later has the same `id` and a
later `since`.

What does **not** count, because Tower does not call it stuck today:

- an agent waiting at a porch gate, which has its own place already. Its state word is "Blocked", also
  when it has reported an ask. At a gate only `screen`, `no-input-box` and `messages-held` count, as the
  state word and the notice have it today;
- an agent whose process has exited, with no messages held;
- messages for a builder stopped on purpose, messages scheduled for later, and messages a person has
  chosen to hold for release;
- an architect, or the Machine Manager, with a draft on its line or with someone typing to it. That
  clears when the person sends or clears the draft, and the person is already there;
- an unspecified ask (`other`). The route accepts one, but no reporter Codev ships sends it, and it does
  not say that a person is needed.

**A finished builder makes no item**, by the rule that folds it away in the Workspaces tree today: its
work is done, so nothing waits on the answer. Its state word and the notice about its messages are
unchanged. "N asking" leaves finished builders out in the same way.

**A terminal Tower serves as exited can only be `messages-held`.** Its last screen outlives it and says
nothing about now, as the state word already has it.

Which terminals: every live architect and builder of a running workspace; a workspace shell, for
`messages-held` only, since Tower judges nothing else about a shell; and the Machine Manager, for every
cause but `messages-held`. A stopped workspace has none, as nothing of it is read.

**What a Stuck item does not catch.** These are limits of today's judgment, kept on purpose and repeated
in the pull request:

- **No input box, with nothing waiting.** Tower looks for the input box only when a message is waiting
  for that agent. A terminal left at an open panel with no message for it has no item.
- **A permission prompt across a Tower restart.** Tower remembers reported asks in memory only. After a
  restart, an agent still at a permission prompt has no item until it reports again or a message for it
  is held. Recognised dialogs are not affected: they are read off the screen.

A panel under its own echoed command (`/config`), with a message waiting, was a third limit when the
browser tests found it: the delivery gate read the echo as text typed in the input box. #2310 corrected the
gate's reading before this merged, so it is caught as `no-input-box`, as a panel with no echo (`/rewind`)
always was.

### 2. One judgment, three readers

- **State word.** An agent is served "needs input" exactly when its record has a cause of `asks`,
  `screen` or `no-input-box`. (`other` is the one exception: it keeps today's state word and makes no
  item.) The narrowing above therefore corrects the state word too: an agent past its ask is served
  "working" or "idle", as its screen shows. This closes #1851. `messages-held` does not change the state
  word: the agent itself may be working or idle, and the item says what is stuck.
- **Notice.** A notice that says STUCK is sent only for a terminal whose record exists, and its wording
  comes from the same source as the item's. (The Machine Manager has no architect, so those who wrote to
  it are told instead, as today. That notice does not say STUCK and is unchanged.)
- **Item.** An item exists exactly when the record exists and the agent is not a finished builder.

The item therefore covers a case the notice cannot: a stuck front-door architect.

### 3. The item

Each item shows, as plain text:

- **Which agent**: the workspace's name (on the landing page) and the agent's name.
- **Why**, in Tower's existing words, for example "waiting at a Claude Code dialog: it asks which
  account this session continues under".
- **Since when**, as an age: for an ask, when it was reported; for held messages, when the oldest was
  first held; for a screen, when it was drawn. The state word gives the same time.
  - **How a screen's time is kept.** At the first reading that finds the cause, the time is the screen's
    last output, so a dialog drawn while nobody was looking has its true age. Tower then remembers that
    time, in memory, for that terminal and cause, so a redraw or opening the terminal does not restart
    it. It forgets it when the cause ends or the terminal closes.
  - **Limit.** A screen redrawn before the first reading, or before a Tower restart, counts from that
    redraw.
- **What to do there.** For a recognised screen: what its choices do and what Enter or Esc would do. For
  any other: what Tower knows, and to look at the terminal first. No key is named as safe, or suggested,
  on a screen Tower has not recognised (the rule of #2286).
- **Held messages**, as a number when there are any. Never their contents.
- **One control: Open.**

It has no ruling box, no dismiss and no other control. It appears and disappears by itself.

Items are in a **Stuck** group, with its count, oldest first, above every other group, because an agent
is stopped until someone acts. The group is absent when nothing is stuck. "Nothing needs your attention."
shows only when nothing is stuck either.

### 4. Where it appears

- **The landing page's Attention tab**: every running workspace's items, and the Machine Manager's. The
  workspace filter applies to them. The Machine Manager belongs to no workspace, so its item shows only
  under "All".
- **The landing page's Overview**: in its Attention block, before the decisions. The block keeps its
  limit of five lines and its "and N more". A line leads to the item, as the block's other lines do.
- **A workspace's own Attention tab**: that workspace's items.

A workspace without a decisions file has no Attention tab, as today, so its own page and its VS Code
Cockpit entry show no Stuck number: there would be nothing to open. Its items are on the landing page, and
its Work tab's "Needs Attention" list names the agent as it does now.

### 5. Opening the session

**On the landing page**, Open shows the session in the Attention tab itself, in place of the list: a
header with a way back, the workspace and agent, and the reason, above the live session filling the rest
of the tab. The person can type in it. Going back returns to the list as it was, drafts and scroll
position included.

**On a workspace's own page**, Open selects that agent's existing tab (its pane, for an architect on a
wide screen). The session is already on that page, so a second copy of it is not made.

**For the Machine Manager**, Open shows its existing pane on the landing page.

For a Claude Code agent both the terminal and the conversation view are available, one press apart, as
on the workspace's page. **The terminal shows first**, because every cause is on the terminal's screen
and the conversation view cannot answer a dialog: it only says that Claude Code is asking in the
terminal. The issue asked for the conversation view first; the architect has changed that to the
terminal, and the owner sees it at the `pr` gate.

Edges:

- The cause ends while the session is open: the session stays open, and the header says the terminal is
  no longer stuck. It is never closed under the person.
- The session ends or is replaced while open: the header says so. Nothing is reopened by itself.
- The terminal has no running session (a builder whose session ended without being stopped, with
  messages held): the item has no Open and gives the command that resumes it.
- Two pages open the same session: the existing rule for one terminal in two windows applies.
- The page is reloaded: it returns to the list.
- The connection drops: the session shows its own reconnecting state, and the list keeps its last
  content with the existing "could not be read" message.

### 6. What happens to the counts

- **"N asking" is removed everywhere**: the Workspaces tab's label, each workspace row, the Overview's
  workspace table, and the Overview's separate list of asking agents, whose entries are now Stuck items.
  Nothing replaces it. Each agent's own row in the Workspaces tree keeps its state word, and an asking
  agent still opens its workspace's row by default and sorts first in it, as today.
- **"N waiting on you" stays** on workspace rows and keeps its meaning: decisions and requests. It does
  not count Stuck items.
- **Stuck is its own number, with its own word**, beside Waiting and Responding (#2295) and shown only
  when not zero: "3 waiting · 2 stuck · 1 responding". It is never added into Waiting. Where a label
  gives the waiting count as a bare number, "2 stuck" stands beside it. This is so on the landing page's
  Attention tab, its Overview block's heading, the panel's heading and workspace menu, a workspace's
  Attention tab and heading, and the VS Code Cockpit's Attention entry. Together the numbers equal what
  the view lists.
- **The landing page's numbers stay current on every tab.** Today the decisions are re-read every 2 s
  while Overview or Attention is shown, and not at all on the other tabs. They will also be re-read on
  the other tabs, because the Workspaces tab no longer carries a number of its own: every 15 s, and every
  5 s while something is stuck, so that a number that has gone out of date does not stay. While the page
  is hidden nothing is read, and it reads at once when shown again.

### 7. Contracts

All additions are optional. An existing host or an older Tower works unchanged.

**A stuck terminal**, one wire shape declared with Tower's other wire types and exported to hosts:

| Field | Meaning |
|---|---|
| `id` | `stuck.<kind>.<agent>`, such as `stuck.architect.main`; `stuck.manager` for the Machine Manager. Stable while stuck, unique in its workspace, and so `<workspace>:<id>` names it on the machine |
| `kind` | `architect`, `builder`, `shell` or `machine-manager` |
| `agent` | The agent's name in its workspace, as messages address it |
| `cause` | `asks`, `screen`, `no-input-box` or `messages-held`; an open set for readers |
| `since` | ISO 8601 time |
| `why` | Tower's words, plain text |
| `action` | What to do there, plain text |
| `heldMessages` | Number of deliverable messages waiting; 0 for none |
| `tabId` | Its tab on the workspace's page, or null |
| `terminalId` | Its live terminal, or null when it has none |
| `harness` | The harness Tower identifies, or null |

The prefix `stuck.` is reserved, as `request.` is: the decisions file's check reports an item whose id
begins with it. Everything is worded by Tower, so a reader that meets a `cause` it does not know shows
`why` and `action` as they are. The record names no workspace: a reader takes it from the workspace it
is listed under, which is also where Open gets the path for that workspace's terminal and conversation
routes.

**Where it is carried:**

| Read | Addition |
|---|---|
| `GET …/api/decisions` (a workspace) | `document.stuck`, a list. The document's `version` covers it, so a change is seen |
| `GET /api/machine/decisions` | `stuck` on each workspace, also when it has no decisions file, and nowhere else in the workspace: its `open` document does not repeat it. `machineManagerStuck` on the report, a record or null |
| `GET …/api/overview` | `stuck`, a number |

**Inside Tower**, one function returns every stuck terminal of the running workspaces and the Machine
Manager, at the time it is called. It can be called on a timer with no page open. An item appearing or
clearing is the difference between two answers, by `id` and `since`. That is what #2296 needs to tell
the Machine Manager; this work sends nothing itself.

**Unchanged:** `attention.waiting`, `openDecisions`, `/api/machine`, `/api/machine/agents`,
`decisionsApi` (stays 1), and every read another Tower may make. Stuck items never leave the machine's
own Tower.

**The shared view's host** gains one optional action, `openSession(terminal)`. Without it the group
shows with no Open. The VS Code panel does not provide it in this work. `docs/workspace-views.md`
documents the field, the group and the action.

**Who can reach it.** The reads carry the same access as today. No route is added. The session opened
from the landing page uses the workspace's existing terminal and conversation routes with the page's
existing key, so it gives no access the workspace's page does not already give. The words can include a
command an agent asks permission for; the same reads' neighbours already serve it, and it is shown as
text, never as markup.

## Success Criteria

- [ ] SC1. An agent at a recognised dialog appears as a Stuck item within 5 s on the landing page's
      Attention tab, its Overview, and its workspace's Attention tab, while that tab is on screen.
- [ ] SC2. An agent with no input box and a held message appears on the same pages within 25 s of the
      message being held.
- [ ] SC3. Messages held past the reporting time, in a way Tower words as STUCK, give an item within 5 s
      of that time.
- [ ] SC4. Each item leaves a list on screen within 5 s of its cause ending, and within 20 s for an ask,
      with no person editing or dismissing anything. On the landing page's other tabs, the number on the
      Attention label follows within 20 s.
- [ ] SC5. The item names the workspace and agent, why, since when, and what to do; for a recognised
      screen it says what the choices do. No text for an unrecognised screen names a safe key.
- [ ] SC6. At phone width, one press on Open shows that session on the landing page, and a key typed
      there reaches that terminal. The workspace's page does the same through its own tab.
- [ ] SC7. Going back returns to the list with drafts and scroll position kept.
- [ ] SC8. State word, notice and item come from one function. A test drives every cause and every
      exclusion in section 1 through it and fails if: the served state is "needs input" without a
      record of the three state causes (`other` aside), or the reverse; a STUCK notice is sent without a
      record; an item exists without a record; or a record has no item, finished builders aside.
- [ ] SC9. "N asking" is gone from the Workspaces tab, its rows and the Overview. "N waiting on you" is
      unchanged by a stuck terminal.
- [ ] SC10. On every surface in section 6, the waiting, stuck and responding numbers equal what the view
      lists under each, and a number that is zero is not shown (Waiting as #2295 has it).
- [ ] SC11. An embedding host without the new field or action renders as before; type tests show both
      are optional.
- [ ] SC12. Nothing is written to any decisions file.
- [ ] SC13. An architect that finished its turn and sits at an empty input box makes no item, through
      the real reporter's events.
- [ ] SC14. On real captured screens: a permission prompt still open keeps its item; approved and running
      clears it; refused and back at the empty box clears it; an open panel under an echoed command, and
      a half-drawn frame, keep it.
- [ ] SC15. However many terminals are live, one read makes one query of the message store and starts no
      process.
- [ ] SC16. A dialog drawn an hour before the first reading shows an hour; redrawing it, or opening the
      terminal, does not change that.
- [ ] SC17. A finished builder at a dialog makes no item.
- [ ] SC18. Browser tests cover SC1, SC2, SC4, SC6, SC7 and SC9 on a scratch Tower, with phone-width
      screenshots first.

## Constraints

- No new detector, no new timer that reads screens, and no background work for stopped workspaces.
- The judgment reads only what Tower holds: screen copies, reported states and its own short memory of
  both (section 3), the message store, and, for a builder it finds stuck, whether that builder is finished.
  It starts no process and makes no network call.
- The notice keeps its recipients, timing and once-per-episode rule.
- Tower never writes to a terminal because of this feature. Only the person does, in the open session.
- The shared view keeps doing no input or output of its own; everything goes through its host.
- Works behind Codev Cloud's path prefix and content policy.
- Tests never touch the live Tower, the live Machine Manager or a real decisions file, and use stand-in
  programs, not real agents.

## Assumptions

- Tower's existing recognition of dialogs is right; this work shows it and does not extend it.
- Claude Code replaces its input box with the prompt while it asks, and hides its cursor there. Tower's
  conversation view already relies on both to read that box.

## Solution Approaches

### Approach 1: Tower judges once, on read; the items travel with the decisions reads (recommended)

One server function returns a terminal's record. The served state, the notice pass and the reads all call
it. Items join the reads that already carry Tower-made requests. The landing page opens the session with
the component it already uses for the Machine Manager.

- **Pros:** cannot drift; nothing in the database. The only new memory is a screen's time and whether an
  ask is over, dropped with the cause or the terminal; hosts get items through a read they
  already make; no second application to load on a phone.
- **Cons:** an item appears at the next read rather than by push; the conversation view's requests must
  be told which workspace they are for when shown on the landing page.
- **Complexity:** medium. **Risk:** low to medium, since it touches the notice pass.

### Approach 2: Each page derives items from the served states

- **Pros:** no server change for three of the four causes.
- **Cons:** held messages are not in the served state, so that cause would need a second rule in the
  page; every page and host repeats the derivation; the notice stays separate. It fails SC8 by design.

### Approach 3: Tower stores Stuck items and pushes them

- **Pros:** items appear without a read; a history is possible.
- **Cons:** a stored copy of a live fact must be kept in step and can outlive it after a restart; it
  needs a background check of every terminal's screen.

### Opening the session: alternatives

- **The workspace's page in a frame:** loads a whole second application on a phone, and that page's
  single-session mode has no conversation view.
- **A link to the workspace's page:** today's behaviour, which the owner asked to replace.

### The counts: alternative

Adding stuck terminals into `attention.waiting` and `openDecisions` would update every reader at once,
but an existing host would then show a number larger than the items it lists. A separate optional field
avoids that.

## Open Questions

### Critical (Blocks Progress)

None.

### Important (Affects Design)

None open. Settled by the architect: the terminal opens first; "N asking" is the count the owner means;
Stuck has its own number.

### Nice-to-Know (Optimization)

- Should the VS Code panel's items open the agent's terminal in VS Code? The host action allows it later.

## Test Scenarios

### Functional

1. A stand-in agent draws the recorded account dialog: the item appears with the dialog's words and
   choices; the dialog is answered from the opened session; the item disappears.
2. A stand-in agent hides its input box with one message held: the item appears after the checks, names
   no key, and disappears when the box returns and the message is delivered.
3. A reported permission prompt gives an item. It goes when the prompt is approved and the command runs
   on for minutes, when it is refused, and when the next report comes. A prompt drawn late, or redrawn in
   pieces, keeps it.
4. An architect finishes its turn, and its idle reminder follows: no item, ever.
5. A builder's draft holds a message past the reporting time: one item, one notice, same words. The same
   on an architect: neither.
6. The front-door architect at a dialog: an item, and no notice.
7. A stopped builder with held messages: no item. One whose session ended without being stopped: an item
   with the resume command and no Open.
8. A builder at a gate and at a dialog: an item. At a gate only: none. A finished builder at a dialog:
   none. An exited one whose last screen was a dialog: none, or `messages-held` with messages.
9. A dialog opens while messages are held, then is answered: one item throughout, same `id`, its words
   and time following the cause that names it.
10. Two workspaces with one stuck terminal each: both on the landing page, one on each workspace's page;
   the filter narrows them.
11. A workspace with no decisions file: its item is on the landing page.
12. The same screen is redrawn: the age does not restart. First read long after it was drawn: its true age.
13. Open, resolve while open, go back; open while the session ends; reload while open.
14. The Machine Manager at a first-run screen: an item under "All" only, whose Open shows its pane. With
    messages merely held for it: none.

### Compatibility

15. A host with no `openSession`, a document with no `stuck`, and an unknown `cause` each render without
    error.
16. Through the path prefix, both views of a session opened from the landing page work.

### Non-functional

17. SC15, with many stand-in terminals. The memory holds nothing for a terminal that closed.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Changing the notice pass changes who is told, or when | Medium | High | Existing notice tests stay unmodified; SC8's test covers the shared decision |
| One machine-wide event (a login change) makes many items at once | Medium | Medium | They are in one group with a count; each is a separate terminal that needs a choice |
| A terminal opened on the landing page resizes the agent for other windows | Medium | Medium | The existing one-size-holder rule applies; a browser test checks it |
| The owner meant another count | Low | Medium | The reading is stated here and sent to the architect with the spec |
| An item flickers as a screen is redrawn | Low | Low | `no-input-box` needs repeated checks; the recognised screens are read from complete frames |
| An ask is taken for answered while its prompt is still up | Low | High | The proof in section 1: a complete frame, the cursor in the box, no dialog or panel footer, seen twice. A doubt keeps the item. SC14 tests it on real screens |
| Words for an unrecognised screen suggest a key | Low | High | Words come from the shared source changed in #2286; SC5 is tested on every cause |

## Where this meets work in flight

- **#2290** (a panel taken for the input box) corrects the reading this work relies on, and merges first.
- **#2295** (Responding beside Waiting) changes the same labels. This work adds Stuck to the words it
  introduces and merges after it, or with it.
- **#2296** (the Machine Manager is told of Attention changes) reads the function and the ids in section
  7. Nothing of it is built here.
- **#2299** (Track, a collapsed list at the bottom) touches the same page. Stuck is the first group,
  Tracking the last.

The pull request says how each of these stands when it is opened.

## References

- Issue #2294 (this work, with the owner's words and the prescribed design)
- Spec 2269 (requests: how a Tower-made item is drawn), Spec 2209 (the Attention view and its counts)
- Issues #2146, #2214, #2286 (recognised dialogs, no input box, and the rule on keys)
- Issue #1851 (an approved long command still reads "needs input")
- Spec 1313 (held messages and the stuck notice), Spec 1595 (served agent state)
- Specs 2136 and 2245 (the conversation view, and a session shown on the landing page)
- Spec 2202 (one terminal in two windows)
- `docs/workspace-views.md` (the shipped view and its host)
