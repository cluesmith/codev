# Specification: Machine Manager: told of every Attention change, and able to notify the person by its own rules

## Problem Statement

The person learns that something needs them only by looking at the Attention page. A decision, an
answered request or a stuck terminal waits until they next look.

The Machine Manager is the agent that could decide what is worth interrupting them for, but nothing
tells it what changes on the Attention page, and it has no way to reach the person outside its own
terminal.

The owner asked for three things:

1. Tower tells the Machine Manager about every change on the Attention tab, across all workspaces.
2. The Machine Manager can notify the person.
3. The Machine Manager decides what triggers a notification, from what the person told it in plain
   words ("notify me whenever any attention request or stuck comes in").

For the second, the owner has chosen the first channel: "For now use web browser tab notifications."
A Tower page open in a browser on a computer shows the notification. **This version does not reach a
phone in a pocket.** On a phone, the page shows what waited when it is opened. The main phone browsers show
no notification from an open tab, and a phone stops a page it is not showing. "For now" means the command,
the rules and the record do not depend on the channel, so one that reaches a phone can be added later.

Who is affected: the person who owns the machine; the Machine Manager; anyone who installs Codev and
runs a Machine Manager.

## Current State

- **The Attention tab** of the Tower page lists, for every running workspace, the open items of its
  decisions file and the person's open requests to its `main` architect (Specs 2209, 2269). Stuck
  terminals are being added (#2294). The page reads this list every 2 seconds while it is shown. With
  no page open, nothing reads it.
- **Nothing notices a change.** Items live in a file the architects edit. Tower keeps each file's parse
  until the file changes, but compares nothing between reads. Single events are announced to one
  architect each: a ruling to `main`, a question to the item's architect.
- **The Machine Manager is never told.** `afx machine attention`, which it can run, prints the items but
  not the person's requests. It belongs to no workspace, and receives messages at `manager` through the
  inbox and its render gate, as every agent does.
- **The Tower page already shows browser notifications, and in the wrong way for this.** It asks for
  permission as soon as it loads (Spec 0081). Where that was granted, every open tab shows every event
  Tower broadcasts (a builder spawned, a held message, a cron result), each tab its own copy, closed
  after 5 seconds, with nothing behind a press. No one decides what is worth showing.
- **The Machine Manager has a place for notes**, its own directory, which survives a restart, an upgrade
  and a new conversation. Nothing tells it to keep the person's wishes there.

## Desired State

### In one paragraph

The person presses **Turn on notifications** once on the Tower page, and tells the Machine Manager once:
"notify me whenever any attention request or stuck comes in." It writes the rule down and reads it back.
Later the architect of the `shop` workspace answers a request the person had sent. Within about 20 seconds
Tower sends the Machine Manager one message naming what changed, with the person's rules quoted under it.
The Machine Manager runs `afx notify`. The Tower page, open in a tab behind the person's other work, shows
"shop: your request about the nightly failure is answered". Pressing it brings that tab forward with the
request open. Had no page been open, the notification would have waited, and shown when one opened.

### Part 1: Tower tells the Machine Manager

**What counts as a change.** Each running workspace's Attention list is compared with what it held
before:

| On the tab | Changes told |
|---|---|
| An item (decision, task, information, operational) | filed; its text edited; a question asked on it; a question answered; ruled, with the word; closed (it left the open list) |
| A request | sent; answered; the person replied; tracked, and no longer tracked (both need #2299); ended |
| A Stuck item (needs #2294) | appeared, with its cause; cleared. One that cleared and came back between two comparisons is told by its newer start time |
| A workspace's decisions file | cannot be read, with the reason; can be read again |

**Tracked requests.** Track, beside Done on a request, is #2299's. The owner: "Tracked also means that the
machine manager should track it." So every line about a request that is tracked carries the word
"tracked", whatever happened to it, and the Machine Manager knows which changes it is following. A tracked
request moves to the page's Tracking list; that is told as tracked, never as ended, and the request is
still compared, can still be named to `afx notify`, and still opens from a notification. What else the
Machine Manager does to follow one is #2299's role text.

**Pressing Track is itself the person's word that they want to hear what happens next on that request**, so
a change to it calls for a notification with no rule written. This is the architect's reading of the
owner's words: "a track button as well that notifies the machine manager that I want to keep an eye on what
happens next". Judgment still applies: one notification for what matters, such as an answer, not one for
each small change, and none for the person's own presses and replies. It stops when they press Done.

Three things are not told. A workspace stopping or starting moves its items off and onto the page
without changing them: while it is stopped nothing of it is read, and when it runs again its list is
compared with the last one. Another Tower's items are not included. And the Machine Manager's own Stuck
item is not told to it, since the message could arrive only once it is no longer stuck.

**How changes are noticed.** Tower compares the lists itself, whether or not a page is open: items and
requests every 5 seconds, Stuck items every 15. A decisions file is compared once it has been the same in
two reads in a row, so a file caught half-written is not taken for items closing and opening. What was last
compared, and every change not yet told, are kept in Tower's database. A Tower restart loses neither, and
the first comparison after it finds what is different from before.

**What it may cost.** This is work Tower does not do today with no page open. A comparison that finds
nothing starts no process, makes no network call, and reads no file whose date and size are unchanged.
Stuck items come from what Tower already holds in memory. Together, with 20 workspaces and 40 terminals,
it takes under 1% of one processor core.

**The limits of comparing.** It finds differences, not history. Something filed and removed between two
comparisons is not seen: within about 10 seconds while Tower runs, or at any time while Tower is down.
An item edited three times while Tower was down is told as edited, once. And a file that is being saved
again and again is told once the saving pauses for about 5 seconds.

**What the Machine Manager receives.** One message through the inbox and render gate, like any other,
from the sender `af-attention`. Nothing is written to its terminal directly.

```
ATTENTION: 3 changes on the Attention page

1. [7c1e90ab] shop · stuck since 14:02 · builder spir-44 · appeared: at a dialog that needs a person's choice
2. [3f9a2c1b] shop · request · tracked · answered by main, waits on the person: "Look into the nightly failure"
3. [d04b7712] books · decision main-120 · filed, then ruled `approve`: "Which cover to print"

Waiting on the person now: 4.

The person's notification rules (notification-rules.md):
> Notify me whenever any attention request or stuck comes in.   (2026-12-14)

If a change above matches a rule, run: afx notify --item <its code in brackets> "<one line for the person>"
Line 2 is tracked: the person asked to be told what happens next on it. That needs no rule; use judgment.
Otherwise send none.
```

- One line for each item, with what happened to it in the order it happened: the latest five, and how many
  came before them.
- The code in brackets names the item for `afx notify`. Tower makes it, so it is safe in a command whatever
  the item's own id holds.
- The line on tracked requests is there only when one is named above.
- Lines are in three groups: Stuck items, then what waits on the person, then the rest. Within a group,
  the item whose latest change is oldest comes first.
- Titles are the item's own, or the first line of a request, on one line, control characters removed,
  cut at 120 characters. A whole line is cut at 600 bytes, its code and workspace never.
- A message stops at 50 items or 40 KB, whichever comes first, under the inbox's own limit of 48 KB. One
  line always fits. When some are left over, the last line says how many, and they are told in the next
  message, not dropped.
- The rules part, by what the file holds:

| `notification-rules.md` | The message says |
|---|---|
| Has text | The text, whole up to 4 KB; past that the first 4 KB and the file's name |
| Missing or empty | "The person has given no notification rule, so none of this calls for a notification." With a tracked request named above: "The person has given no notification rule, so only the tracked requests here can call for one." |
| Cannot be read | "The person's rules could not be read: <reason>. Tell the person; do not assume there are none." |

**A burst does not bury it.** Changes are gathered for 5 seconds before a message, and the next message
follows no sooner than 60 seconds after the last one was delivered. So with the Machine Manager listening,
a change is in its inbox within about 20 seconds (30 for a Stuck item) when none was sent in the last
minute, and within about 80 (90) when one was. When more has changed than one message holds, each further
50 items take another minute.

**One message waits, never a queue.** While a message is held (the Machine Manager is stopped, starting,
signed out, at a dialog, or someone is typing at its prompt), later changes do not add a second one. The
held message is replaced by one that carries everything not yet told. So when it is listening again, the
Machine Manager gets one message, up to date. A change counts as told only when the message naming it was
delivered, or when the person dismissed that message from the inbox. A busy Machine Manager needs nothing
special: the inbox delivers to its prompt, and it reads the message after its current turn.

**The Machine Manager can look for itself.** `afx machine attention` on this Tower, with or without
`--workspace`, also prints the open requests (tracked ones marked so), the Stuck items and each item's
code. A read of another Tower is unchanged.

**Turning it off.** `machineManager.attentionChanges: false` in `~/.codev/config.json` stops the
messages, for a person who does not want the Machine Manager to spend a turn on each. The default is on.

### Part 2: the notification

**The command**, which names no channel:

```
afx notify [<text>] [--item <code>] [--file <path>] [--json]
afx notify --status [--json]
```

- The text is one line of at most 300 characters. Line breaks become spaces and control characters are
  removed. It comes from the argument or from `--file`, never both. `--file` keeps another agent's words
  out of a shell command.
- `--item` names an item by the code the messages print. Pressing the notification then opens that item, and
  its title names the workspace and the item. With no text, Tower uses the item's own title. An item no
  longer on the page is refused, since the person has dealt with it.
- With neither a text nor an item it is refused.
- Tower records the notification, offers it to the open pages, and waits up to 5 seconds for one to say
  it was shown. Then the command says one of:
  - `Shown on: Chrome on Mac.` (With "in the page only" after a browser that showed it there.)
  - `Waiting: no open Tower page has shown it. It shows when one opens, for up to 24 hours.`
  - `Waiting, and no browser has notifications on. It shows inside the Tower page when that is opened. To
    turn them on: the Attention tab of the Tower page, "Turn on notifications in this browser".`
- All three exit 0. A refusal exits 1 with its reason. "Shown" means the browser reported it shown. A
  computer set to Do Not Disturb may still keep it quiet, and Tower cannot know that.
- `--status` prints the browsers with notifications on and when each was last seen, the last 20
  notifications with what became of each, and how many more may be sent now.

**Who may run it.** The Machine Manager, and the person from a plain shell. Architects and builders are
refused: "Notifications are the Machine Manager's. Put what the person must see on the Attention page;
the Machine Manager is told of it." So the person has one place to say what may interrupt them. The
check reads the terminal's identity, as `afx whoami` does. It guards against habit, not against a hostile
agent: every agent on the machine holds the same local key. The limit and the record apply to every
sender.

**The limit.** Judgment is the Machine Manager's, in its role text. Below it is a hard floor against a
loop: at most 10 notifications in any 10 minutes and 100 in any 24 hours. Every recorded notification
counts, shown or waiting, whoever sent it, Tower's own included. A refused one does not. The count and
the new row are one database transaction, so two at once cannot pass it and a restart does not reset it.
Past it the command is refused, saying when the next may be sent and that several changes fit in one
notification. Tower's own notification (Part 3), when the limit refuses it, is tried again until it is
sent, for as long as the Machine Manager is not listening.

**The record.** Each notification is a row: when, who sent it, the item, the words; and for each browser
whether it was shown, pressed or closed. Kept 30 days, read with `afx notify --status`. Tower's log gets
a line without the words.

#### Turning it on

The Tower page stops asking for permission when it loads. It asks only when the person presses the
button. The Attention tab gets one line at its foot:

| This browser | The line |
|---|---|
| Can notify, off | **Turn on notifications in this browser** (a button) |
| On | "Notifications show in this browser while this page is open in a tab." and **Turn off** |
| Refused earlier | "This browser blocks notifications for this page. Its site settings can allow them." |
| Cannot show a notification from a page, as most phone browsers cannot (the page tries it; it does not go by the browser's name) | "This browser cannot show notifications from a page. What you missed shows here when you open it." |
| Not https, and not this computer | "Browsers allow notifications only on https, or on the computer Tower runs on." |

When notifications are on, the line also says what stands in the way, if anything does:

| The Machine Manager | Added to the line |
|---|---|
| Stopped, failed, not signed in or not ready | "The Machine Manager is not listening now, so it is not choosing any." |
| Off | "The Machine Manager is off on this Tower, so none are sent." |
| Running, with `attentionChanges` false | "The Machine Manager is not told of changes (attentionChanges is off in this Tower's configuration)." |

The line belongs to the Tower page. The Attention views are shared with the workspace dashboard, the Codev
IDE and other sites that embed them, and none of those shows it.

Pressing the button asks the browser's permission. Once it is given, the page shows a first notification,
"Notifications are on", and says beside the button: "You should have just seen one. If not, this
computer's settings hide this browser's notifications." Permission given in the past, when the page asked
on loading, does not turn it on: the person presses once.

#### What it reaches

| Where the Tower page is open | Shows a notification? |
|---|---|
| Chrome, Edge, Firefox or Safari on a computer, in any tab, behind other windows or minimised | Yes |
| The same, with the computer asleep, the browser closed, or the tab put to sleep by the browser to save power or memory | Not then. It waits, and shows when the page runs again |
| A private window | Not in Chrome. Others may differ |
| An Android phone or tablet | Not in Chrome, Opera or Samsung's browser: they refuse a notification made by a page. Firefox is listed as able to, but do not count on it: a phone stops a page it is not showing. The page shows what waited when opened |
| An iPhone or iPad | No. Safari there offers a tab no notifications. The page shows what waited when opened |
| A workspace's dashboard, the Codev IDE, or another site that embeds the Attention views | No. A dashboard stops listening to Tower while it is hidden, so it could not be relied on. Only the Tower page shows them |

#### When, and in which tab

- **Once in each browser, not once in each tab.** Every open tab hears of a notification and asks Tower
  for it under one id that the browser's tabs share. Tower gives it to the first and answers the rest
  "taken". The check is one database insert that cannot succeed twice.
- **Each browser gets its own**, because Tower cannot know which computer the person is at. A browser
  left open at home must not swallow what the laptop should show.
- **It waits for a browser until** it has been shown there, or the person pressed it in any browser, or
  its item has closed or cleared, or 24 hours have passed. An item whose workspace has only stopped has not
  closed, so it still waits. A page asks for what waits when it loads, when its connection to Tower
  returns, and when it is looked at again.
- **More than three waiting together show as one**: "5 notifications while this page was closed."
  Pressing it opens the Attention tab.
- **Where the browser cannot notify, or notifications are off**, the page shows what waited in one message
  of its own, at the corner where its messages already appear: the latest three, a line each, then "and 4
  more". Pressing a line opens its item. It stays until closed. So on a phone nothing is lost; it is only
  late. Reading what waits this way never turns notifications on.
- **It stays** until pressed or closed, as far as the browser and the computer allow. The page does not
  close it.
- **A later notification about the same item replaces the earlier one** in that browser.

#### Pressing it

The tab that showed it comes forward, on the Attention tab, with the item open and in view. At phone
width, where one pane shows at a time, that pane is chosen too. If the item has gone meanwhile, the tab
says "main-120 is no longer open." If its workspace has stopped, the tab says "shop is not running." With
no item, the press brings the page forward. It has no buttons: the word is given on the page. A
notification whose tab has since been closed may do nothing when pressed, since the page that would answer
is gone. The item is still on the Attention page.

#### What stops: a change to behaviour that shipped

Since Spec 0081 the Tower page has asked for permission on loading, and where it was granted every open tab
has shown every Tower event as a browser notification. **Both stop.** Otherwise they would show beside the
Machine Manager's, once from each tab, and the person's rule would not govern them.

| What showed as a browser notification | What a person who relied on it has now |
|---|---|
| A message held too long; a terminal whose input box Tower cannot find | A Stuck item (#2294), and a notification when their rule asks for it |
| The Machine Manager is not ready | Tower's own notification once a change has waited 15 minutes, if the owner keeps it (Open Questions) |
| A builder started; the architects or a project's configuration changed; a message delivered but not confirmed on screen; whatever a script sends to `POST /api/notify` | No browser notification. The message inside the page |

**What is kept**: every one of these still shows as the short message inside an open page, exactly as now,
and `POST /api/notify` itself is unchanged. No browser notification of the old kind is kept.

### Part 3: the Machine Manager decides

**The rule lives in the Machine Manager's directory**, in `notification-rules.md`: the person's own
words, one rule to a line, each with its date. It is the one copy. It survives a restart, an upgrade and
a new conversation because it is a file, and it reaches every conversation because Tower quotes it in
each message of changes. Tower does not interpret it.

**The person sees and changes it by talking.** The role text tells the Machine Manager:

- When the person says what to notify them about, or to stop, write it in the file in their words, then
  read the whole list back.
- When they ask what the rules are, read the file; do not answer from memory.
- On a message of changes, weigh each change against the rules. A match gets one notification, and
  several matches at once fit in one. With no match, send none and say nothing.
- A tracked request is one the person asked to be told about, so it needs no rule. Notify them of what
  matters on it, such as an answer or that the work is finished, and not of each small change or of what they
  did themselves. Stop when it is no longer tracked.
- Write for someone glancing up: what it is, which workspace, what is wanted. Never a password, a key or
  anything private.
- It acts only when a message arrives. If the person asks for something it cannot keep, such as "every
  morning at 8", say so rather than write it down.
- Say where it reaches: a Tower page open in a browser on a computer, not a phone. If no browser has
  notifications on, say where to turn them on.
- A notification that is "waiting" is recorded. Do not send it again.

A rule about one workspace or a time of day ("only codev", "not at night") needs nothing more: it is
words, and each change names its workspace.

**When the Machine Manager itself is not listening.** With it stopped or at a dialog, no rule is applied,
and the person would take silence for "nothing happened". So when a change has waited untold for 15
minutes, and a rule exists, or the rules cannot be read, or the change is to a tracked request, Tower
sends one notification of its own: "The Machine Manager is not listening, so you are not being notified of
changes. Open this page to see why." Once, until a message is delivered again. It is the only one the
Machine Manager does not decide, and it is a choice for the owner (Open Questions). With the Machine
Manager off, or `attentionChanges` false, nothing is compared, so nothing waits and this is never sent:
the person turned it off.

### Edges

| Situation | What happens |
|---|---|
| The Machine Manager is stopped, failed, signed out or at a dialog | One message is held and kept up to date; it is delivered when its prompt is clear |
| The Machine Manager's state is off, or `attentionChanges` is false | Nothing is compared or sent. When on again, the first comparison tells what differs from the last one. It goes by the state, not by `machineManager.enabled`: a person can start it by hand with that set to false, and it is then told |
| First comparison of a workspace ever (a new one, or the first run of this version) | One line for the workspace ("12 open, 3 wait on the person"), not one per item |
| Tower restarts | Untold changes, the last comparison, the limit, the record and what waits all survive. Comparing starts once Tower has found its running workspaces again |
| A question asked and answered between two comparisons | Both told, on one line |
| Track is pressed | #2299 sends the Machine Manager a line of its own at once, and the next message of changes names it too. It is told twice; the second changes nothing, since the request is already on its list. With `attentionChanges` false, #2299's line still arrives |
| Done is pressed on a tracked request | One line: "ended, no longer tracked" |
| A workspace is renamed, or shares its directory name with another | Nothing changes: codes and stored rows go by its path. Its name is for reading, looked up when a message is written, and is its path when it has no name |
| A workspace is removed (`afx workspace remove`) | Its comparison and untold changes go with its other records. This is the one case where an untold change is dropped: the person removed what it was about |
| A message is delivered at the instant it is being replaced | Its changes may be told twice; none is lost |
| A tab is given a notification and dies before showing it | After 30 seconds without a report it is offered again. It may then show twice; it is not lost |
| The browser fails to show it | Recorded as failed with the browser's reason; the page shows it as its own message instead |
| The same computer opens the page at two addresses (through Codev Cloud, and locally) | The browser keeps them apart, so they count as two browsers, and with both on it shows twice. Turning one off stops that |
| The browser's stored data is cleared, or permission is withdrawn | That browser is off; the line says so. One not seen for 30 days leaves the list |
| Two notifications at once | Two rows, each offered; the limit holds across both |
| Tower is unreachable from the page | Nothing shows; what waits shows when the connection returns |
| A page from before the upgrade is still open | It shows the event as one of its ordinary messages, "The Machine Manager has a notification: reload this page". The notification itself waits |
| `afx` is newer than the running Tower | "This Tower is older: …", as other commands say |
| The Machine Manager was started by an older Codev | It lacks the new role text until `afx manager restart`, but each message carries the rules and the command |

### Contracts

**Message sender**: `af-attention`, reserved in codev-types beside the Attention tab's sender. Its mail
carries a supersede key, so replacing a held one is the inbox's own atomic operation.

**Item codes**: the first 8 hex digits of a SHA-256 over the workspace's canonical path and the item's id
(the decisions file's, `request.<8 hex>`, or #2294's `stuck.<kind>.<agent>`). So a code is the same in every
message, after a rename and after a restart, and it is one plain word to any shell, though nothing limits
what an id in a decisions file may hold. A code that matches two open items is refused, naming both. The
Machine Manager's own Stuck item has no workspace and is not told, so it has none.

**Tables** (one migration, the next free number in merge order; also in the base schema):

| Table | Holds |
|---|---|
| `attention_seen` | Each item last compared: workspace, id, kind, a digest of its state, a Stuck item's start |
| `attention_changes` | Each change: when, workspace, id, kind, what happened, title, and the inbox message naming it. A told one is deleted after 30 days; an untold one only with its workspace |
| `notifications` | id, when, sender (`manager`, `person`, `tower`), workspace and item (or neither), title, words |
| `notification_targets` | Each browser with notifications on: its id, its name ("Chrome on Mac"), the channel (`browser-tab`), when added, when last seen |
| `notification_shows` | One row for each notification and browser: the channel, `taken`, `shown`, `failed`, `pressed` or `closed`, and when. Unique on the pair |

The channel is a column of the last two tables and of the answers, and nowhere in the command. A later
channel adds a value there, not a new command. `notification_targets` holds only browsers with
notifications on. One that is off, or cannot notify, has rows in `notification_shows` alone, with the
channel `page`. A browser's id is a random value. With the local key it reads that browser's waiting
notifications and marks them taken, which every holder of the key can already do, so it is not logged.

**Routes** (behind the local key, like every other; refusals are `{ ok: false, code, message }`):

| Route | Body | Answer |
|---|---|---|
| `POST /api/notifications` | `{ text?, item?, from: 'manager' \| 'person' }` | `{ ok: true, id, state: 'shown' \| 'waiting', shown: [{ name, channel }], targets: <how many have notifications on> }`. Refused through Codev Cloud's tunnel: only `afx` on the machine sends |
| `GET /api/notifications` | none | `{ targets: [{ name, channel, addedAt, lastSeenAt }], recent: [...], remaining: { tenMinutes, day } }` |
| `PUT /api/notifications/targets/<browser id>` | `{ on: boolean, name }` | `{ ok: true, on }`. The only route that turns a browser on or off |
| `POST /api/notifications/take` | `{ browser, name, as: 'browser-tab' \| 'page' }` | `{ notifications: [{ id, title, text, workspace, item, at }], manager: 'listening' \| 'not-listening' \| 'off' \| 'not-told' }`: everything waiting for that browser, now taken by this tab. Any browser id is served; one that is not on is refused `browser-tab` |
| `POST /api/notifications/<id>/report` | `{ browser, state: 'shown' \| 'failed' \| 'pressed' \| 'closed', reason? }` | `{ ok: true }` |

`POST /api/notify` is taken: it broadcasts an event to the open pages, and stays as it is.

Refusal codes: `invalid` (400), `not-allowed` (403), `target-off` (409), `item-not-open` (409),
`item-ambiguous` (409), `rate-limited` (429).

**The event**: `notification-waiting` on Tower's existing event stream. It carries no words of the
notification. The page opens no second stream.

**The page's address for an item**: `./?workspace=<encoded path>&item=<id>`, the path encoded as workspace
links already encode it. The page removes it from its address once used.

**Configuration**: `machineManager.attentionChanges` (true or false, default true), machine config only,
checked like its neighbours.

**Codev Cloud**: nothing is needed from it. The person opens the Tower page through it as today, in a tab
of its own, and the page does the rest. If its own Attention page should show these notifications too,
that is a later piece of work on its side, using `take` and `report` above.

**Documents**: the Machine Manager's role, the `afx` skill in every copy that ships, the command
reference, and `arch.md`.

## Success Criteria

- [ ] **End to end**: with the Tower page in a background tab of a desktop browser and notifications on,
      the person says the rule once to the Machine Manager; a request is answered in a workspace; a
      notification shows; pressing it opens that request. Shown running before the merge.
- [ ] The same with no page open: the notification waits, and shows once when the page is opened.
- [ ] The same at phone width in a browser that cannot notify: the page's own message shows on opening,
      and pressing it opens the request.
- [ ] Each change in Part 1's table, made on a trial Tower with no page open, is in the Machine Manager's
      inbox within 30 seconds (40 for a Stuck item) when none was sent in the last minute.
- [ ] 100 changes to 40 items within a minute give at most 3 messages, and every item is named in them.
      With 70 items changed at once, the first message names 50 and the next names the other 20. No message
      passes 40 KB, also with 70 items at the longest line and 4 KB of rules.
- [ ] With #2299 merged: tracking a request and pressing Done on a tracked one are told; every line about a
      tracked request says "tracked", and no other line does; tracking one is never told as ended.
- [ ] With #2299 merged and no rule written: a message naming a tracked request says the person asked to be
      told about it, and one naming none says nothing calls for a notification. After Done, no message says
      so of that request.
- [ ] With the Machine Manager stopped, 20 changes over several minutes leave exactly one held message;
      once it runs, it receives that one message naming every changed item.
- [ ] What is different after Tower was down is told once when it starts.
- [ ] Nothing in this feature writes to a terminal except through the inbox and its gate.
- [ ] A workspace stopping and starting again, with no item changed, tells nothing.
- [ ] The message quotes the rules as they are when it is written, and tells no rules from rules that
      cannot be read.
- [ ] A new Machine Manager conversation applies a rule given in an earlier one, with nothing said to it.
- [ ] `afx machine attention` prints open requests, Stuck items and codes, also with `--workspace`.
- [ ] An item whose id holds a colon, a space, a quote or `$( )` can be notified about by its code, and a code
      still works after its workspace is renamed.
- [ ] `afx notify` says so when no browser has notifications on.
- [ ] A comparison that finds nothing stays inside the cost in Part 1, measured and written in the review.
- [ ] A Machine Manager started by hand with `machineManager.enabled: false` is told of changes.
- [ ] `afx notify` is refused in an architect's and a builder's terminal, for an item that has gone, and
      with neither text nor item.
- [ ] The 11th notification in 10 minutes is refused, also when Tower restarted in between, and when two
      are sent at once.
- [ ] Three tabs of one browser show a notification once between them. Two browsers show it once each.
      After a press in one, a browser opened later does not show it.
- [ ] The page asks for permission on the press and never on loading, also in a browser that has never
      been asked.
- [ ] With permission granted, Tower's other events show no browser notification, and their messages in
      the page are unchanged. `POST /api/notify` answers as before.
- [ ] A workspace dashboard and the Codev IDE show neither the line nor the corner message.
- [ ] The page works under Codev Cloud's `/t/<tower>/` address: the press and every request stay under it.
- [ ] With a change untold for 15 minutes and a rule present, one notification says the Machine Manager is
      not listening, and no second follows until a message has been delivered. (If the owner keeps it.)
- [ ] Browser tests cover each state of the page's line, with screenshots at phone width first. The
      dashboard browser suite has passed on the branch before the `pr` gate, with the run named in the PR.

## Constraints

- **The owner's decision on the channel**, 14 December 2026: "For now use web browser tab notifications."
  So: the browser's own notifications from an open Tower page; permission asked on the person's press,
  never on loading; no push service, no change to Codev Cloud, no new outside service. The command's
  interface does not depend on the channel. Only this channel is built.
- **The issue's requirements**: messages through the inbox and its gate, never a direct write; a change is
  not lost because the manager was not listening; no secret in a command line, a log or the database; the
  rule lives with the Machine Manager, not in a settings page. The issue has no Baked Decisions section.
- **Stuck items are #2294's.** This work reads its one judgment and adds no detector. Agreed with its
  builder: one read of every running workspace's Stuck items that needs no page; the ids above, the
  `stuck.` prefix reserved as `request.` is; the cause, what to do there, and since when. The owner's rule
  names stuck, so the plan is to ship with it, built last, once #2294 has merged. Everything else works
  without it: if #2294 slips, leaving the Stuck rows for a later PR is the architect's decision.
- **Track is #2299's.** This work reads its mark and adds no control and no list. Everything here works
  without it: until it merges, no request is tracked and no line says so.
- **What waits on the person** is the one count every Attention surface uses, as #2295 leaves it: an
  unanswered request does not wait on them.
- **Only running workspaces are read.** An unchanged decisions file costs a look at its date and size.
- **Least UI**: one line on the Attention tab, and one message at the corner only where a browser cannot
  notify and something waited. No panel, no settings page.
- **Testing** (the architect's): never the live Tower, its database, the live Machine Manager or the real
  decisions file. A trial Tower has `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder,
  its own port and no IDE. No real Claude, Codex or agy as a test subject, so the Machine Manager in tests
  is a script. No downloads. Heavy runs only when the machine's load allows. Nothing is left running.
- **Public text** carries no machine names, paths, session ids, load figures, other workspaces' item ids,
  or anything about how Codev Cloud works inside.
- **Two trees**: what ships to adopters changes in `codev-skeleton/`, and in `codev/` where a copy exists.

## Assumptions

- #2294 merges with the read and the ids agreed above.
- The Machine Manager's harness lets it run `afx` without asking each time, as it does today for its other
  commands. If it asks, it stops at that dialog and no notification goes out; Tower's own one covers that
  silence.
- The person keeps the Tower page open in a tab on the computer they work at. Where they do not, they
  learn of things when they open it, as today.

## Solution Approaches

### Approach 1: Learn of changes by comparing the list (recommended)

Tower compares each running workspace's Attention list with the last one, on a timer.

- For: every lasting change is caught however it was made, including an architect editing the file by
  hand. One place decides what a change is. It reuses the parse the page already uses.
- Against: up to 10 seconds of delay, and something that comes and goes between two comparisons is not
  seen.
- Complexity: medium. Risk: low.

### Approach 2: Learn of changes at each writer

Each route that rules, asks, answers, sends or ends announces it.

- For: immediate and exact for what goes through Tower.
- Against: items are filed and closed by editing a file, which passes no route, so the file would have to
  be compared anyway: two mechanisms that can disagree.

### The channel

Decided by the owner: the first row. The others are recorded for when "for now" ends.

| Channel | Reaches a phone away from the page | What it needs |
|---|---|---|
| **Notifications from an open Tower page tab (chosen)** | No | One press in each browser; the page open |
| Browser push (Web Push) from Tower | Yes: Android in the browser; iPhone once the page is on the Home Screen | A worker file on the page; keys kept by Tower; Tower sending encrypted messages to the push service of the phone's browser maker, which is a new outside service |
| Browser push or email sent by Codev Cloud | Yes | Work in Codev Cloud; the words pass through it |
| A push app with its own service (ntfy, Pushover, Telegram, Slack) | Yes | That service's app and account, its token kept by Tower; the words are readable there |
| The Claude app, through Claude Code's own push | Yes | Claude Code as the harness with Remote Control on; it opens the conversation, not the item |

### Showing it once: Tower decides, or the tabs agree

| Option | Why (not) |
|---|---|
| **Tower gives it to the first tab that asks, per browser (recommended)** | One insert decides it. The same row is the record, and what makes a waiting one wait |
| The tabs of a browser elect one among themselves | Nothing remembers what was shown when no tab is open |
| Once across all browsers | A browser left open elsewhere takes it, and the person never sees it |

### Where the rule lives

| Option | Why (not) |
|---|---|
| **A file in the Machine Manager's directory, quoted by Tower in each message (recommended)** | Survives everything, readable by the person, and no conversation can have forgotten it |
| The same file, read by the Machine Manager when it starts | A long or compacted conversation forgets it, silently |
| Tower's database, through a command | A settings page by another name |
| Tower matches rules itself | Plain words would have to become a rule language |

## Open Questions

**Critical**: none.

**Important** (the owner's; approving the spec takes the recommendation, and it can be changed at the
gate):

1. **May Tower send one notification of its own when the Machine Manager is not listening?**
   Recommended: yes. Without it, silence can mean "nothing happened" or "nobody is watching".

**For the owner to know** (no answer needed):

- **This version does not reach a phone.** On a phone, the page shows what waited when it is opened.
- **A behaviour that shipped stops**: the Tower page no longer asks for permission on loading, and Tower's
  other events no longer show as browser notifications. "What stops" lists them and what is kept.
- **Tracking a request is enough to be notified about it** (with #2299), with no rule to write. This is the
  architect's reading of the owner's words; the owner can say otherwise.

**Nice to know**:

- Which channel reaches a phone, when "for now" ends. The table above is the starting point.

## Test Scenarios

Functional:

1. The headline path on a trial Tower with a scripted Machine Manager: rule in the file, request answered,
   message delivered, `afx notify`, notification shown in a background tab, press, item open.
2. Each change in Part 1's table, alone; two changes to one item; one item changed 30 times; a ruling typed
   into the file by hand; a Stuck item that cleared and came back between two comparisons.
3. A burst; 70 items at once; a held message replaced; a delivery racing a replacement; Tower restarted
   with changes untold; changes made while it was down.
4. A request tracked, answered while tracked, tracked again, ended; a notification about a tracked one, pressed.
   Workspace stopped, started, removed; a decisions file made unreadable and readable; a file caught
   half-written.
5. First run on a machine with items already open.
6. `attentionChanges: false`, then true; the Machine Manager off, then on.
7. `afx notify` from each kind of terminal; with a text, an item, both, neither, a file; an item that has
   gone; a code that matches nothing, or two items; no browser on; text with quotes, backticks and `$( )`;
   text too long.
8. The limit at its edge, across a restart, and with two at once; Tower's own notification refused by it,
   then sent.
9. One tab; three tabs; two browsers; no tab, then one; a tab that dies holding one; the connection lost and
   returned; five waiting; one pressed elsewhere; one older than 24 hours; one whose item has gone; one whose
   workspace has stopped; a browser that is off, which stays off after showing what waited.
10. Every state of the page's line; permission given, refused, withdrawn; a browser granted long ago; a
    browser without notifications; a page not on https.
11. A press on the Attention tab, on another tab, at phone width, and under Codev Cloud's address.
12. Rules: none, one, over 4 KB, unreadable, changed between two messages; none, with a tracked request named.

Non-functional:

13. A comparison with nothing changed reads and parses no file and starts no process.
14. Words from an item are shown as text in the page and the notification, never as markup.
15. The words are not in Tower's log or in the event.
16. Windows: the comparison, the rules file and the codes (a path with a drive letter), through the
    on-demand workflow.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The person expects the phone to buzz, and it does not | High | High | Said in this spec's first section, on the page's line, and by the Machine Manager when a rule is given. The command is ready for a channel that does |
| The person takes silence for "nothing happened" | Medium | High | Tower's own notification; the page's line when the Machine Manager is not running |
| A browser puts the hidden tab to sleep, so nothing shows until it is looked at | Medium | Medium | Nothing is lost: it waits and shows then. `afx notify` answers "waiting", so the Machine Manager knows |
| Every change costs the Machine Manager a turn, and on a busy machine that is many a day | High | Medium | One message a minute at most, one line an item, "send none" said plainly; the off switch |
| The Machine Manager misjudges a plain-words rule | Medium | Medium | It reads the list back; each message quotes the rules; the record shows what was sent |
| Too many notifications, and the person turns them off | Medium | High | Judgment in the role text, the hard floor, several waiting shown as one |
| Another agent's words in an item steer the Machine Manager | Low | Medium | Titles are cut, on one line and quoted; the most it can do here is send the owner a notification, inside the limit |
| #2294 merges late or changes shape | Medium | Medium | The four points are agreed with its builder; items and requests do not depend on it |

## References

- Issue #2296; related #2294 (Stuck items), #2295 (Responding and Waiting counts) and #2299 (Track on a
  request).
- Specs 2209 and 2269 (the Attention tab and requests; PR 2285), 2041 (the Machine Manager), 1313 (the
  inbox and render gate), 2045 (the Tower page), 0081 (its first browser notifications). PR 2287 (the words
  for a stuck terminal). `docs/workspace-views.md`.
- What a tab's notification reaches:
  [MDN, Notification()](https://developer.mozilla.org/en-US/docs/Web/API/Notification/Notification) and its
  [browser support data](https://github.com/mdn/browser-compat-data/blob/main/api/Notification.json);
  [asking on a press](https://developer.mozilla.org/en-US/docs/Web/API/Notifications_API/Using_the_Notifications_API).
- Tabs put to sleep: [Chrome, freezing on Energy Saver](https://developer.chrome.com/blog/freezing-on-energy-saver)
  and [its page lifecycle, phones included](https://developer.chrome.com/docs/web-platform/page-lifecycle-api).
- For a later channel: [WebKit, Web Push on iPhone](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
