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

Tower makes **one judgment per terminal**. It is either "not stuck" or one record with a cause, a time
and words. Nothing new is detected: the causes are the four rows above.

| Cause | Counts when | After how long |
|---|---|---|
| `asks` | The agent's served state is "needs input" because it reported an ask | At once |
| `screen` | Tower recognises a screen only a person answers | At once |
| `no-input-box` | Tower has found no input box while messages are held | 10 checks in a row, about 15 s |
| `messages-held` | Its oldest deliverable message has been held past the time Tower reports it, and the hold is one Tower words as STUCK | 3 minutes by default |

One terminal gives at most one item. When several causes hold, the first in this order names it:
`screen`, `no-input-box`, `asks`, `messages-held`. The number of held messages is said whichever names it.

What does **not** count, because Tower does not call it stuck today:

- an agent waiting at a porch gate, which has its own place already. Its state word is "Blocked", also
  when it has reported an ask. At a gate only `screen`, `no-input-box` and `messages-held` count, as the
  state word and the notice have it today;
- an agent whose process has exited, with no messages held;
- messages for a builder stopped on purpose, messages scheduled for later, and messages a person has
  chosen to hold for release;
- an architect, or the Machine Manager, with a draft on its line or with someone typing to it;
- a screen with no input box while no message is held. Tower does not check such a screen today, and this
  work does not start to.

A finished builder whose terminal is still open counts like any other: it is a terminal at a dialog.
Removing it with the normal cleanup removes its item.

Which terminals: every live architect and builder of a running workspace; a workspace shell, for
`messages-held` only, since Tower judges nothing else about a shell; and the Machine Manager. A stopped
workspace has none, as nothing of it is read.

### 2. One judgment, three readers

- **State word.** An agent is served "needs input" exactly when its record's cause is `asks`, `screen`
  or `no-input-box`. `messages-held` does not change the state word: the agent itself may be working or
  idle, and the item says what is stuck.
- **Notice.** A notice that says STUCK is sent only for a terminal whose record exists, and its wording
  comes from the same source as the item's. (The Machine Manager has no architect, so those who wrote to
  it are told instead, as today. That notice does not say STUCK and is unchanged.)
- **Item.** An item exists exactly when the record exists.

The item therefore covers a case the notice cannot: a stuck front-door architect.

### 3. The item

Each item shows, as plain text:

- **Which agent**: the workspace's name (on the landing page) and the agent's name.
- **Why**, in Tower's existing words, for example "waiting at a Claude Code dialog: it asks which
  account this session continues under".
- **Since when**, as an age. The time is when Tower first read this cause in this spell. A redraw of the
  same screen, or opening the terminal, does not restart it. After a Tower restart it counts from the
  screen's last output, because the memory is gone.
- **What to do there.** For a recognised screen: what its choices do and what Enter or Esc would do. For
  any other: what Tower knows, and to look at the terminal first. No key is named as safe, or suggested,
  on a screen Tower has not recognised (the rule of #2286).
- **Held messages**, as a number when there are any. Never their contents.
- **One control: Open.**

It has no ruling box, no dismiss and no other control. It appears and disappears by itself.

Items are in a **Stuck** group, oldest first, above every other group, because an agent is stopped until
someone acts. The group is absent when nothing is stuck. "Nothing needs your attention." shows only when
nothing is stuck either.

### 4. Where it appears

- **The landing page's Attention tab**: every running workspace's items, and the Machine Manager's. The
  workspace filter applies to them.
- **The landing page's Overview**: in its Attention block, before the decisions. The block keeps its
  limit of five lines and its "and N more". A line leads to the item, as the block's other lines do.
- **A workspace's own Attention tab**: that workspace's items.

A workspace without a decisions file has no Attention tab, as today. Its items are on the landing page,
and its Work tab's "Needs Attention" list names the agent as it does now.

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
terminal. This differs from the issue's wording; see Open Questions.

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
  Nothing replaces it. Each agent's own row in the Workspaces tree keeps its state word.
- **"N waiting on you" stays** on workspace rows and keeps its meaning: decisions and requests. It does
  not count Stuck items.
- **The Attention number includes Stuck items**: the tab on the landing page, the Overview block's
  heading, the panel's workspace menu, the workspace's Attention tab and its heading, and the VS Code
  Cockpit's Attention entry. Each number equals what its view lists as waiting.

### 7. Contracts

All additions are optional. An existing host or an older Tower works unchanged.

**A stuck terminal**, one wire shape declared with Tower's other wire types and exported to hosts:

| Field | Meaning |
|---|---|
| `id` | Stable while the terminal is stuck; unique within its list |
| `kind` | `architect`, `builder`, `shell` or `machine-manager` |
| `agent` | The name to show |
| `cause` | `asks`, `screen`, `no-input-box` or `messages-held`; an open set for readers |
| `since` | ISO 8601 time |
| `why` | Tower's words, plain text |
| `action` | What to do there, plain text |
| `heldMessages` | Number of deliverable messages waiting; 0 for none |
| `tabId` | Its tab on the workspace's page, or null |
| `terminalId` | Its live terminal, or null when it has none |
| `harness` | The harness Tower identifies, or null |

**Where it is carried:**

| Read | Addition |
|---|---|
| `GET …/api/decisions` (a workspace) | `document.stuck`, a list. The document's `version` covers it, so a change is seen |
| `GET /api/machine/decisions` | `stuck` on each workspace, also when it has no decisions file; `machineManagerStuck` on the report, a record or null |
| `GET …/api/overview` | `stuck`, a number |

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
- [ ] SC4. Each item disappears within 5 s of Tower's judgment ending, with no person editing or
      dismissing anything.
- [ ] SC5. The item names the workspace and agent, why, since when, and what to do; for a recognised
      screen it says what the choices do. No text for an unrecognised screen names a safe key.
- [ ] SC6. At phone width, one press on Open shows that session on the landing page, and a key typed
      there reaches that terminal. The workspace's page does the same through its own tab.
- [ ] SC7. Going back returns to the list with drafts and scroll position kept.
- [ ] SC8. State word, notice and item come from one function. A test drives every cause and every
      exclusion in section 1 through it and fails if: the served state is "needs input" without a
      record of the three state causes, or the reverse; a STUCK notice is sent without a record; an item
      exists without a record, or the reverse.
- [ ] SC9. "N asking" is gone from the Workspaces tab, its rows and the Overview. "N waiting on you" is
      unchanged by a stuck terminal.
- [ ] SC10. The Attention number equals the items, requests and stuck terminals the view lists as
      waiting, on every surface in section 6.
- [ ] SC11. An embedding host without the new field or action renders as before; type tests show both
      are optional.
- [ ] SC12. Nothing is written to any decisions file.
- [ ] SC13. Browser tests cover SC1, SC2, SC4, SC6, SC7 and SC9 on a scratch Tower, with phone-width
      screenshots first.

## Constraints

- No new detector, no new timer that reads screens, and no background work for stopped workspaces.
- The judgment reads only what Tower holds: screen copies in memory, reported states and the message
  store. It starts no process and makes no network call.
- The notice keeps its recipients, timing and once-per-episode rule.
- Tower never writes to a terminal because of this feature. Only the person does, in the open session.
- The shared view keeps doing no input or output of its own; everything goes through its host.
- Works behind Codev Cloud's path prefix and content policy.
- Tests never touch the live Tower, the live Machine Manager or a real decisions file, and use stand-in
  programs, not real agents.

## Assumptions

- Tower's existing recognition of dialogs is right; this work shows it and does not extend it.
- The landing page re-reads decisions every 2 s while Overview or Attention is shown. On its other tabs
  it will re-read every 15 s, so the Attention number stays current there. While the page is hidden it
  reads nothing, and it reads at once when shown.
- Reported asks live in Tower's memory. After a Tower restart an agent at a permission prompt has no
  item until it reports again or a message for it is held. The state word has the same limit today.

## Solution Approaches

### Approach 1: Tower judges once, on read; the items travel with the decisions reads (recommended)

One server function returns a terminal's record. The served state, the notice pass and the reads all call
it. Items join the reads that already carry Tower-made requests. The landing page opens the session with
the component it already uses for the Machine Manager.

- **Pros:** cannot drift; nothing stored, so nothing to clean up; hosts get items through a read they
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

- **Which view opens first for a Claude Code agent?** The issue says the conversation view where the
  harness has one. It also requires that one press lets the person act. The conversation view cannot
  answer a dialog, so opening it first takes two presses. Put to the architect with this spec. The spec
  is written for the terminal first, with the conversation one press away. The answer changes only which
  of the two shows first.

### Nice-to-Know (Optimization)

- Should the VS Code panel's items open the agent's terminal in VS Code? The host action allows it later.

## Test Scenarios

### Functional

1. A stand-in agent draws the recorded account dialog: the item appears with the dialog's words and
   choices; the dialog is answered from the opened session; the item disappears.
2. A stand-in agent hides its input box with one message held: the item appears after the checks, names
   no key, and disappears when the box returns and the message is delivered.
3. A reported permission prompt gives an item; the next report removes it.
4. A builder's draft holds a message past the reporting time: one item, one notice, same words. The same
   on an architect: neither.
5. The front-door architect at a dialog: an item, and no notice.
6. A stopped builder with held messages: no item. One whose session ended without being stopped: an item
   with the resume command and no Open.
7. A builder at a gate and at a dialog: an item. At a gate only: none.
8. Two causes at once: one item, named by the order in section 1.
9. Two workspaces with one stuck terminal each: both on the landing page, one on each workspace's page;
   the filter narrows them.
10. A workspace with no decisions file: its item is on the landing page.
11. The same screen is redrawn: the age does not restart.
12. Open, resolve while open, go back; open while the session ends; reload while open.
13. The Machine Manager at a first-run screen: an item whose Open shows its pane.

### Compatibility

14. A host with no `openSession`, a document with no `stuck`, and an unknown `cause` each render without
    error.
15. Through the path prefix, both views of a session opened from the landing page work.

### Non-functional

16. A read with many live terminals starts no process and makes one query of the message store.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Changing the notice pass changes who is told, or when | Medium | High | Existing notice tests stay unmodified; SC8's test covers the shared decision |
| One machine-wide event (a login change) makes many items at once | Medium | Medium | They are in one group with a count; each is a separate terminal that needs a choice |
| A terminal opened on the landing page resizes the agent for other windows | Medium | Medium | The existing one-size-holder rule applies; a browser test checks it |
| The owner meant another count | Low | Medium | The reading is stated here and sent to the architect with the spec |
| An item flickers as a screen is redrawn | Low | Low | `no-input-box` needs repeated checks; the recognised screens are read from complete frames |
| Words for an unrecognised screen suggest a key | Low | High | Words come from the shared source changed in #2286; SC5 is tested on every cause |

## References

- Issue #2294 (this work, with the owner's words and the prescribed design)
- Spec 2269 (requests: how a Tower-made item is drawn), Spec 2209 (the Attention view and its counts)
- Issues #2146, #2214, #2286 (recognised dialogs, no input box, and the rule on keys)
- Spec 1313 (held messages and the stuck notice), Spec 1595 (served agent state)
- Specs 2136 and 2245 (the conversation view, and a session shown on the landing page)
- Spec 2202 (one terminal in two windows)
- `docs/workspace-views.md` (the shipped view and its host)
