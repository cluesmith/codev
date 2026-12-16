# Specification: Connecting to Codev Cloud gives the account's coordinator its access, with no question

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
Keep implementation phases, file paths, code, and "first we will… then we will…"
out of the spec — those belong in codev/plans/<id>-*.md.
-->

Issue: #2402. It changes Spec 2125 (the account's coordinator, mail accepted at connect, reads
between Towers), which is merged on `main` and in no release yet. Where this spec is silent, Spec
2125 governs; "2125 section N" means that spec's section.

Examples name the account's coordinator `alpha` and the machine being connected `beta`.

## Problem Statement

Spec 2125 made the account's coordinator wait for a person at each machine. The coordinator is the
one Tower of an account that Codev Cloud names as the home of the agent looking after all the
owner's machines. Under 2125, connecting a Tower asks a question, and until a person at that machine
answers yes, the coordinator can neither message nor read it. Off a terminal, connect refuses and
exits non-zero. A Tower connected before 2125 shows a reminder until a person runs a command on it.

The owner's direction (issue #2402, first paragraph) is that **connecting is the yes**. The person
who connects a Tower has already chosen the account, and only that account's signed-in owner can
name its coordinator. The question has a catch: the agent meant to look after the owner's machines
can do nothing on a machine until the owner has gone to that machine. This replaces two decisions of
Spec 2125, "consent stays on the machine" and "nothing turns itself on at upgrade", and the
two-button question of #2388 (PR #2400, which will not merge).

Who is affected: an owner with several Towers on one Codev Cloud account and one coordinating
agent. Every Tower that connects, or is already connected, changes behaviour. That includes released
Towers: Spec 2125's question is in no release, but a Tower connected under Codev 4.0.0 that upgrades
to this version changes in two ways (see "After an upgrade"):
- when its account names a coordinator, the coordinator gets the default;
- its untouched remote-messaging switch reads on, so Tower grants a person made before ever turning
  messaging on start to count.

## Current State

What exists on `main`, read in the source for this spec.

- **The switch.** `remote_messaging` (0 or 1) and `remote_messaging_changed_at` live in the one
  `peer_settings` row. A missing row, or 0, reads as off. `remote_messaging_changed_at` is null
  until a person (or, for off, anyone) changes the switch. So 0 with a null time means nobody ever
  touched it, and 0 with a time means it was turned off. Turning on needs
  `--a-human-explicitly-approved-this` and is refused through Codev Cloud's tunnel. Turning off
  needs nothing. Asking for the state the switch is already in writes nothing. Every reader goes
  through one function: the receiver, discovery, the sender, the outbox, the switch stated in the
  tunnel's `auth`, the routes and the displays.
- **The role's grants.** `peer_grants` rows whose subject is `coordinator`, each bound to the
  registration it was made under (`listingScope`: Codev Cloud's server URL and this Tower's id). A
  yes writes the **yes bundle** (`COORDINATOR_BUNDLE`): `mail` to `every-architect` in `deliver`,
  `read`, `read-decisions`. `afx peer grant --coordinator …` writes any role grant. `afx peer revoke
  --coordinator …` removes some. A request is admitted when its verified statement is `sameOwner`
  and names the sender in `fromTowerRoles`, and a stored role grant under the current registration
  covers it (2125 section 2, check 3). One function decides which grants are considered, and the
  receiver, discovery, reads and held-mail delivery all use it.
- **The answer.** `peer_settings.coordinator_answer` (`allow`, `deny` or `grant`), its time, and
  the registration it was given under. A no is recorded only when a person gives it (at a terminal,
  or with the flag). An agent running `afx peer coordinator deny` removes the role's grants and
  records nothing.
- **Connect** reads the peer listing with the new key, waits up to 10 seconds for the running Tower
  to take up the new registration, then follows 2125 section 5's table: it asks the question at a
  terminal; off one it refuses and exits 1 unless `--allow-coordinator
  --a-human-explicitly-approved-this` or `--deny-coordinator` was given.
- **The reminder** ("The account's coordinator (alpha) may not message or read this Tower. A person
  at this machine allows it with: afx peer coordinator allow") appears in `afx tower status`,
  `afx peer list`, `afx peer coordinator`, `codev doctor` and the Peers panel, until a person
  answers under the current registration.
- **The Peers panel** (on the Tower page's Machine tab) is read-only. It marks the coordinator, says
  what it may do here, and shows the reminder.
- **The route.** `POST /api/peer/coordinator` (`allow` or `deny`) is refused through the tunnel
  entirely. It reads any body, whatever its declared media type.
- **Role texts, templates, skills and the command reference** say the coordinator question is a
  person's alone, in both trees and in the byte-identical twins.

## Desired State

### The rule

**What the account's coordinator may do on this Tower** is decided by one rule, in one place, that
every admission and every display reads. Under the registration this Tower holds now:

| Case, first that applies | What the role may do here | Why, as displays say it |
|---|---|---|
| This Tower holds no registration | nothing | not connected |
| A no (`deny`) is recorded under this registration | nothing | `turned off at this machine on <time>` |
| Any other answer (`allow` or `grant`) is recorded under this registration, or any role grant is stored under it | **exactly what is stored** under this registration; nothing stored means nothing. Never widened | `as set at this machine on <time>` |
| Otherwise: no answer recorded and nothing stored under this registration | the yes bundle, **not stored** | `by connecting to Codev Cloud` |

- `<time>` is when the answer was recorded. For stored grants without a recorded answer, it is when
  they were last written. It is printed as a person reads it, the date and the minute in UTC:
  `2026-12-16 18:30 UTC`. (`afx peer log` keeps ISO 8601.)
- The bundle is given only while this registration has no answer and no stored role grant. As soon
  as a choice is made at this machine, what is stored decides, and nothing falls back to the
  bundle. A grant that stops existing does not bring it back: a workspace removed, or a revoke of
  everything after a yes.
- Nothing is written at connect, at upgrade, or when the role moves, so there is no half-written
  state.
- The rule decides **which grants count**. Everything else about a request is unchanged and comes
  before the rule:
  - each request is admitted only on its own verified statement: `sameOwner`, and `coordinator` in
    `fromTowerRoles`, never on the remembered holder;
  - the switch is checked first, then `sameOwner`, then the grants (2125 section 2);
  - for mail, hold wins across every grant that covers it.
- Held mail that arrived from the coordinator is re-checked at delivery by the same rule (2125's
  withdrawal rule). A no, or a revoke that narrows the role, moves such rows to held for release in
  the same transaction. A message a person released stays released.

**A no is to the role, not to a Tower.** It holds when the role moves to another Tower, and when the
role is taken away and given again. It is bound to the registration (Codev Cloud's server and this
Tower's id). So it holds across restarts, upgrades and `--reauth`, which keeps both. A new
registration (another account, another server, or a new Tower id) is a new connect: it starts from
the bundle again, and connect says so.

### The switch

A switch nobody ever touched reads **on**; it is not "turned off".

| Stored | Reads |
|---|---|
| `remote_messaging` 1 | on |
| `remote_messaging` 0, `remote_messaging_changed_at` set | off: turned off, and off always wins |
| `remote_messaging` 0 with no time, or no `peer_settings` row | on |

- Every reader of the switch reads this rule, through the one function they all use today. That
  includes the switch stated in the tunnel's `auth`, so Codev Cloud learns the switch is on at the
  next connect with nothing written.
- **Turning off always records.** `afx peer off` (and `PUT /api/peer/switch` with `off`) on a
  switch nobody touched writes 0 with the time, withdraws held remote mail, and reports `off` to
  Codev Cloud, as a change from on. Turning on a switch that already reads on changes nothing and
  writes nothing.
- The switch belongs to the Tower, not to a registration: a switch turned off stays off when the
  Tower connects again, under any registration.
- Turning messaging on this way gives no other Tower anything a person did not grant it. Grants to
  ordinary Towers are unchanged: a person gives each one. A Tower grant a person made while the switch
  was off counts from then on, as it would after `afx peer on`.
- With the switch on, this Tower also sends (one switch covers both directions, as today). The
  receiving Tower still decides what it accepts.

### Connecting

`afx tower connect`, in every form (browser, `--headless`, re-registration, `--reauth`), asks
nothing about the coordinator and exits 0 once the connection is made, at a terminal or off one.
After the key is written and Tower is signalled, it prints **one line** about the coordinator. As
today, it reads the peer listing with the new key to name the coordinator. It asks the running
Tower, under the registration just written (the existing 10-second take-up wait), what the rule
gives and how the switch reads.

The line is built in this order:

1. **The listing names this Tower.** `This Tower is your account's coordinator.` Nothing more.
2. **The running Tower cannot say.** It is not running, it is older than this version, or it did
   not take up the registration in time. Then the line is:

   `Tower here cannot say yet what the account's coordinator may do here (<reason>). Once it can, see: afx peer coordinator. To turn it off for this machine: afx peer coordinator deny`

   `<reason>` is one of `it is not running`, `it is older than this command: restart it`, or `it
   has not taken up the new registration`. This holds whatever the listing said, including when
   the listing could not be read.
3. **Otherwise**, the sentence every display uses (below): its subject from the listing, what the
   role may do and why from the running Tower's rule, then the turn-off command, or the undo
   command when the role is denied. When the switch reads off, the switch note follows on the
   same line. At connect, the why `by connecting to Codev Cloud` is left out, since the line is
   printed by the connect itself; the other whys stay. The subject:

   | The listing | Subject |
   |---|---|
   | Names a coordinator | `The account's coordinator (alpha)` |
   | Names none, does not speak of roles, or the cloud has no relay | `Your account has no coordinator yet. One named later` |
   | Cannot be read | `Could not learn whether your account has a coordinator (<why>). Whichever Tower it names` |

   Examples:
   - Fresh connect, coordinator named: `The account's coordinator (alpha) may message every architect here and read this Tower. To turn it off for this machine: afx peer coordinator deny`
   - None named yet: `Your account has no coordinator yet. One named later may message every architect here and read this Tower. To turn it off for this machine: afx peer coordinator deny`
   - A `--reauth` after a no, with the switch also off: `The account's coordinator (alpha) may not message or read this Tower: turned off at this machine on <time>. A person at this machine turns it back on with: afx peer coordinator allow. Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this`

- **`--deny-coordinator`** at connect is kept. It turns the coordinator off under the registration
  just written: one call to the running Tower, naming that registration, after take-up.
  - It needs the running Tower, so it is refused **before sign-in** when Tower is not running here:
    `Tower is not running here, so the no could not be recorded. Start Tower, then connect again
    with --deny-coordinator.`
  - If the call fails after the connection is made (Tower stopped, did not take up the registration,
    refused, or is older), connect says the coordinator was **not** turned off, names
    `afx peer coordinator deny`, and exits 1. The connection stands.
- **`--allow-coordinator` is removed**, and so is connect's `--a-human-explicitly-approved-this`,
  which existed only for it. Undoing a no is `afx peer coordinator allow`, at the machine, by a
  person. Since Spec 2125 is in no release, no released script passes either option.
- Nothing else connect did changes: sign-in, the key, `cloud-config.json`, signalling Tower and the
  existing lines.

### Turning it off, and back on

| Command | What it does | Who |
|---|---|---|
| `afx peer coordinator` | Who the coordinator is (as this Tower last learned it), what it may do here and why, and how the switch reads. No call to Codev Cloud | Anyone |
| `afx peer coordinator deny` | Records a no under this registration, removes every stored role grant (under any registration), and withdraws held mail they admitted. No confirmation and no flag: it only takes access away, and an unrecorded no would undo itself under a default of yes | Anyone, agents included |
| `afx peer coordinator allow` | Records a yes (`allow`) under this registration, which clears a no. It stores whatever of the bundle is missing among the role's grants under this registration, as under Spec 2125, and removes nothing. It does **not** turn the switch on: off always wins, and `afx peer on` is its own act | A person. At a terminal it asks to confirm (below); off a terminal it needs `--a-human-explicitly-approved-this`. Refused through the tunnel |
| `afx peer grant --coordinator … --a-human-explicitly-approved-this` | Gives the role what it names. While the role has the default (no answer, nothing stored under this registration), the bundle is stored first, in the same transaction, so granting more never takes the bundle away. Records `grant`, which clears a no | A person, as today |
| `afx peer revoke --coordinator …` | Takes from the role what it names. While the role has the default, the bundle is stored first, in the same transaction, and the named grants removed from it, so a narrowing holds. If nothing is left, or nothing was named, it records a no and removes what is stored. Otherwise it records `grant`. **With a no recorded, it stores, removes and records nothing, and the role stays denied**: it is refused `NOT_FOUND` with the denied sentence, so a revoke can never clear a no | Anyone, as today: it only takes access away |

- **`allow`'s confirmation** at a terminal, answered as today (only `y` or `yes`, in any case, is a
  yes; Enter, anything else and end of input change nothing):

  ```
  Turn the account's coordinator back on here? It may then message every architect here and read this Tower. [y/N]
  ```

  On a no it says `Nothing was changed.` and exits 0. Off a terminal without the flag it is refused:
  `Turning the account's coordinator back on is a person's decision. A person runs it at a terminal: afx peer coordinator allow (off a terminal, with --a-human-explicitly-approved-this)`.
- **`allow` while the switch reads off** prints, after what the coordinator may do, one line saying
  the access is not working yet: `Remote messaging is off on this Tower, so the account's
  coordinator is still refused. A person turns it on with: afx peer on --a-human-explicitly-approved-this`.
  (`afx peer on` needs its flag at a terminal too, as today.)

- Every command above but `afx peer coordinator` needs a registration (a no or a choice is bound to
  one). With none:
  `This Tower is not connected to Codev Cloud: there is no account's coordinator to change here.`
- `allow` and `grant --coordinator` no longer require the latest listing to name a coordinator.
  The bundle already belongs to a coordinator named later, so a choice made before one is named is
  as meaningful as the default.
- `deny` and `allow` print what the coordinator may do now, with why, in the words of the display
  table below. `deny` also gives the undo command. Both say when the switch reads off. `deny` also
  says how many released messages from the coordinator still wait (unchanged).

### What every display says

One sentence, from the rule: `<subject> <may sentence>: <why>.` Then, unless the role is denied,
the turn-off command. When it is denied, the undo command instead.

- `<may sentence>` is the existing sentence (`maySentence`) built from what the rule gives:
  - for the bundle, `may message every architect here and read this Tower`;
  - for grants set at this machine, what they allow, for example `may read this Tower; may not
    message it or read decisions`;
  - for nothing, `may not message or read this Tower`.

- `<subject>`:
  - `The account's coordinator (now alpha)` when the listing names one;
  - `Your account has no coordinator yet. One named later` when it names none;
  - `This Tower is your account's coordinator.` stands alone when it is this Tower.
- `<why>`: `by connecting to Codev Cloud`, `as set at this machine on <time>`, or `turned off at
  this machine on <time>`.
- The turn-off command: `To turn it off for this machine: afx peer coordinator deny`.
- The undo command: `A person at this machine turns it back on with: afx peer coordinator allow`.
  Every line a person reads names the short command. The flag is for running it off a terminal, and
  the refusal off a terminal says so.
- When the switch reads off, it adds the switch note: `Remote messaging is off on this Tower:
  nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this`.
  This rewords today's `REMOTE_OFF_NOTE` (which says "a human" and leaves out the flag), wherever
  that note is printed.

Where it appears:

| Surface | Change |
|---|---|
| `afx peer coordinator` | The sentence, the commands and the switch note. The "whether a person has answered" line and the reminder go |
| `afx peer grants` | The sentence first, when connected and not itself the coordinator. Then the stored grants, as today: a stored role grant made under an earlier registration still shows as matching nothing, saying why. The bundle given by default is not listed as stored grants: the sentence says it |
| `afx peer list` | The coordinator's row says what it may do as coordinator, with why. The reminder goes |
| `afx peer log` | The sentence first, when connected and not itself the coordinator. Its rows record messages and reads exactly as today, the role's admissions marked `as the account's coordinator` |
| `afx tower status` | The reminder goes. The sentence takes its place, when connected and not itself the coordinator, with the turn-off command (or the undo command when off) and the switch note |
| `codev doctor` | The reminder goes. Nothing replaces it |
| The Peers panel | Below |

### After an upgrade

A Tower already connected changes when it runs this version, with no command and nothing
printed at that moment: Tower starts as a daemon, and no step runs at upgrade. What a person
sees first, without connecting again:

- **`afx tower status`** carries the sentence ("The account's coordinator (now alpha) may message
  every architect here and read this Tower: by connecting to Codev Cloud. To turn it off for this
  machine: afx peer coordinator deny").
- **The Peers panel** carries the same sentence and its control.
- **The release notes' upgrade part** carries the rest, in plain words, each with the command that
  turns it off:
  - when the account names a coordinator, it may now message every architect on every connected
    Tower and read it, unless a person said no on that machine or turned messaging off
    (`afx peer coordinator deny`);
  - a remote-messaging switch nobody touched now reads on, so a Tower grant a person made before
    ever turning messaging on starts to count (`afx peer off`).
  - `afx peer off` run under 4.0.0 on a switch nobody had touched wrote nothing (the switch already
    read off), so that person's choice has no record and the switch now reads on too. Running
    `afx peer off` once after the upgrade records it.
- Nothing goes on the Attention tab, and no reminder appears anywhere else.

### The Peers panel

The panel shows the coordinator, what it may do here and why (the sentence above), and **one
control** to turn it off for this machine. There is no new panel, and nothing goes on the Attention
tab.

- The Peers section is shown by the registration alone: it appears on connecting and stays hidden
  on a Tower never connected. Not by the switch, as before: an untouched switch now reads on, so it
  would show the section on every fresh Tower, with nothing in reach. A page that was quiet before
  the upgrade stays quiet.
- The control appears when this Tower is connected, is not itself the coordinator, and the role is
  not denied. It does not matter whether a coordinator is named yet: a no holds for one named later.
- Its label is **Turn off for this machine**. Pressing it asks once, inline on the panel (not a
  browser dialog):

  > Turn off the account's coordinator on this Tower? It will not be able to message or read this
  > Tower. A person at this machine turns it back on with: afx peer coordinator allow
  >
  > [Turn off] [Cancel]

- **Turn off** sends `deny`, naming the registration the panel was drawn under, so a page left open
  across a re-registration changes nothing. The panel then shows the off sentence and the undo
  command, with no control.
- It works **through Codev Cloud's address as well as locally**, since it only takes access away.
  Turning it back on stays at the machine: no control in the page does it.
- A refusal is shown on the panel in the route's words. `REGISTRATION_CHANGED` asks the person to
  reload the panel.
- The reminder goes from the panel.

### The route

`POST /api/peer/coordinator`, body `{ "answer": "allow" | "deny", "registration": { "serverUrl",
"towerId" }, "humanApproved"?: true }`:

- **Before its body is read**, a request is refused:
  - when its declared media type is not `application/json`: `415 UNSUPPORTED_MEDIA_TYPE`. The media
    type is compared case-insensitively and without its parameters, so
    `application/json; charset=utf-8` is accepted;
  - when the browser marks it as not from the same origin (`Sec-Fetch-Site` present and not
    `same-origin`): `403 CROSS_SITE`.
  A request with no `Sec-Fetch-Site`, as the CLI's is, is not refused by the second check. This is
  the reviewed pattern on the #2388 branch, written afresh on `main`. It refuses an answer that
  another website makes the owner's browser send through Codev Cloud's address, where the cloud's
  session authenticates the browser.
- `deny` is accepted locally and **through the tunnel**, with or without `humanApproved`, and
  always records the no.
- `allow` needs `humanApproved: true` and is refused through the tunnel (`403 NOT_OVER_TUNNEL`), as
  today. The CLI sends `humanApproved` after the terminal's confirmation, or with the flag.
- `registration` must be the one Tower holds now, else `409 REGISTRATION_CHANGED`. With none held:
  `409 NOT_CONNECTED`. Both are unchanged.
- The response: `{ answer, changes, removed, releasedWaiting, coordinator }`. Three fields go:
  - `recorded` (a deny always records now);
  - `switchChanged` and `cloudReport` (allow no longer touches the switch).
- `afx peer on`, `afx peer grant` (`--coordinator` included) and `allow` stay refused through the
  tunnel. `afx peer off` and `revoke` are accepted there, as today.

### Contracts that change

All of these are in `codev-types` and read by the CLI, the SDK's Tower client and the panel.

- `PeerCoordinatorResponse` (`GET /api/peer/coordinator`):
  - `bundleWhole`, `answer` and `reminder` go;
  - `access` is added: `{ "why": "not-connected" | "denied" | "this-machine" | "connecting",
    "since": <epoch ms> | null }`, the rule's case, row by row:
    - `denied` is a recorded no for the role. It says nothing of the remote-messaging switch,
      which `remoteMessaging` reports, as today.
    - `since` is the recorded answer's time when an answer is recorded under this registration.
      With stored grants and no answer, it is the latest `updatedAt` among them. For
      `not-connected` and `connecting` it is `null`.
  - `may` and `maySentence` are now computed from the rule (they were computed from stored grants);
  - `sentence` is added: the whole display line of "What every display says" (subject, may
    sentence, why, the turn-off or undo command, and the switch note when the switch reads off);
    `This Tower is your account's coordinator.` when it is; `null` when this Tower holds no
    registration. Tower composes it from the shared words, so the CLI, `afx tower status` and the
    panel print the same text.
- `PeerTowersResponse` (`afx peer list --json`; `PeerPanelResponse`, the panel's, extends it) and
  `PeerStatusResponse` (`afx status`, `afx tower status`, `codev doctor`): `coordinatorReminder`
  goes, and both gain `coordinator` (the `PeerCoordinatorResponse` above).
  - `afx tower status` takes its sentence from it.
  - The panel takes its sentence, the registration to send back, and whether to show the control.
  - `afx peer list --json` carries it too, since the panel's response extends the list's.
- `PeerGrantsResponse` (`afx peer grants --json`) gains `coordinator`, the same object.
- `PeerCoordinatorAnswerResponse`: as under "The route".
- `afx tower connect`: `--allow-coordinator` goes. `--deny-coordinator` stays, with the
  before-sign-in check above.
- No table, column or migration is added. The rule reads what already exists:
  - `remote_messaging` and `remote_messaging_changed_at`;
  - `coordinator_answer`, `coordinator_answered_at` and `coordinator_answer_scope`;
  - the role's rows in `peer_grants`.

### Rows a person made under Spec 2125

They keep their meaning under the rule. A person's earlier partial grant counts as their choice and
is not widened.

| On a Tower running a `main` build with Spec 2125 | After this version |
|---|---|
| A person said yes: answer `allow`, the bundle stored | The bundle: `as set at this machine` |
| A person said yes, then revoked part (revoke was not an answer under 2125) | Exactly what is stored: not widened |
| A person gave part with `grant --coordinator`: answer `grant` | Exactly what is stored: not widened |
| A person said no: answer `deny`, nothing stored | Nothing: off holds |
| A person said yes, then revoked everything | Nothing, `as set at this machine`: an answer is recorded and nothing is stored |
| A person gave one workspace's architects only, and that workspace was removed since | Nothing, `as set at this machine`: the answer stands, and the bundle does not come back |
| Nobody answered; the switch was never touched | The bundle, `by connecting to Codev Cloud`; the switch reads on |
| A person turned the switch off | Off: refused like every other Tower |
| Role grants stored under an earlier registration only | They match nothing (as under 2125); the bundle, `by connecting to Codev Cloud` |
| An agent ran `deny`, or a person ran it off a terminal without the flag: grants removed, no answer recorded (2125 recorded a no only with the flag) | The bundle, `by connecting to Codev Cloud`: nothing was recorded for the rule to read. Running `afx peer coordinator deny` once more records the no, since every deny records now. `main` builds only: this is in no release, so the release notes do not carry it |

### Role texts, templates, skills and the command reference

"The coordinator question is a person's" goes from every role text, template, skill copy and
command reference, in both trees and in the byte-identical twins. The release notes
(`docs/releases/UNRELEASED.md`) gain the upgrade part above. In the role texts and the rest, the
old rule is replaced by what is true now:

> Connecting a Tower to Codev Cloud lets the account's coordinator message every architect on it
> and read it. Anyone may turn that off for one machine with `afx peer coordinator deny`. Turning
> it back on (`afx peer coordinator allow`) is a person's decision: don't run it on your own
> initiative.

The command reference and the `afx` skill also state the risk plainly, in these words:

> Whoever can sign in to your Codev Cloud account, or runs the service, chooses the account's
> coordinator, and so reaches every architect on every connected Tower. The signed-in session can
> already open each connected Tower's page.

## Success Criteria

End to end, on two scratch Towers and the stand-in cloud (the existing two-Tower harness), each
with its own state and shellper directories and its own port. `gamma` and the other owner's Tower
below are Tower records at the stand-in, not further Tower processes. The stand-in originates
their requests to `beta` (`forward`), with statements MACed under `beta`'s session as the service
issues them.

- [ ] **Fresh connect, off a terminal.** `beta` starts with no registration and an empty database.
      It connects with stdin and stdout not terminals, and exits 0, printing the one line naming
      `alpha` and `may message every architect here and read this Tower`. With no other step,
      `alpha`'s message to `afx://beta/<workspace>:architect` is **delivered**, and its `machine`,
      `agents` and `decisions` reads are answered.
- [ ] **Connected before this version, untouched.** `beta` runs on a database as a Tower connected
      before this version left it: connected, nothing granted to the role, and the switch either
      never touched or turned on by a person (as Codev 4.0.0 leaves it). After the upgrade, with no
      command run on it, `alpha`'s message is delivered and its reads answered, in both cases.
- [ ] **A recorded no survives the upgrade.** The same, with a no recorded under that
      registration: refused `no-grant` after the upgrade.
- [ ] **Messaging turned off survives the upgrade.** The same, with the switch turned off (0 with
      a time): refused `remote-off` after the upgrade.
- [ ] **Deny, restart, `--reauth`, allow.**
  - After `afx peer coordinator deny`, run off a terminal with no flag, the message and the reads
    are refused.
  - They are still refused after `beta` restarts.
  - They are still refused after `afx tower connect --reauth`, whose line says turned off.
  - After `afx peer coordinator allow`, confirmed at a terminal, the coordinator is answered again.
    Off a terminal it is refused without the flag.
- [ ] **The role moves.** The stand-in gives the role to a third Tower `gamma`. `gamma`'s message is
      delivered with nothing done on `beta`, and `alpha`'s is refused `no-grant`. A no recorded
      before the move refuses `gamma` too.
- [ ] **Never admitted by the default:**
  - an ordinary Tower of the same account (no role in its statement): refused `no-grant`;
  - a Tower of another owner's account whose statement names it as that account's coordinator:
    refused `no-grant`.
- [ ] **The Peers panel**, phone width first, then desktop:
  - it shows the sentence and **Turn off for this machine**;
  - Cancel changes nothing;
  - Turn off asks once, then shows the off sentence and the undo command, and the coordinator's
    next message is refused;
  - the same works through the stand-in's tunnel address;
  - a request with `Sec-Fetch-Site: cross-site` is refused `403 CROSS_SITE`, and a form-encoded
    body `415`, both leaving the role unchanged.
- [ ] **Narrowing holds.**
  - `afx peer revoke --coordinator --read-decisions` on a Tower with the default stops the
    `decisions` read and keeps the message and the other reads, across a restart.
  - `afx peer revoke --coordinator --read` and then `--read-decisions` leaves nothing; it is
    recorded as a no.
  - A role given one workspace's architects only gets nothing, not the bundle, once that workspace
    is removed.
  - After a yes and a revoke of everything, the role gets nothing, not the bundle.
- [ ] **After an upgrade**, `afx tower status` and the Peers panel show the sentence, and nothing is
      put on the Attention tab. The release notes' upgrade part names both changes and both
      turn-off commands.
- [ ] **No question anywhere.**
  - Neither connect nor any command asks a question about the coordinator.
  - The reminder appears on no surface.
  - `--allow-coordinator` is rejected as an unknown option.
- [ ] **Wording.** Every role text, template, skill copy and command reference in both trees says
      what is true now, as above, and no file outside specs, plans, reviews and threads says the
      coordinator question is a person's. The twins stay byte-identical.
- [ ] The build passes. The unit suite passes, with the new tests below, and so do the dashboard
      browser suite and the Peers panel's Playwright tests.

## Constraints

- **The owner's direction is fixed** (issue #2402): connecting is the yes, with no question and no
  option, the same at a terminal and off one, exit 0. The issue has no "Baked Decisions" section;
  its first paragraph and its "What stays" list are treated as fixed here.
- **Unchanged from Spec 2125 (the issue's "What stays"):**
  - admission only on the request's own verified statement (`sameOwner`, the role in
    `fromTowerRoles`), never on the remembered holder;
  - never the coordinator of another owner's account, never a builder, a shell or the Machine
    Manager;
  - mail through the mailbox, the render gate and the per-agent then per-terminal locks;
  - grants to ordinary Towers given by a person;
  - `afx peer on`, `grant`, `allow` refused through the tunnel;
  - `afx peer log` recording as today.
- **No migration.** The rule reads columns and rows that already exist. The #2388 branch is not
  merged, built on or touched. Its `CROSS_SITE` and media-type checks are re-implemented on `main`.
- **Both trees.** Framework text changes in `codev/` and `codev-skeleton/`, and in the
  byte-identical twins (`CLAUDE.md`/`AGENTS.md` at the root and in both templates folders; the
  `afx` skill under `.claude/` and `.codex/` in both trees).
- **Public text** says "the account's coordinator" and names no service-side product, script or
  machine.
- **The protocol version stays 1.** Nothing on the wire changes. The cloud contract (2125's C-1 to
  C-10) is unchanged.
- **Out of scope:** `DecisionsPanel.tsx` and `StuckSession.tsx` (another builder's), and the
  way-recorded log and unreadable-config note of PR #2400.

## Assumptions

- The service side has confirmed (relayed by the architect, 2026-12-16): the role is set only in
  the owner's signed-in session, never by a key, at most one per account (2125's C-1 and C-2).
- Spec 2125 is in no release. The only Towers with 2125-era rows run `main` builds, and the table
  above covers every shape those rows take.
- The stand-in relay can do what the acceptance needs:
  - add accounts and Tower records (`addAccount`, `addTower`);
  - move the role (`setCoordinator`);
  - originate a verified request to a running Tower as if from any Tower record (`forward`, with
    `fromTowerId`), stating `sameOwner` and the record's roles as the service would. Relay calls
    between two accounts are refused at the cloud (step 5), so another owner's coordinator can only
    be stated this way.
  The harness can rewrite a database as Codev 4.0.0 left it (`rewriteAsRelease`). The plan confirms
  each.
- **Through Codev Cloud's address**, the panel's page and its `./api/peer/coordinator` call share
  one origin (`/t/<slug>/`). The cloud forwards the browser's `Sec-Fetch-Site` header to Tower:
  tunnel-borne requests in this codebase already arrive with it (the IDE cookie-forwarding tests
  of Spec 1869). So the panel's own call is `same-origin`, and another site's is not. The stand-in
  cannot prove what the live service does. The plan tests both cases on the stand-in, and the PR
  names the live service's behaviour as not checked: this work runs no Tower against the live
  service. If the service dropped the header, the JSON check alone would still refuse a form that
  another site posts, since a form cannot declare a JSON body.
- `Sec-Fetch-Site: none` (a navigation the person started) is refused too. Spec 1869's cookie path
  accepts it for a page load, but a POST from the panel is never `none`.
- The SDK's Tower client already sends its bodies as `application/json`. The plan confirms it,
  since the new check refuses anything else.

## Solution Approaches

### Approach 1: A rule over what is stored (recommended)

The role's access is computed, on every request and every display, from the registration, the
recorded answer and the stored role rows, by the table under "The rule". Nothing is written at
connect, at upgrade or when the role moves. A person's narrowing or widening stores the bundle
first (same transaction) and changes it, so the stored rows, not the default, then decide.

- **Pros:** one function to test; no migration; no half-written state; an upgrade changes behaviour
  by reading, so a downgrade reads the old way again; a no and an off are the stored facts they
  already are; 2125-era rows keep their meaning.
- **Cons:** the bundle given by default has no rows, so the grants list shows it as a sentence, not
  as rows. A narrowing must store the bundle before removing from it. Otherwise, once its answer is
  recorded, nothing would be stored and the role would lose everything, not only what was named.
- **Risk:** low. The admission change is in the one function that decides which grants count.

### Approach 2: Write the bundle at connect and at upgrade

Connect stores the bundle and turns the switch on. A migration (or a step at Tower start) does the
same for every connected Tower without a no or an off.

- **Pros:** the grants list shows real rows; admission code is untouched.
- **Cons:** a migration numbered around an unmerged branch, which the architect asked not to do.
  Writes at connect that can be half-done if Tower is not running or the call fails. Connect must
  write, so it can fail after the connection succeeded. A downgrade keeps the rows. And "never
  widened" needs a migration that tells a person's partial grant from a missing one.
- **Risk:** medium. More paths write trust.

### Approach 3: Treat the role like a Tower grant made by the cloud

Codev Cloud's statement alone admits the coordinator, with no grant model on the Tower, and a
per-Tower deny list.

- **Cons:** drops the capabilities model (the separate `read-decisions`) and the hold mode that
  2125's partial grants use, and leaves 2125-era rows meaningless.
- Rejected.

**Recommended: Approach 1.**

## Open Questions

- **Critical:** none. The issue and the architect's messages settle everything the acceptance
  criteria depend on.
- **Important (settled here with the architect, 2026-12-16):**
  - the exact words for what the coordinator may do, for why, and for the turn-off and undo
    commands, accepted with the undo named as the short command;
  - once any answer is recorded or any role grant stored under this registration, what is stored
    decides, and nothing stored means nothing (the architect's rule, closing two ways a choice fell
    back to the bundle); `allow` stores the bundle, as under Spec 2125;
  - `--allow-coordinator` removed;
  - `allow` confirms at a terminal, needs the flag only off one, and does not turn the switch on;
  - a revoke that leaves nothing is a no;
  - after an upgrade nothing prints: `afx tower status` and the Peers panel carry the sentence, and
    the release notes the rest.
- **Nice to know:** a future `afx peer log` line for each no and yes (it would need a table). Today
  the time of the answer is shown in the sentence, and Tower's own log records each.

## Test Scenarios

**Guard tests, written first and run against a deliberately wrong rule** (admit every same-owner
Tower by default; read the switch as on whatever its stored time; drop the registration from the
no) to see each fail:

1. An ordinary same-owner Tower, statement without the role, is refused `no-grant`: as mail,
   discovery, each of the three reads, and held mail at delivery.
2. A statement with the role but `sameOwner: false` is refused `no-grant`, the same four ways.
3. A no recorded under the current registration refuses the role on every path, and keeps refusing
   when the role moves to another Tower and when it is taken away and given again.
4. A no stays after Tower restarts on the same database, after a database written as a 2125-era
   Tower left it, and after a re-registration that keeps the server and Tower id.
5. A switch at 0 with a time reads off after a restart and after the upgrade; at 0 with no time, or
   with no row, it reads on.
6. `afx peer off` on a switch nobody touched writes 0 with the time, withdraws held remote mail,
   and reports `off`.

**The rule, unit by unit:**

7. Each row of the rule's table, including no registration, and each 2125-era row shape.
8. A partial set of stored grants is never widened: not by the default, not by the role moving.
   With an answer recorded, nothing stored means nothing. This covers a workspace removed under
   the role's only grant, and a yes followed by a revoke of everything.
9. `grant --coordinator --all` with the default stores the bundle and adds the grant.
   `revoke --coordinator --read-decisions` with the default stores the bundle without it.
   Revoking the rest records a no. `revoke --coordinator` with nothing named records a no.
10. `allow` clears a no, stores the bundle's missing grants, removes nothing, and does not touch the
    switch. At a terminal it asks to confirm, and only `y` or `yes` goes on. Off a terminal without
    the flag, and through the tunnel, it is refused. While the switch reads off, it prints the
    still-refused line.
11. `deny` without the flag records the no; through the tunnel it is accepted. After a no,
    `revoke --coordinator` with anything named changes nothing and leaves the role denied: no
    bundle is stored and no `grant` recorded. With no
    registration, `deny`, `allow`, `grant --coordinator` and `revoke --coordinator` are refused
    `NOT_CONNECTED`.
12. The route refuses a body declared other than JSON (`415`) and `Sec-Fetch-Site` other than
    `same-origin` (`403 CROSS_SITE`), before reading the body; with no `Sec-Fetch-Site` it is
    accepted.
13. Held mail from the coordinator is delivered under the default and moved to held for release by
    a no and by a narrowing that no longer covers it. A released message stays released.

**Connect:**

14. Each row of the connect table prints its line and exits 0. This includes off a terminal, an
    unreadable listing, Tower not running, an older Tower and no take-up.
15. `--deny-coordinator`:
    - refused before sign-in when Tower is not running;
    - records the no when Tower is running;
    - exits 1, saying it was not turned off, when the call fails after the connection.
16. `--allow-coordinator` is an unknown option.

**Displays:** the sentence, the commands and the switch note on `afx peer coordinator`,
`afx peer grants`, `afx peer list`, `afx peer log` and the panel; no reminder on any surface,
`codev doctor` and `afx tower status` included.

**End to end:** the success criteria above, on the two-Tower harness. The panel is checked in
Playwright at phone width and at desktop width, with screenshots saved in the review folder.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The default admits an ordinary Tower or another owner's coordinator | Low | High | The rule only adds the role's grants when the verified statement names the role and `sameOwner` is true, both checked before it. Guard tests 1 and 2 cover every path, first against a wrong rule |
| A no or an off stops holding after an upgrade, a restart or `--reauth` | Low | High | Both are stored facts the rule reads; nothing rewrites them. Guard tests 3 to 6 and the end-to-end criteria. Not covered, `main` builds only: a 2125 deny that recorded nothing (an agent's, or one without the flag) has nothing to hold; "Rows a person made under Spec 2125" names it and its remedy, `afx peer coordinator deny` once more |
| A choice made at this machine falls back to the bundle, or a narrowing takes more than it names | Medium | Medium | Once an answer is recorded or a grant stored, what is stored decides and nothing stored means nothing; a narrowing stores the bundle first in the same transaction; a narrowing to nothing is a no. Tests 8 and 9 |
| An upgraded 4.0.0 Tower changes without a word: the coordinator's default, and an untouched switch reading on, so a Tower grant made before messaging was ever on starts to count. A person who ran `afx peer off` under 4.0.0 on an untouched switch left no record (4.0.0 wrote nothing when the switch already read off), so their switch reads on as well | Medium | Medium | The release notes' upgrade part names both, each with the command that turns it off, and tells whoever ran `afx peer off` under 4.0.0 to run it once more, which now records; `afx tower status` and the Peers panel carry the sentence; connect's line says it. Nothing reaches an architect without a grant a person made or the role; `afx peer off` turns the switch off and it holds. The switch also gates sending: with it on, an agent here may message or query the owner's other Towers with no act at this machine, where `afx peer on` was needed before. Each receiving Tower still refuses what no grant or role covers |
| Another website makes the owner's browser turn the coordinator off through Codev Cloud's address | Low | Low (it only takes access away, and a person undoes it) | The JSON and `CROSS_SITE` checks before the body is read. Test 12 |
| Whoever controls the Codev Cloud account, or the service, reaches every architect on every connected Tower | Inherent | High | Stated plainly in the docs. The signed-in session can already open each connected Tower's page. Any one machine can turn it off with `afx peer coordinator deny` |
| Stale words survive in one of the many doc copies | Medium | Low | A repo-wide grep across both trees and the twins before the PR, and a test that the twins are identical |

## References

- Issue #2402 and the architect's messages of 2026-12-16
- Spec 2125, `codev/specs/2125-messaging-between-towers-accep.md`, sections 2 to 5, and its review
- Spec 1967 (the Tower half of messaging between Towers) and Spec 1940 (its design)
- Issue #2388 and PR #2400: the `CROSS_SITE` and media-type checks only
- `codev/resources/arch.md`, Agent Farm Internals (the inbox and the render gate)
