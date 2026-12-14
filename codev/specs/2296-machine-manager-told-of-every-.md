# Specification: Machine Manager: told of every Attention change, and able to notify the person by its own rules

## Problem Statement

The person learns that something needs them only by opening the Attention page. Away from it, on a
phone in a pocket, nothing reaches them: a decision, an answered request or a stuck terminal waits
until they next look.

The Machine Manager is the agent that could decide what is worth interrupting them for, but it
cannot: nothing tells it what changes on the Attention page, and it has no way to reach the person
outside its own terminal.

The owner asked for three things:

1. Tower tells the Machine Manager about every change on the Attention tab, across all workspaces.
2. The Machine Manager can send the person a notification that reaches their phone.
3. The Machine Manager decides what triggers one, from what the person told it in plain words
   ("notify me whenever any attention request or stuck comes in").

Who is affected: the person who owns the machine; the Machine Manager; anyone who installs Codev and
runs a Machine Manager, since both the changes and the command ship to them.

## Current State

- **The Attention tab** on Tower's landing page lists, for every running workspace, the open items of
  its decisions file and the person's open requests to its `main` architect (Specs 2209, 2269). Stuck
  terminals are being added to it now (#2294). The page reads this list every 2 seconds while it is
  open. With no page open, nothing reads it.
- **Nothing notices a change.** The items live in a file the architects edit; Tower keeps each file's
  parse until the file changes, but compares nothing between reads. Requests, questions and answers are
  rows in Tower's database. Only single events are announced, each to one architect: a ruling to the
  workspace's `main`, a question to the item's architect.
- **The Machine Manager is never told.** It can run `afx machine attention`, which prints the items
  but not the person's requests. It belongs to no workspace, and receives messages at `manager` through
  the inbox and its render gate, as every agent does.
- **Nothing in Codev reaches a phone.** Tower's "notifications" are lines on an open page. The page has
  no web app manifest and no service worker.
- **The person reaches Tower from elsewhere through Codev Cloud**, which serves the landing page over
  https under `/t/<tower>/`. The content policy it puts on those pages already allows a service worker
  and a manifest from the page's own origin.
- **The Machine Manager has a place for notes**: its own directory, which survives a restart, an
  upgrade and a new conversation. Nothing tells it to keep the person's wishes there, and a new
  conversation starts without knowing them.

## Desired State

### In one paragraph

The person tells the Machine Manager once: "notify me whenever any attention request or stuck comes
in." It writes the rule down and reads it back. Later an agent's terminal gets stuck. Within about 20
seconds Tower sends the Machine Manager one message naming what changed, with the person's rules quoted
under it. The Machine Manager runs `afx notify`, the phone shows "shannon: builder spir-44 is at a
dialog that needs your choice", and pressing it opens that item on the Attention page.

### Part 1: Tower tells the Machine Manager

**What counts as a change.** Every running workspace's Attention list is compared with what it held
before:

| On the tab | Changes told |
|---|---|
| An item (decision, task, information, operational) | filed; its text edited; a question asked on it; a question answered; ruled, with the word; closed (it left the open list) |
| A request | sent; answered; the person replied; ended |
| A Stuck item (#2294) | appeared, with its cause; cleared |
| A workspace's decisions file | cannot be read, with the reason; can be read again |

Two things are not changes. A workspace stopping or starting moves its items off and onto the page
without changing them: while it is stopped nothing of it is read, and when it runs again its list is
compared with the last one. And nothing about another Tower is included.

**How changes are noticed.** Tower compares the lists itself, every 5 seconds, whether or not a page
is open. A decisions file is compared once it has been the same in two reads in a row, so a file caught
half-written is not reported as items closing and opening. What was last compared, and every change not
yet told, are kept in Tower's database, so a Tower restart loses neither: the first comparison after a
restart finds what changed in between.

**What the Machine Manager receives.** One message through the inbox and render gate, like any other
message, from the sender `af-attention`. Nothing is written to its terminal directly.

```
ATTENTION: 3 changes on the Attention page

1. shannon:stuck.spir-44 · stuck since 14:02 · appeared: at a dialog that needs a person's choice
2. codev:request.3f9a2c1b · request · answered by main, waits on the person: "Look into the nightly failure"
3. codev:main-120 · decision · filed, then ruled `approve`: "Which channel carries notifications"

Waiting on the person now: 4.

The person's notification rules (notification-rules.md):
> Notify me whenever any attention request or stuck comes in.   (2026-12-14)

If a change above matches a rule, run: afx notify --item <its name above> "<one line for the person>"
If none matches, do nothing.
```

- One line for each item, however many times it changed, in the order it changed. Stuck items come
  first, then what waits on the person, then the rest.
- Titles are the item's own, or the first line of a request, on one line, control characters removed,
  cut at 120 characters.
- At most 50 lines; past that, the last line says how many more there are and names
  `afx machine attention`.
- The rules are quoted whole up to 4 KB; past that, the message quotes the first 4 KB and names the
  file.
- With no rule on record, the last part reads: "The person has given no notification rule, so none of
  this calls for a notification."

**A burst does not bury it.** Changes are gathered for 5 seconds before the first message, and the next
message follows no sooner than 60 seconds after the last one was delivered. So an ordinary change is in
the Machine Manager's inbox within about 20 seconds, and during a burst within about 80.

**One message waits, never a queue.** While a message is still held (the Machine Manager is stopped,
starting, signed out, at a dialog, or someone is typing at its prompt), later changes do not add a
second one: the held message is replaced by one that carries everything not yet told. When it can be
delivered, the Machine Manager gets one message, up to date. A change counts as told only when the
message carrying it was delivered, or when the person dismissed that message from the inbox. A busy Machine Manager needs nothing special: the inbox delivers to
its prompt and it reads the message after its current turn.

**The Machine Manager can look for itself.** `afx machine attention` on this Tower also prints the
open requests and the Stuck items, so it can check before it acts on an old message. A read of another
Tower is unchanged.

**Turning it off.** `machineManager.attentionChanges: false` in `~/.codev/config.json` stops the
messages, for a person who does not want the Machine Manager to spend a turn on each. Default on, since
the owner asked for every change.

### Part 2: a notification that reaches the phone

**The recommended channel is a browser push from Tower's own page** (Web Push). The choice is the
owner's; the options and their costs are under Solution Approaches.

**Turning it on, once per device.** The landing page's Attention tab gets one line at its foot:

| This device | The line |
|---|---|
| Off, and can be turned on | **Turn on notifications on this device** (a button) |
| On | "Notifications are on for this device." and **Turn off**; when the Machine Manager is not running, also "The Machine Manager is not running, so none will be sent." |
| An iPhone or iPad, in a browser tab | "To get notifications on this iPhone: Share, then Add to Home Screen, then open Codev from there and turn them on." |
| Refused earlier in the browser | "Notifications are blocked for this page in this device's settings." |
| A page opened without https, other than on this machine | "Notifications need this page's Codev Cloud address." |
| A browser without push | "This browser cannot show notifications." |
| Tower's notification file cannot be read | "Notifications are not working: <reason>." |

Pressing the button asks the browser's permission, registers the device with Tower and at once sends a
real notification, "Notifications are on for this device." So the person sees it work, or sees on that
line why it did not.

- **iPhone or iPad** (iOS 16.4 or later): the page must first be added to the Home Screen; Apple allows
  push only there. It opens as an app named "Codev", and may ask for the Codev Cloud sign-in once.
- **Android, and desktop browsers**: the button in the page is enough.
- No account, key or app is needed, and nothing changes in Codev Cloud.

**The command.**

```
afx notify [<text>] [--item <workspace>:<id>] [--file <path>] [--json]
afx notify --status [--json]
```

- The text is one line of at most 300 characters. Line breaks become spaces; control characters are
  removed. It comes from the argument or from `--file`, never both. `--file` keeps another agent's words
  out of a shell command.
- `--item` names an item on the Attention page as the messages name it. The notification then opens
  that item, and its title names the workspace and the item. With no text, Tower uses the item's own
  title. An item no longer on the page is refused, and nothing is sent: the person has dealt with it.
- With neither text nor item it is refused.
- It prints who it went to: `Sent to 2 devices: iPhone, Chrome on Mac.` followed by any that failed
  and why. Exit 0 when at least one push service accepted it, 1 otherwise. Accepted is not shown: a
  push service does not say whether the phone displayed it, and the output never claims it.
- `--status` prints the devices with notifications on, the last 20 notifications with what became of
  each, and how many more may be sent now.

**Who may run it.** The Machine Manager, and the person from a plain shell. Architects and builders are
refused: "Notifications are the Machine Manager's. Put what the person must see on the Attention page;
the Machine Manager is told of it." One sender means the person has one place to say what may interrupt
them. The check reads the terminal's identity, as `afx whoami` does. It is a guard against habit, not
against a hostile agent: every agent on the machine holds the same local key. The limit and the record
below apply to every sender.

**The limit.** Judgment is the Machine Manager's, in its role text. Below it is a hard floor against a
loop: at most 10 notifications in any 10 minutes and 100 in any 24 hours, counted in the database so a
restart does not reset it. Past it the command is refused, saying when the next may be sent and that
several changes fit in one notification.

**The record.** Every notification is a row: when, who sent it, the item, the words, and for each
device whether its push service accepted it. Kept 30 days, read with `afx notify --status`. Tower's log
gets a line without the words.

**On the phone.**

- The title names the workspace and item ("codev · main-120"), or "Machine Manager" with no item. The
  words are under it.
- A later notification about the same item replaces the earlier one on the screen.
- Pressing it opens Tower's page at the address this device was registered from, on the Attention tab,
  with that item open and in view. If Codev Cloud asks for a sign-in, the person lands on the item
  after it.
- If the item has gone meanwhile, the tab opens and says "main-120 is no longer open."
- It has no buttons. The word is given on the page.

### Part 3: the Machine Manager decides

**The rule lives in the Machine Manager's directory**, in `notification-rules.md`: the person's own
words, one rule to a line, each with its date. It is the one copy. It survives a restart, an upgrade
and a new conversation because it is a file, and it reaches every conversation because Tower quotes it
in each message of changes. Tower does not interpret it.

**The person sees and changes it by talking.** The role text tells the Machine Manager:

- When the person says what to notify them about, or to stop, write it in the file in their words, then
  read the whole list back to them.
- When they ask what the rules are, read the file; do not answer from memory.
- On a message of changes, weigh each change against the rules. A match gets one notification; several
  matches at once fit in one. With no match, do nothing and say nothing.
- Words for a lock screen: what it is, which workspace, what is wanted. Never a password, a key or
  anything private.
- It acts only when a message arrives. If the person asks for something it cannot keep, such as "every
  morning at 8", say so rather than write it down.
- If the person asks to be notified and no device has notifications on, tell them where to turn them
  on.
- If `afx notify` fails, say so in the conversation, and put it in the next notification that gets
  through if it still matters.

A rule about one workspace ("only codev", "not at night") needs nothing more: it is words, and each
line names its workspace and time.

**When the Machine Manager itself is not listening.** With it stopped or at a dialog, no rule is
applied and the person would take silence for "nothing happened". So Tower sends one notification of its
own, the only one it decides: when a change has waited untold for 15 minutes, rules exist and a device
is on: "The Machine Manager is stopped, so you are not being notified. Open Tower to see why." Once,
until a message is delivered again. This is a choice for the owner (Open Questions, 2).

### Edges

| Situation | What happens |
|---|---|
| The Machine Manager is stopped, failed, signed out or at a dialog | One message is held and kept up to date; it is delivered when its prompt is clear |
| The Machine Manager is off (`machineManager.enabled: false`), or `attentionChanges` is false | Nothing is compared or sent. When it is on again, the first comparison tells what differs from the last one |
| First comparison of a workspace ever (a new one, or the first run of this version) | One line for the workspace ("12 open, 3 wait on the person"), not one per item |
| Tower restarts | Untold changes, the comparison, the limit and the devices survive. The first comparison waits until Tower has found its running workspaces again |
| An item is filed and removed inside about 10 seconds | Not seen. Everything that lasts longer is |
| A question is asked and answered between two comparisons | Both told, on one line |
| A workspace is removed | Its comparison and its untold changes go with its other records |
| The person dismisses the held message (`afx inbox`) | Its changes are not sent again; later ones are |
| A message is delivered at the instant it is being replaced | Its changes may be told twice; none is lost |
| A device is offline or asleep | Its push service keeps the notification for up to 24 hours, then drops it; a later one about the same item replaces one still waiting |
| A push service says a device's registration has ended | The device is removed, and the command's output and the record say so. Opening the page on that device registers it again if its permission still stands |
| A push service refuses, is down, or the machine is offline | That device is reported failed with the reason. Nothing is retried or queued: the Machine Manager sees the failure and may run it again |
| Two notifications sent at once | Each is counted against the limit in one transaction, so the limit holds |
| No device has notifications on | Refused, naming where to turn them on |
| The same phone opened through Codev Cloud, and a browser on the machine itself | Two devices. Each opens the address it was registered from |
| The Tower is connected to Codev Cloud anew under another address | The Home Screen app's old address no longer answers; the person adds the page again |
| The notification file is missing | A new one is made; devices that open the page register again |
| The notification file is there but cannot be read | Refused with the reason. It is never replaced by itself, since that would silently disconnect every device |
| `afx` is newer than the running Tower | "This Tower is older: …", as other commands say |
| The Machine Manager was started by an older Codev | It lacks the new role text until `afx manager restart`, but each message carries the rules and the command |
| A notification was pressed while the page was fully closed | Opens the item; on iPhones where the system opens the app's start page instead, the page finds what was pressed and opens it |

### Contracts

**Message sender**: `af-attention`, reserved in codev-types beside the Attention tab's sender. Its mail
to the Machine Manager carries a supersede key, so replacing a held one is the inbox's own atomic
operation.

**Item names**: `<workspace>:<id>`, with the workspace's address name (its path when it has none) and
the item's id, `request.<8 hex>` or the id #2294 gives a Stuck item. `--item` accepts exactly what the
message printed for an item that is on the page now.

**Tables** (one migration, the next free number in merge order; also in the base schema):

| Table | Holds |
|---|---|
| `attention_seen` | Each item last compared: workspace, id, kind, a digest of its state |
| `attention_changes` | Each change: when, workspace, id, kind, what happened, title, and the inbox message that carries it. A told one is deleted after 30 days; an untold one never |
| `notifications` | The record above |

**The notification file**: `notify.json` in Tower's own directory (`~/.agent-farm/`), readable by the
person's account only, replaced atomically: the key pair that identifies this Tower to push services,
and each device's push address and encryption keys. None of these is in the database, a log, a command
line or an answer of any route, except the public key the browser needs.

**Routes** (behind the local key; refusals are `{ ok: false, code, message }`):

| Route | Body | Answer |
|---|---|---|
| `GET /api/notify` | none | `{ publicKey, devices: [{ id, name, addedAt, lastSentAt, lastResult }], sent: […], remaining: { tenMinutes, day }, manager: { live, reason }, problem }` |
| `POST /api/notify` | `{ text?, item?, from: 'manager' \| 'person' }` | `{ ok: true, id, accepted: [name], failed: [{ name, reason }] }`. Refused when it comes through Codev Cloud's tunnel: only `afx` sends |
| `POST /api/notify/devices` | `{ subscription, name }`, the browser's own push subscription | `{ ok: true, device }`, after the first notification was accepted; the same device again replaces itself |
| `DELETE /api/notify/devices/<id>` | none | `{ ok: true }` |

Refusal codes: `invalid` (400), `not-allowed` (403), `item-not-open` (409), `no-devices` (409),
`too-many-devices` (409, past 20), `rate-limited` (429), `send-failed` (502), `store-unreadable` (500).

**Public files** (no key, no secret, exact names only): `/notify-worker.js`, `/tower.webmanifest` and
the icons it names. The worker shows notifications and handles the press. It does not intercept, cache
or serve any page.

**The page's address for an item**: `./?workspace=<encoded path>&item=<id>`, the path encoded as
workspace links already encode it. A query and not a `#` part, so it survives a sign-in. The page takes
it off its address once used.

**Where Tower may send**: only https addresses of the browser makers' push services (Apple, Google,
Mozilla, Microsoft), from a fixed list. A device with any other address is refused at registration.
The contact Tower gives them is Codev's public project address, never the person's email.

**Configuration**: `machineManager.attentionChanges` (true or false, default true), machine config
only, checked like its neighbours.

**Documents**: the Machine Manager's role, the `afx` skill in every copy that ships, the command
reference, and `arch.md`.

## Success Criteria

- [ ] **End to end, on the owner's phone**: the person says the rule once in the Machine Manager's
      conversation; a request is answered in a workspace; the phone, locked and away from the page,
      shows a notification; pressing it opens that request. Shown before the merge.
- [ ] Each change in Part 1's table, made on a trial Tower with no page open, reaches the Machine
      Manager's inbox in one message within 30 seconds when none was sent in the last minute.
- [ ] 100 changes to 40 items within a minute give at most 3 messages, and every changed item is named
      in them.
- [ ] With the Machine Manager stopped, 20 changes over several minutes leave exactly one held message;
      once it runs, it receives that one message naming every changed item.
- [ ] Changes made while Tower was down are told after it starts, once each.
- [ ] Nothing in this feature writes to a terminal except through the inbox and its gate.
- [ ] A workspace stopping and starting again, with no item changed, tells nothing.
- [ ] The rules file is quoted as it is when the message is written; with no file, the message says no
      rule exists.
- [ ] A new Machine Manager conversation applies a rule given in an earlier one, with nothing said to
      it.
- [ ] `afx machine attention` prints open requests and Stuck items.
- [ ] `afx notify` reaches every registered device and says which accepted it; an architect's or a
      builder's terminal is refused; an item that has gone is refused; with no device it is refused.
- [ ] The 11th notification in 10 minutes is refused, also when Tower restarted in between.
- [ ] Pressing a notification opens the Attention tab with its item open, with the page closed, with it
      open on another tab, and at phone width; an item that has gone is said to be gone.
- [ ] The page works under Codev Cloud's prefix and content policy: the worker registers, the manifest
      loads, the press lands under `/t/<tower>/`.
- [ ] No push address, device key or private key appears in the database, in Tower's log or in any
      route's answer.
- [ ] With changes untold for 15 minutes, rules present and a device on, one notification says the
      Machine Manager is not listening, and no second follows until a message has been delivered. (If
      the owner keeps choice 2.)
- [ ] Browser tests cover each state of the page's line, screenshots at phone width first. No test sends
      to a real push service.

## Constraints

- **No baked decisions** are in the issue. Its requirements: messages through the inbox and its gate,
  never a direct write; a change is not lost because the manager was not listening; no new outside
  service without the owner's word; no secret in a command line, a log or the database; the rule lives
  with the Machine Manager, not in a settings page.
- **Stuck items are #2294's.** This work reads its one judgment and adds no detector. Its builder has
  been told what is needed: one server-side read, a stable id, the cause and since when. The Stuck part
  is built on it once it has merged, and this work's PR does not reach its gate without it.
- **What waits on the person** is the one count every Attention surface uses, as #2295 leaves it: an
  unanswered request does not wait on them.
- **Only running workspaces are read.** An unchanged decisions file costs a look at its date and size.
- **Least UI**: one line on the Attention tab. No panel, no settings page, no other tab or default
  changes.
- **Testing**: never the live Tower, its database, the live Machine Manager or the real decisions file.
  Trial Towers have their own port and directories. A Tower under test sends only to a local stand-in.
- **Two trees**: what ships to adopters changes in `codev-skeleton/`, and in `codev/` where a copy
  exists.

## Assumptions

- #2294 gives each Stuck item an id that stays the same while the terminal stays stuck.
- The Machine Manager's harness lets it run `afx` without asking each time, as it does today for its
  other commands. If it asks, the Machine Manager stops at that dialog and no notification goes out;
  choice 2 covers exactly that silence.
- The machine can reach the push services over https.
- The person's phone runs iOS 16.4 or later, or Android with a current browser.

## Solution Approaches

### Approach 1: How Tower learns of changes: compare the list (recommended)

Tower compares each running workspace's Attention list with the last one, on a timer.

- For: every change is caught however it was made, including an architect editing the file by hand, and
  what changed while Tower was down. One place decides what a change is. It reuses the parse the page
  already uses.
- Against: up to 10 seconds of delay, and something that comes and goes inside that is not seen.
- Complexity: medium. Risk: low.

### Approach 2: How Tower learns of changes: announce at each writer

Each route that rules, asks, answers, sends or ends announces it.

- For: immediate and exact for what goes through Tower.
- Against: items are filed and closed by editing a file, which passes no route, so the file would have
  to be watched anyway: two mechanisms that can disagree. A change made while Tower is down is lost.

### The channel: five options for the owner

| | Person does | Codev Cloud does | Who else sees the words | Opens the item |
|---|---|---|---|---|
| **A. Browser push from Tower's page (recommended)** | Once per device: one button; on an iPhone, Add to Home Screen first | Nothing | No one: encrypted from Tower to the device. The push service of the phone's browser (Apple, Google) sees that a message of some size went to that device, and when | Yes |
| **B. Browser push through Codev Cloud** | The same, once for all their Towers | New routes, storage, a page control and a release, in its own repository | Codev Cloud; the push service as in A | Yes |
| **C. Email through Codev Cloud** | Nothing; perhaps a mail filter | A new route and limits | Codev Cloud, its mail provider, the person's mail provider | By a link |
| **D. A push app with its own service** (ntfy, Pushover, Telegram, Slack) | Install an app, make an account or a topic, give Tower its token | Nothing | That service, in clear | By a link |
| **E. The Claude app** (Claude Code's own push) | Keep Remote Control on, turn two settings on, use the Claude app | Nothing | Anthropic, as the rest of the conversation | No, it opens the conversation |

**A is recommended.** It needs nothing from Codev Cloud and no account or token, it is the only one
where nobody but the phone can read the words, and the press lands on the item. Its costs: the Home
Screen step on an iPhone, and one registration per device and Tower. Its one new contact with the
outside is Tower sending encrypted messages to the push service the person's own browser names. That is
new traffic from the machine, so it needs the owner's word; approving A gives it.

B is the better shape once a person has several Towers to hear from, and A does not stand in its way:
the command, the record and the rules stay the same. C is slow and buries itself among mail, and a fault
becomes a mail flood. D hands the words and a secret to a new service. E works only while the Machine
Manager runs Claude Code, keeps no record or limit of ours, decides by itself when to stay silent, and
has open reports of notifications not arriving.

### Where the rule lives

| Option | Why (not) |
|---|---|
| **A file in the Machine Manager's directory, quoted by Tower in each message (recommended)** | Survives everything, readable by the person, and no conversation can have forgotten it |
| The same file, read by the Machine Manager when it starts | A long or compacted conversation forgets it, silently |
| Tower's database, through a command | A settings page by another name, which the owner asked not to have |
| Tower matches rules itself | Plain words would have to become a rule language |

## Open Questions

**Critical**: none.

**Important** (the owner's; approving the spec takes the recommendation, and each can be changed at the
gate):

1. **The channel.** Recommended: A, the browser push from Tower's own page.
2. **May Tower send one notification of its own when the Machine Manager is not listening?**
   Recommended: yes. It is the one exception to "the Machine Manager decides", and without it silence
   has two meanings.

**Nice to know** (none blocks):

- The words show on a locked phone unless the phone hides previews. That is the phone's setting; the
  role text keeps private matters out of them.
- Codev Cloud could later carry one registration for all of a person's Towers (option B).

## Test Scenarios

Functional:

1. The headline path on a trial Tower with a scripted Machine Manager and a stand-in push service: rule
   in the file, request answered, message delivered, `afx notify`, notification shown by the worker,
   press, item open. Then the same on the owner's phone with the PR's head.
2. Each change in Part 1's table, alone; two changes to one item; a ruling typed into the file by hand.
3. A burst; a held message replaced; a delivery racing a replacement; Tower restarted with changes
   untold; changes made while it was down.
4. Workspace stopped, started, removed; a decisions file made unreadable and readable; a file caught
   half-written.
5. First run on a machine with items already open.
6. `attentionChanges: false`, then true; the Machine Manager off, then on.
7. `afx notify` from each kind of terminal; with a text, an item, both, neither, a file; an item that
   has gone; text with quotes, backticks and `$( )`; text too long.
8. The limit at its edge and across a restart; two sends at once.
9. A push service that accepts, says the registration has ended, refuses, times out; one device failing
   and one accepting.
10. Registration: allowed, refused, an address off the list, the same device twice, the 21st device.
11. Every state of the page's line; a press with the page closed, open, signed out; under the Codev
    Cloud prefix and policy.
12. Rules: none, one, over 4 KB, changed between two messages.

Non-functional:

13. A comparison with nothing changed reads and parses no file and starts no process.
14. No secret in the database, the log or an answer, searched for after scenario 1.
15. Windows: the file's permissions and the watcher, through the on-demand workflow.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Every change costs the Machine Manager a turn, and on a busy machine that is many a day | High | Medium | One message a minute at most, one line an item, "do nothing" said plainly; the off switch |
| A notification pressed on an older iPhone opens the start page, a reported system fault | Medium | High | The worker keeps what was pressed and the page opens it; tried on the owner's phone before the merge |
| The person takes silence for "nothing happened" | Medium | High | Choice 2; the page's line says when the Machine Manager is not running. A machine that is off or offline still sends nothing |
| The Machine Manager misjudges a plain-words rule | Medium | Medium | It reads the list back when told; each message quotes the rules; the record shows what was sent |
| Too many notifications, and the person turns them off | Medium | High | Judgment in the role text, one per item on the screen, the hard floor |
| Another agent's words in an item steer the Machine Manager | Low | Medium | Titles are cut, on one line and quoted; the most it can do here is send the owner a notification, inside the limit |
| Apple or Google change their rules for push | Low | High | Standard Web Push only; a failure is reported by the command, never silent |
| #2294 merges late or changes shape | Medium | Medium | Its builder has the needs in writing; items and requests do not depend on it |

## References

- Issue #2296; related #2294 (Stuck items) and #2295 (Responding and Waiting counts).
- Specs 2209 and 2269 (the Attention tab and requests), 2041 (the Machine Manager), 1313 (the inbox and
  render gate), 2045 (the landing page).
- Web Push on iPhone: [WebKit, Web Push for Web Apps on iOS and iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
  (Home Screen only, from 16.4, on the person's press, no Apple developer account).
- The protocol: [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) (acceptance is not delivery),
  [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) (encryption to the device),
  [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292) (identifying the sender).
- The iPhone press fault: [WebKit bug 263687](https://bugs.webkit.org/show_bug.cgi?id=263687).
- Claude Code's own push: [Remote Control](https://code.claude.com/docs/en/remote-control).
