# Specification: The coordinator question as something the owner presses on the Attention tab, also through Codev Cloud

Issue #2388. Protocol: ASPIR. No Baked Decisions section in the issue. The owner's ruling (relayed by
the architect, 16 Dec 2026): build the clickable question, knowing it reverses Spec 2125's refusal of
this one answer through Codev Cloud's tunnel. That reversal is decided and is not reopened here.

The architect's read of this spec's threat model (16 Dec 2026), also decided: build as specified. The
press is as protected as today's command, a marker plus a rule agents follow; the stronger proofs
named below (a statement the cloud signs per request, a passkey) stay out of this issue. Two additions
from that read are part of this spec: a record of which way each answer came (Desired State, "The
record of where an answer came from"), and the gate report's threat model leading with the two
sentences of new exposure.

## Problem Statement

Codev Cloud may name one Tower of an account as the account's coordinator (Spec 2125). Until a person
on each of the owner's other Towers answers whether that coordinator may message its architects and
read it, the Tower shows a reminder: two lines of text in `afx tower status`, `afx peer list`,
`codev doctor` and the Peers panel, ending in a command, `afx peer coordinator allow`.

The owner mostly looks at a Tower through its page, often on a phone through Codev Cloud's address.
There the reminder is a line of text deep in the Machine tab's Peers panel, nothing on the page answers
it, and the route that takes the answer refuses any request that came through Codev Cloud's tunnel. An
owner away from the machine, whose own coordinator cannot reach this Tower, has nothing to press: the
only way is to open a shell through the same address and type the command with its human flag.

Who is affected: an owner with several Towers on one Codev Cloud account and a coordinating agent on
one of them, answering for each of the others.

## Current State

What `main` does today, read in the source for this spec.

- **The question and its answer (Spec 2125).** `GET /api/peer/coordinator` reports who the cached peer
  listing names as coordinator, what the role may do here, the registration Tower holds, the answer a
  person gave under it, and the `reminder` text while the reminder shows. The reminder shows while this
  Tower holds a registration, its latest listing names a coordinator other than itself, and no person
  has answered under that registration. A new registration has no answer, so the reminder comes back.
- **`POST /api/peer/coordinator`** takes `{ answer: 'allow' | 'deny', registration: { serverUrl,
  towerId }, humanApproved?: boolean }`:
  - It is refused when the request came through Codev Cloud's tunnel (`403 NOT_OVER_TUNNEL`), before
    anything else is read.
  - `allow` needs `humanApproved: true` (else `403 HUMAN_APPROVAL_REQUIRED`). It is refused when Tower
    holds no registration (`409 NOT_CONNECTED`), when the named registration is not the one Tower holds
    (`409 REGISTRATION_CHANGED`), and, after fetching the listing again within its call budget, when
    the latest listing names no coordinator or names this Tower (`409 NO_COORDINATOR`), or the
    registration changed during that fetch (`409 REGISTRATION_CHANGED`). Otherwise, in one transaction,
    it turns remote messaging on, adds what is missing of the yes bundle bound to the registration, and
    records the answer.
  - `deny` removes every grant of the role and withdraws the mail they admitted; it records a person's
    no only with `humanApproved: true`. Without it nothing is recorded, so an agent can withdraw access
    but cannot silence the reminder.
- **Who sends `humanApproved: true` today**: the CLI, for `--a-human-explicitly-approved-this`, or
  after a person typed `y` at a terminal (`afx tower connect`, `afx peer coordinator allow|deny`).
  Spec 2125 says plainly that this is "a convention, not a barrier": a process holding the local Tower
  key can do what the owner can.
- **The tunnel marker.** Every request the tunnel client carries in from Codev Cloud is rewritten to look
  local: Tower's key is stamped on it, and so is `x-codev-tunnel-proxy: 1`, any copy from the cloud side
  removed first. `isOverTunnel` is a test for that header's presence, used only to *refuse*. A local
  process can set the header too, which is harmless for a refusal and is why it is never used to admit.
- **What is refused through the tunnel today**: turning remote messaging on, adding a grant (to a Tower
  or the role), answering the coordinator question, releasing a held message (`afx inbox release`),
  sending a notification, reading the Attention history machine-wide, importing a workspace, cutting
  over a copy, shutting Tower down; and the tunnel client itself never carries `/api/tunnel/…`,
  `/api/ide…`, `/api/shutdown`, `/api/agent-lifecycle`. **Not refused**: opening a shell or terminal,
  typing into it, the Attention tab's rulings, questions and requests, starting and stopping workspaces.
- **The Attention tab** is part of the Machine view, which Tower serves as the pane script
  (`codevMachineManagerPane.machine`) and the Tower page mounts into its tabs. The view reads
  `GET api/machine/decisions` itself (every 2 s while Overview or Attention is shown, every 15 s
  otherwise) and rules each workspace's items through that workspace's routes. It never reads the
  coordinator. The Attention label's count is the items and requests waiting on the owner.
- **How the Attention tab's rulings tell a person from an agent: they do not.** `POST
  …/api/decisions/rule` writes any well-formed ruling a key-holder sends. The protection is that role
  texts tell agents not to rule, and the key.
- **The reminder's words**: "The account's coordinator (hub) may not message or read this Tower." and
  "A person at this machine allows it with: afx peer coordinator allow". The Peers panel shows the
  command in a code face by finding it at the end of a line.
- **Notifications (Spec 2296)** are raised for workspace Attention items, the owner's requests and stuck
  terminals. The coordinator reminder is none of these.

## Desired State

### What the owner sees

1. **The question, on the Attention tab, above everything else on it**, while the reminder's
   conditions hold (and so once per registration):

   > **Codev Cloud names hub as your account's coordinator.**
   > Allow it to message every architect on this Tower and read this Tower and its Attention items?
   >
   > [ Allow… ] [ Deny ]

   `hub` is the coordinator's name as the latest listing gives it. The question is one block with the
   Attention tab's own look; no new panel, setting or tab.
2. **Allow takes a second, confirming press.** Pressing Allow replaces the two buttons, in place, with:

   > Allow **hub**, your account's coordinator, to message every architect on this Tower and read this
   > Tower and its Attention items? Its messages reach the architects' prompts without waiting for your
   > release, and an architect may act on them as on any instruction. This turns remote messaging on.
   > The permission follows the role: whichever Tower your account names as its coordinator, now or later.
   >
   > [ Allow hub ] [ Cancel ]

   "This turns remote messaging on." is said only while remote messaging is off here (the report says
   which). Cancel puts the question back as it was and sends nothing. Only "Allow hub" sends the yes.
   The question's own words are fixed: they say what a yes allows (the yes bundle, which is fixed),
   not what the role may do now, which the reminder says.
3. **Deny is one press** (the issue's choice). It records a person's no and removes any grant the role
   has here. A no is final on the page until the Tower registers again: the question does not come
   back, so a mistaken Deny is undone only with `afx peer coordinator allow`, at the machine or in a
   shell through Codev Cloud's address. Deny only narrows access, which is why it has no second press.
4. **While an answer is on its way** both buttons are disabled and the pressed one says "Allowing…" or
   "Saying no…". **On success** the question goes at once (Tower's answer stands in until the next
   read). **On a refusal** the question stays, with Tower's message under it ("Your account has no
   coordinator, as this Tower last learned it…", "This Tower's Codev Cloud registration changed…").
   **When Tower cannot be reached** the line says so and that the answer may not have been taken; the
   next read shows which.
   **Focus and announcement:** pressing Allow… moves the focus to Cancel (the press that changes
   nothing), Cancel returns it to Allow…, and the line under the question is announced to a screen
   reader as it changes (a polite live region; a refusal as an alert).
5. **The Attention count includes it.** While the question shows, the Attention label's count is one
   more than the items and requests waiting, and the Overview's Attention block lists it first, as one
   line that leads to it on the Attention tab, so the Overview never says "Nothing needs your attention"
   while it waits.
6. **It comes back** when the Tower registers again (a new registration has no answer), on the next
   read, as the reminder does.
7. **The same through Codev Cloud's address**, under its path prefix, at a phone's width first.
8. **The reminder** in `afx tower status`, `afx peer list`, `codev doctor` and the Peers panel names
   the Attention tab beside the command:

   > The account's coordinator (hub) may not message or read this Tower.
   > A person allows it on the Attention tab of this Tower's page, or with: afx peer coordinator allow

   The second line still ends with the command, so the Peers panel shows it as it does now.
9. **The Peers panel's note through Codev Cloud** ("Turning remote messaging on and granting a peer are
   not available through Codev Cloud: …") would contradict the Allow press on the same page. It gains
   one sentence: "The account's coordinator question is the exception: answer it on the Attention tab."
   It is the only change to the Tower page's own markup.

### What changes at the route

`POST /api/peer/coordinator` keeps its checks, its transaction and its answers, with these changes:

- **It is no longer refused through the tunnel.** The `NOT_OVER_TUNNEL` refusal is removed from this
  route alone.
- **It takes only a body declared JSON**: a request whose `Content-Type` media type is not
  `application/json` (compared without case; parameters such as `; charset=utf-8` allowed) is refused,
  `415 UNSUPPORTED_MEDIA_TYPE`, before the body is read. The CLI and the page already send it.
- **It refuses a request a browser marks as not from the same origin**: when `Sec-Fetch-Site` is
  present and is anything but `same-origin`, `403 CROSS_SITE`. `same-site` is refused on purpose. Every
  host that can use this route is same-origin with it: Tower's own page at its address, and Tower's page
  under Codev Cloud's path prefix. A page on another origin could not read Tower's answers anyway
  (Tower's CORS grants no origin outside its loopback allowlist), and a pane served by a development
  server on another localhost port cannot answer. The CLI sends no such header and is unaffected.
- **The body may say it came from the page**: an optional `via: 'page'`. It is used only for the record
  below, never to admit or refuse.
- **It records which way the answer came** (next section), in the same transaction as the answer.

The page sends `{ answer, registration, humanApproved: true, via: 'page' }`, where `registration` is the
one the question was shown under. Nothing else on the page sends this route, and the page sends
`humanApproved: true` only from the press of "Allow hub" and from Deny.

### The record of where an answer came from

Every answer a person gives (a yes, a recorded no, and the answer a role grant records) is kept with
**which way it came**, one of three:

| `via` | Recorded when the request | Shown as |
|---|---|---|
| `cloud` | carries the tunnel's mark (`x-codev-tunnel-proxy`), whatever its body says | through Codev Cloud's address |
| `page` | has no tunnel mark and its body says `via: 'page'` | on this Tower's page at its own address |
| `command` | has neither | at this machine, with the command |

- Tower keeps it with the answer, so `GET /api/peer/coordinator`'s `answer` gains `via` (`null` for an
  answer recorded before this field), and `afx peer coordinator` prints it: "A person allowed it at
  2026-12-16 01:10, through Codev Cloud's address."
- Each answer is also kept as a line of its own, so `afx peer log` shows it among the coordinator's
  changes: "2026-12-16 01:10  *   a person allowed the account's coordinator, through Codev Cloud's
  address". `GET /api/peer/log` gains `coordinatorAnswers` (absent from an older Tower), with each
  answer's time, answer and `via`, in the window the log's rows cover, as `coordinatorChanges` is; the
  log filtered to one peer (`--tower`) leaves them out, since an answer is not about a peer. They are
  kept and pruned as the coordinator's changes are.
- Tower's log line says it too: "Peer: a person allowed the account's coordinator (through Codev
  Cloud's address)".

**What the record proves, and what it does not** (said in the docs in these words or close to them):

- Every request Codev Cloud's tunnel carries in is given the tunnel's mark by Tower's own tunnel
  client, which first removes any copy sent from the cloud's side. So an answer that came through
  Codev Cloud's address is always recorded as `cloud`: a yes nobody at the machine gave cannot be
  recorded as given at the machine or on the Tower's own address.
- The reverse does not hold. A process on this machine can add the mark, or say `via: 'page'`, so an
  answer recorded as `cloud` or `page` may have come from a process on this machine. `page` and
  `command` are what the request said of itself.
- No record proves a person gave the answer (Threat model).

### Where the question comes from

`GET /api/machine/decisions` gains one optional field, laid over **this Tower's own read for its page
only**, as the Machine Manager's stuck record is:

```ts
// in codev-types, beside MachineDecisionsReport
interface MachineCoordinatorQuestion {
  /** The coordinator's name and Tower id as the latest listing gives them. */
  name: string;
  towerId: string;
  /** The registration the question is asked under; the answer names it back. */
  registration: PeerRegistrationView; // { serverUrl, towerId }
  /** This Tower's switch now: the confirming words say a yes turns it on only while it is off. */
  remoteMessaging: 'on' | 'off';
}
// MachineDecisionsReport
coordinatorQuestion?: MachineCoordinatorQuestion | null;
```

It is set exactly when `GET /api/peer/coordinator` would show the reminder, from the same function, and
`null` otherwise. Building it reads only what this Tower already holds (the cached listing, the grants,
the answer) and makes no call to Codev Cloud, so it costs nothing at the Attention tab's 2-second
cadence. It is absent from an older Tower's read. It is never part of what a peer reads of this Tower
(the coordinator's own `decisions` read included).

### For a host that embeds the Attention panel

The question is drawn by the Machine view's Attention panel from the report that panel already reads,
and answered through `POST api/peer/coordinator` under the same base URL and with the same key headers
the view already uses. A host that mounts the Machine view (the Tower page, or Codev Cloud's page
mounting the pane Tower serves) gets the question with nothing new to supply. When the field is absent
(an older Tower) or `null`, nothing shows.

### Threat model

**What a yes grants** (Spec 2125, unchanged). In one transaction on this Tower: remote messaging turns
on, and three grants are made to the account's coordinator role, bound to the registration Tower holds:

- messages to every architect on this Tower, delivered: they arrive in the architects' prompts without
  the owner's release, and an architect may act on them as on any instruction (run commands, read and
  change files, start builders);
- the `machine` and `agents` reads of this Tower's status (workspaces, agents, phases and gates, load,
  memory, disk, harness sign-in, the Machine Manager's state);
- the `decisions` read: the Attention items waiting in each workspace's decisions file, and their rulings.

The grants follow the role: whichever Tower Codev Cloud names as coordinator when a request arrives, now
or later. Builders, shells and the Machine Manager are never messaged; the reads return named fields
only, never terminal contents, transcripts, messages or other file contents.

**Who can give it today.**

- A person at a terminal on this machine (`afx tower connect`, `afx peer coordinator allow`), or anyone
  running that command with `--a-human-explicitly-approved-this`.
- In practice, any process running as the owner on this machine: it can read the local key and send
  `humanApproved: true` itself. Spec 2125 states this.
- Through Codev Cloud's address, the signed-in owner, by opening a shell on this Tower there and typing
  the command. The route refuses the answer through the tunnel; it does not refuse the shell.

**What the tunnel refusal protected against.** A request through the tunnel is authorized by the key
the tunnel client stamps on it, so Tower takes Codev Cloud's word that the person behind it is the
signed-in owner. The refusal kept that word from being enough for this answer: Codev Cloud is also the
party that names the coordinator, and without the refusal one party could both name a coordinator and
say yes to it, in one request, with no person at this machine. It did not make that impossible, since
the same address reaches a shell. It made the path longer, and visible as a terminal session.

**Who can give it after this change.** Everyone above, and also any request through Codev Cloud's
tunnel that carries `humanApproved: true` and a JSON body:

- the signed-in owner pressing Allow and "Allow hub" on the Tower's page through Codev Cloud's address,
  which is what this issue wants;
- Codev Cloud itself, or whoever controls it, without a shell;
- anything driving the owner's signed-in browser, such as an agent with a browser-control tool, which
  can press the page's buttons on either address.

**What still cannot answer, enforced by code and held by tests.**

- A request without `humanApproved: true` cannot allow (`403 HUMAN_APPROVAL_REQUIRED`) and cannot
  record a no (its deny removes grants and records nothing, so the question stays). This holds locally
  and through the tunnel alike.
- An answer named for a registration Tower does not hold, or one that changed while it was taken
  (`409 REGISTRATION_CHANGED`); no registration (`409 NOT_CONNECTED`); a latest listing naming no
  coordinator or this Tower (`409 NO_COORDINATOR`).
- A request not declared JSON (`415`), or one a browser marks as not from the same origin (`403
  CROSS_SITE`). These are aimed at a page on another site making the owner's signed-in browser answer
  through Codev Cloud's address, where Tower's own key no longer stands in the way (the tunnel stamps
  it). What they hold, exactly: a form on another site cannot send `application/json` at all, so the
  JSON check stops it whatever else is true; a script on another site can send it only after the
  browser's preflight, so the JSON check stops it only while that preflight is refused (Tower refuses
  it to any origin outside its loopback allowlist; a cloud that answered preflights itself and granted
  them would undo this). `CROSS_SITE` stops either, but only where the browser's `Sec-Fetch-Site`
  reaches Tower; a request without the header is admitted, as the CLI's is. Neither stops a process on
  this machine, which sends what it likes.
- Every other act refused through the tunnel stays refused: turning remote messaging on, adding a
  grant to a Tower or to the role, releasing a held message, sending a notification, reading the
  Attention history machine-wide, importing a workspace, cutting over, shutting down, and the paths the
  tunnel client never carries.

**How the route tells a person's press from an agent's request, and how far that goes.**

- The page's press carries the same marker as the CLI's flag, `humanApproved: true`, and the route
  treats the two the same. The code enforces only that a request *without* the marker cannot allow or
  record a no.
- Nothing in the code tells a person's press from a process that sends the same body. On one machine,
  under one operating-system user, a process running as the owner can do what the owner can: read the
  key, fetch the page with its key, send `humanApproved: true`, or drive the owner's browser and press
  the buttons. The tunnel marker is no proof either: a local process can set that header.
- So what keeps an agent from answering is a rule agents follow. The role texts and the `afx` skill say
  an agent never answers this question by any route: not at `afx tower connect`, not with
  `afx peer coordinator allow` or `deny` or their flags, and not by pressing Allow, "Allow hub" or Deny
  on any page. The marker makes an agent's answer a deliberate breach of that rule, never an accident:
  no page control and no command an agent may run sends it.
- Against the issue's bar: this is more than the Attention tab's rulings, whose route takes no marker
  at all, and exactly as much as today's flag.
- **Finding: the page's press cannot be told from an agent's request any better than today's flag.**
  Doing better needs something an agent on this machine cannot hold. Examples: a statement Codev Cloud
  signs for each request naming the signed-in person, which Tower would verify with the tunnel
  session's secret (a change to the cloud's contract); or a press of a platform authenticator (WebAuthn
  with user verification, enrolled per address by the owner). The architect read this finding and
  decided: build as specified, the press as protected as today's command, both stronger proofs out of
  this issue.
- What is new exposure, in two sentences, as the gate report leads with them: **Codev Cloud, or
  whoever controls it, can now say yes without opening a shell. Anything driving the owner's signed-in
  browser can press the buttons.**
- After the fact, the record of where each answer came from shows a yes given through Codev Cloud's
  address as such, always; it cannot show who pressed.

## Success Criteria

- [ ] With a coordinator named, no answer under the registration Tower holds, the Attention tab shows
      the question above everything else on it, naming the coordinator, with Allow… and Deny.
- [ ] Allow… shows the confirming text naming the coordinator and what is granted; only "Allow hub"
      sends the yes; Cancel sends nothing and brings the question back.
- [ ] A yes from the page does what `afx peer coordinator allow --a-human-explicitly-approved-this`
      does: the switch on, the bundle under the registration, the answer recorded, in one transaction;
      the same refusals with the same codes.
- [ ] A Deny from the page does what a person's `afx peer coordinator deny` does: the role's grants
      removed, the no recorded.
- [ ] Both work through Codev Cloud's address (a request with the tunnel's marker), and under its path
      prefix.
- [ ] The question goes once answered and comes back after a new registration; the Attention label's
      count includes it while it shows, and the Overview lists it.
- [ ] A request without `humanApproved: true` neither allows nor records a no, locally and through the
      tunnel; a test holds it.
- [ ] Nothing on the page but the press of "Allow hub" and of Deny sends `POST api/peer/coordinator`,
      and each sends `humanApproved: true`; a test holds it.
- [ ] A body not declared JSON is refused `415` (`application/json; charset=utf-8` is JSON);
      `Sec-Fetch-Site` other than `same-origin`, `same-site` included, is refused `403 CROSS_SITE`; the
      CLI's requests are unaffected. A test each.
- [ ] Each answer is kept with which way it came (`cloud`, `page`, `command`); `afx peer coordinator`
      prints it, `afx peer log` shows a line for it, and Tower's log line names it. An answer through
      the tunnel is always recorded as `cloud`. The docs say what the record does and does not prove.
- [ ] Through Codev Cloud, the Peers panel's note says the coordinator question is the exception and
      is answered on the Attention tab.
- [ ] Every other act refused through the tunnel is still refused through it; one test lists them all.
- [ ] The question is in this Tower's own `GET /api/machine/decisions` and never in a peer's read of it.
- [ ] With the field absent (an older Tower) or `null`, the Attention tab shows nothing new.
- [ ] The reminder names the Attention tab beside the command in `afx tower status`, `afx peer list`,
      `codev doctor` and the Peers panel, which still shows the command in its code face.
- [ ] The command reference and the `afx` skill in both trees describe the page's question and that it
      works through Codev Cloud; the role texts and the skill still say an agent never answers it, and
      now name the page's buttons among the routes it never uses.
- [ ] On a trial Tower with a stand-in cloud: the question shows; Allow with its confirming press
      grants the bundle; the question goes; the coordinator's read that was refused now answers; Deny
      likewise; a new registration asks again.
- [ ] Pictures of the question and of the confirming press at 390 px and at 1440 px, under a path
      prefix, saved with the review.

## Constraints

- **Decided (owner's ruling, via the architect):** the clickable question, answered through Codev
  Cloud's address too, reversing Spec 2125's tunnel refusal for this one answer only.
- **Decided (the architect's read of the threat model):** the press carries the marker the CLI's flag
  carries and is protected no better; the stronger proofs stay out. The record of which way an answer
  came, and the JSON and cross-site checks with a test each, are in.
- **Issue's choice:** Deny is one press; only Allow takes a confirming press.
- **Scope (issue):** not who the coordinator is or what the bundle grants; no other peer act; no
  notification built for the question.
- **Unchanged CLI rules for agents.** `afx peer coordinator allow|deny`, `afx tower connect`'s question
  and options behave as today.
- **Least UI (architect):** one question, two buttons, one confirming press. No panel, no settings.
- **Server/client isolation (#1189):** the new shape lives in `codev-types`; the page never imports
  Tower's code.
- **Two trees:** every doc and role text change in both `codev/` and `codev-skeleton/`.
- **Tests (architect):** a trial Tower and a stand-in cloud only: never the live Tower, a real
  registration or a real coordinator answer. A trial Tower has its own port and both
  `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` pointed at a scratch folder. The builder never runs
  `afx peer coordinator allow|deny`, `afx peer on` or `afx peer grant` against anything but that trial
  Tower's scratch database.
- **Public text** (PR, commits, issue comments) carries no machine names, paths or session ids.
- **Sequencing (issue):** the Tower page is being changed by #2376 and PR #2379. The branch takes `main`
  as soon as both merge. The work on the page and the Attention panel starts only after that. The
  server work before it changes none of their files except `tower-routes.ts`, in another function.
  The change to `tower.html` and the Attention panel stays small.

## Assumptions

- Codev Cloud's edge lets only the Tower's signed-in owner reach the Tower's address, as #1586 already
  assumes for every request it carries. Whether the edge sends cookies on a request from another site is
  the cloud's; the route's JSON and `Sec-Fetch-Site` checks do not depend on it.
- Codev Cloud passes a request's method, body and `Content-Type` through, as the Attention tab's rulings
  already need. It may or may not pass `Sec-Fetch-Site`; when it does not, the `CROSS_SITE` check does
  nothing on that path and the JSON check still holds. A preflight from another site is either passed
  to Tower, which grants it nothing, or answered by the cloud; a cloud that granted it would be the
  cloud's fault, and the `CROSS_SITE` check is then the remaining guard where the header is passed.
- Tower serves the pane, so the page and the route are one version, except a page left open across an
  upgrade or downgrade (covered under Test Scenarios).
- #2376 and PR #2379 merge before the work on the page starts; if they have not by then, the architect is told.

## Solution Approaches

### Approach 1: The question rides on the Attention report; the answer uses the existing route (recommended)

`GET /api/machine/decisions` carries `coordinatorQuestion` for this Tower's own page; the Attention
panel draws it and posts the answer to `POST api/peer/coordinator`, whose tunnel refusal is lifted.

- Pros: no new read or cadence (the question arrives with every Attention read, so it shows, goes and
  comes back as fast as items do); the Attention count and the Overview take it from the same report;
  a host that embeds the panel gets it with no new props; one route for every answer.
- Cons: the decisions report carries one field that is not about decisions files; it must stay out of
  what a peer reads (held by a test, as the stuck overlay is).
- Risk: low.

### Approach 2: The Machine view reads `GET api/peer/coordinator` as a fourth read

- Pros: the route already exists and carries everything; nothing added to the decisions report.
- Cons: a fourth poll through the tunnel with its own cadence and failure handling; the Attention count
  and the Overview combine two reads that answer at different times; more code in the read layer.
- Risk: low, but more moving parts than Approach 1.

### Approach 3: The Tower page hands the question to the Machine view

The page already polls `GET /api/peer/panel`, which carries `coordinatorReminder`, and would pass the
question in through `machine.update(…)`.

- Cons: a host embedding the panel would have to do the same (a second implementation, against item 5);
  the page's input accepts only keys it knows, so a newer page and an older pane would throw; and it
  touches `tower.html`, which two other builders are changing.
- Rejected.

### Telling a person from an agent: the approaches weighed

- **A. The marker the CLI sends, from the page's two presses (recommended).** The honest ceiling on one
  machine under one user; costs nothing; equal to today's flag.
- **B. A statement Codev Cloud signs per request naming the signed-in person**, verified with the
  tunnel session's secret. Stronger against a local agent, but a change to the cloud's contract and
  repository, outside this issue; it still does not stop an agent driving the owner's browser.
- **C. A platform authenticator (WebAuthn, user verification).** Stronger against both, but needs the
  owner to enroll on each address (localhost and the cloud's), which is settings and UI this issue
  forbids.
- **D. A one-time token in the page.** No gain: an agent can fetch the page and read it.

## Open Questions

None block. Settled in review:

- **The architect's read of the finding** (Critical when first written): given; build as specified.
- **The Overview line** (Important): in. Without it the Overview would say "Nothing needs your
  attention" while the Attention label counts the question.
- **The `415` and `CROSS_SITE` refusals** (Important): in, as specified, a test each (the architect).
- **Recording where an answer came from** (was Nice-to-know): in, on the architect's word, kept with
  the answer and in `afx peer log`, which needs a database migration.
- **A confirming press for Deny** (raised in review): not added; the issue gives only Allow one. The
  consequence of a mistaken Deny is stated in Desired State and under Risks.

## Test Scenarios

**Route (unit, the real handlers over HTTP on a temporary database, a stub cloud):**

1. Through the tunnel (`x-codev-tunnel-proxy: 1`), JSON, `humanApproved: true`:
   - allow: switch on, the bundle bound to the registration, the answer recorded, in one transaction;
     the log line says "through Codev Cloud";
   - deny: the role's grants removed, the no recorded.
2. Through the tunnel, each refusal: `NOT_CONNECTED`, `NO_COORDINATOR` (none named), `NO_COORDINATOR`
   (this Tower), `REGISTRATION_CHANGED` (named another registration), and `REGISTRATION_CHANGED` (the
   registration changed during the listing fetch). Nothing is written by any of them.
3. Without `humanApproved` (an agent's request), locally and through the tunnel: allow is `403
   HUMAN_APPROVAL_REQUIRED` and writes nothing; deny removes grants and records no answer, and the
   question is still in the next report.
4. `Content-Type: text/plain` with a JSON-looking body: `415`, nothing written;
   `application/json; charset=utf-8` admitted. `Sec-Fetch-Site: cross-site` and `same-site`: `403
   CROSS_SITE`, nothing written. `same-origin` and absent: admitted.
5. One table test: every other act refused through the tunnel still answers its refusal through it
   (switch on, grant to a Tower, grant to the role, inbox release, notification send, machine-wide
   Attention history, workspace import, cutover, shutdown), and the tunnel client still blocks its paths.
6. The record and the binding: the answer stored names the registration it was given under; after a new
   registration the reminder and the question are back.
6a. Which way: an answer with the tunnel mark is `cloud` even when its body says `via: 'page'`; one with
   `via: 'page'` and no mark is `page`; one with neither is `command`; a role grant's answer is
   `command`. `GET /api/peer/coordinator` and `GET /api/peer/log` carry it; an answer recorded before
   the field reads `via: null`. The history is pruned with the coordinator's changes and the latest
   answer survives it. The migration leaves existing answers and changes as they were.
6b. `afx peer coordinator` prints the way ("…, through Codev Cloud's address"); `afx peer log` interleaves
   the answers' lines with the coordinator's changes, and leaves them out with `--tower`.

**The report (unit):**

7. `coordinatorQuestion` is set exactly when the reminder shows; `null` when no coordinator is named,
   when this Tower is the coordinator, when the cloud does not say, with no registration, and after an
   answer; set again under a new registration.
8. It is never in a peer's `decisions` read of this Tower.

**The page (component tests, no browser):**

9. The question renders with the name and the words; absent or `null` renders nothing.
10. Allow… shows the confirming text (with "This turns remote messaging on." only while it is off) and
    moves the focus to Cancel; Cancel sends nothing; "Allow hub" sends exactly `{ answer: 'allow',
    registration, humanApproved: true, via: 'page' }` with JSON and the key headers to
    `<base>api/peer/coordinator`.
11. Deny sends `{ answer: 'deny', registration, humanApproved: true, via: 'page' }`.
12. Nothing else in the panel sends that route.
13. A refusal shows Tower's message and keeps the question; an unreachable Tower says the answer may not
    have been taken; success removes the question at once.
14. The Attention label's count and the Overview include the question while it shows.
15. A page whose report lacks the field (an older Tower) shows nothing; an answer refused by an older
    Tower through the tunnel (`NOT_OVER_TUNNEL`) shows that refusal.
15a. The Peers panel through Codev Cloud says the coordinator question is the exception; at the
    machine it says nothing new. The reminder's second line still shows the command in its code face.

**The trial Tower (end to end, a stand-in cloud that names a coordinator; a scratch state folder):**

16. The question shows; Allow and "Allow hub" grant the bundle; the question goes; the coordinator's
    `machine` read of this Tower, refused before, now answers.
17. Deny records the no; the question goes; the coordinator's read stays refused.
18. A new registration asks again.

**In a browser (Playwright):**

19. At 390 px first, then 1440 px, through the prefix stand-in with the tunnel's marker: the question,
    the confirming press, the answer taken. Pictures of the question and the confirming press at both
    widths.
20. Two presses at once (two pages): each is answered by Tower in turn; the question is gone on both
    after their next read.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| An agent presses Allow (a browser-control tool) or sends the marker itself | Low | High | Rule in role texts and skill, now naming the page's buttons; the marker makes it deliberate; every answer is in Tower's log with where it came from; `afx peer coordinator deny` or `afx peer off` on the machine undoes it |
| Codev Cloud, or whoever controls it, both names a coordinator and says yes without a person | Low | High | Accepted by the owner's ruling. It was already reachable through a shell on the same address. The log line names "through Codev Cloud"; the reminder's answer and the grants show in `afx peer coordinator` and `afx peer grants` |
| A page on another site makes the owner's signed-in browser answer through Codev Cloud's address | Low | High | JSON-only body and the `CROSS_SITE` refusal on this route |
| The question leaks into what a peer reads | Low | Medium | Laid over this Tower's own page read only; a test holds it |
| The owner presses Allow by mistake on a phone | Medium | High | The confirming press restates what is granted and to whom; `afx peer coordinator deny` withdraws it |
| The owner presses Deny by mistake on a phone | Medium | Medium | Deny only narrows access. The question does not come back under this registration; the remedy is `afx peer coordinator allow`, at the machine or in a shell through Codev Cloud's address, as stated in the docs |
| A forged source: a process on this machine marks its answer as through Codev Cloud or the page | Low | Low | The record never hides a real tunnel answer; the docs say the other direction is what the request said of itself |
| The migration's number collides with another branch's | Medium | Low | Take `main` before the PR; renumber if another migration landed first |
| A stale question (the coordinator moved or was cleared) | Medium | Low | The route fetches the listing again before a yes and refuses when none is named; the grant follows the role, and the confirming words say so |
| Conflicts with #2376 and PR #2379 in the Tower page | Medium | Low | Take `main` after they merge; the change to `tower.html` is one sentence in the Peers panel's cloud note |
| Existing tests pin today's words (the reminder, Tower's log line, the Peers note) | High | Low | Updated with the words, in the same change |

## References

- Issue #2388.
- Spec 2125 (`codev/specs/2125-messaging-between-towers-accep.md`): the coordinator, the question, the
  reminder, the yes bundle, and the tunnel refusal this reverses.
- Spec 1967 (`codev/specs/1967-tower-to-tower-messaging-stage.md`): grants, the switch, Decision 9 (the
  human flag is a convention).
- Spec 2045 and Issue #2060: the Machine view and its Attention tab.
- Spec 2294 (the stuck overlay on the Attention report), Spec 2296 (notifications).
- #1370, #1586: the tunnel marker and the stamped key.
- #2376, PR #2379: the Tower page changes to take first.
