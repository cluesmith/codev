# Specification: Remote messaging reaches the Machine Manager

## Problem Statement

Mail between a person's Towers reaches architects and builders only. Spec 2041 reserved the
address of another Tower's Machine Manager (`afx://<tower>/manager`) and parsed it, but every
part of the path refuses it on purpose: the sending Tower refuses it as text, a payload carrying
it is refused `not-addressable`, no grant can name it (`NOT_GRANTABLE`), and the Machine Manager
itself may not send to another Tower at all.

On a machine that holds little else (a fresh headless box a workspace was just moved to), the
Machine Manager is the first agent the person meets, and the agents on their other Towers, above
all the account's coordinator, cannot write to it. The coordinator can reach it today only by a
detour: write to an architect there and ask it to pass the message on.

The owner has decided (issue #2105, the maintainer's design comment of 2026-12-18) that an agent
on one Tower, and the account's coordinator in particular, must be able to write to another
Tower's Machine Manager directly and get an answer back. Spec 2041 left this out as "not yet",
not for a danger it found.

## Current State

- **Address.** `afx://<tower>/manager` parses (`@cluesmith/codev-sdk/address`, Spec 2041) to
  `{ kind: 'machine-manager', tower }`. The sending Tower refuses it at check 0 (`address`):
  "The Machine Manager on <tower> … cannot be reached from another Tower yet".
- **Sender.** A send whose sender is the Machine Manager is refused at check 0 with "The Machine
  Manager sends to agents on this Tower only in this version". Its payload sender address would be
  `null`: `senderAgent('manager')` gives none.
- **Payload.** The wire's address rule (`readWireAddress`, `peer/contract.ts`) admits only
  addresses that name a workspace (`architect`, `id`). `{ "kind": "machine-manager" }` as `to` is
  refused `not-addressable`; as `from` it is `malformed`. `{ "kind": "site-manager" }` (Codev
  4.0.0's name, Issue #2126) is refused `not-addressable` with a detail saying the sender is older.
- **Grants.** `peer_grants.scope` is one of `front-door`, `architect`, `architects`,
  `every-architect`, `all`. `afx peer grant <tower> manager` is refused `NOT_GRANTABLE`. The
  receiver's held-mail re-check (`remoteMailAllowed`) answers "no" for any machine-scope row.
- **Coordinator.** By the rule in `peer/coordinator-access.ts` (Spec 2402), the account's
  coordinator gets, under the registration this Tower holds: nothing when denied or not connected;
  exactly the role grants stored under it once a choice was made at this machine (`allow`, `deny`,
  `grant` recorded, or any role grant stored); otherwise the unstored yes bundle (mail to every
  architect, delivered; the `machine`/`agents` reads; the `decisions` read). Every display prints
  one sentence built from those grants, for example "The account's coordinator (now devvm) may
  message every architect here and read this Tower: by connecting to Codev Cloud. To turn it off
  for this machine: afx peer coordinator deny".
- **Discovery** (`afx peer show <tower>`) lists only workspace addresses. An address that does not
  fit the wire's rule makes an older asker refuse the whole answer, so a Machine Manager entry
  cannot simply be added to `addresses`.
- **Role text.** `codev-skeleton/roles/machine-manager.md` says "Sending to another Tower
  (`afx://…`) is not available to you in this version." `codev/roles/` has no copy: our instance
  resolves it from the skeleton.
- **The database.** Enumerated columns carry no CHECK (`db/schema.ts` PEER_SCHEMA; enforcement
  is `peer/store.ts`'s), so a new scope value needs no change to any table's shape.

## Desired State

What a person can do when this is done:

1. From an architect or the Machine Manager on Tower A:
   `afx send afx://<tower-b>/manager "…"` is delivered into Tower B's Machine Manager through its
   mailbox and render gate, under B's grants. The message arrives with the REMOTE header naming the
   sender by its full address and a last line that is the reply command; the Machine Manager's
   answer comes back through it.
2. The account's coordinator needs no new step on a Tower that already said yes to it, or that left
   it at the default it got by connecting.
3. A person can let one other Tower write to the Machine Manager here, and take that back, alone:
   `afx peer grant <tower> manager [--hold] --a-human-explicitly-approved-this` and
   `afx peer revoke <tower> manager`.

### The address, and who may send to it

- **Recipient address.** `afx://<tower>/manager`, the form Spec 2041 parses. On the wire it is the
  payload address `{ "kind": "machine-manager" }`, exactly one key.
- **Senders (rule on the sending Tower).** An architect, or the Machine Manager. A builder is
  refused under the builder rule (`builder-rule`, check 8), with: "A builder cannot write to the
  Machine Manager on <tower>. Ask your architect to send it: afx send architect "…"". Nothing is
  stored or sent. A sender with no agent identity (a cron task, a page relaying the
  owner) is the owner's own tool, not an agent, and is let through as it is for every other address
  on another Tower today; its message carries `from: null` and the Machine Manager is told there is
  no reply address. This is the builder rule's shape: within one Tower, sender identity is a rule
  for agents, not a security boundary (any process of the owner's can claim an identity). The
  security boundary is the receiving Tower's grant.
- **The Machine Manager as sender.** It may send to `afx://<tower>/<workspace>:architect[:<name>]`
  and to `afx://<tower>/manager`, under the receiving Tower's grants. A send from it to a builder
  (or any `<workspace>:<id>`) on another Tower is refused at check 0 (`address`), saying it writes
  to architects and Machine Managers on other Towers. Its own address on the wire is
  `{ "kind": "machine-manager" }`, which the recipient writes `afx://<tower>/manager`.
- **Its mail waiting on this Tower.** An outbox row's sending workspace is `NOT NULL`; for the
  Machine Manager it keeps the value the send route already gives a sender with no workspace
  (`unknown`), and the row is told apart by its stored sender address, `manager`, which no other
  sender can have (`manager` is never an agent id). A notice about it after the send returned (a
  late refusal, `peer-too-old` included) goes to the Machine Manager's own mailbox (machine scope),
  never to a workspace. `afx inbox` in its terminal lists its messages waiting for a peer
  (`GET /api/peer/outbox?scope=machine`), and no workspace's list or count includes them.

### Grants

- A new mail scope, **`manager`**, written as the bare word `manager` among a grant's addresses. It
  covers this Tower's Machine Manager and nothing else. Like `all` and `every-architect` it names no
  workspace and no architect. Its mode is `deliver` (default) or `hold` (`--hold`). A grant is a
  person's decision: `--a-human-explicitly-approved-this` off a terminal, as for every grant.
- **No other scope covers the Machine Manager**: not `--architects`, `--workspace`, a front door,
  an architect, or `--all`. A grant made before this version never widens. `--all`'s help keeps
  saying "every architect and builder".
- `afx peer revoke <tower> manager` removes that grant alone. `afx peer revoke <tower>` with no
  recipients removes every grant for the Tower, this one included, as it does today.
- `manager` is a bare word among a grant's addresses, so one command may name it beside others:
  `afx peer grant b manager codev:architect` makes two grants, as two addresses do today.
- The coordinator: `afx peer grant --coordinator manager …` and `afx peer revoke --coordinator
  manager` work the same way. A revoke while the role is at its default stores the bundle first and
  then removes `manager`, as every narrowing does today.
- `afx peer grants` shows it as `manager` (the Machine Manager), with its mode. `afx peer list`
  shows it among what the Tower may message here.
- `NOT_GRANTABLE` still answers addresses no grant can name (a builder, a shell). The words that
  list what a grant can name gain "this Tower's Machine Manager (manager)".

### The account's coordinator

The coordinator's access covers the Machine Manager:

- **The yes bundle gains a fourth grant**: role, mail, scope `manager`, `deliver`. A Tower at the
  default (`connecting`) is covered by reading, with nothing written. `afx peer coordinator allow`
  stores the four.
- **A Tower that already answered yes is covered without being asked again.** One forward data
  migration of global.db (version 36 → 37), in one transaction with its marker:
  - **Sources:** the stored role grants (`subject = 'coordinator'`) of mail to every architect
    here: scope `every-architect` or `all` (`all` covers every architect too, so a role that was
    given more is not given less).
  - **Write:** at most one row. `peer_grants` keys a role grant without its registration (the
    registration is a column, not part of the key), so the role holds at most one grant of each
    scope, and so at most one `manager` grant. When sources exist and no role `manager` grant is
    stored, it writes one role grant of mail, scope `manager`, under the registration of the most
    recently updated source (the one most likely to be the registration Tower holds now; a grant
    under another registration matches nothing, as every stale role grant does). Its mode is
    `hold` if any source under that registration is `hold`, else `deliver` (hold wins, as in the
    matcher). Its created time is the earliest of those sources' and its updated time the latest,
    so the date the sentence prints ("as set at this machine on …", the latest updated time among
    stored grants) stays the date the person chose.
  - **Nothing else:** it deletes nothing, changes no existing row, and never touches a Tower grant
    (`subject = 'tower'`), the recorded answer, or any other table. A narrower role grant (one
    workspace, one architect) is not a source: it never said "every architect", so it does not
    widen.
  - **Idempotent:** gated on its marker like every migration, and its insert writes nothing when a
    role `manager` grant is already stored, so running its body twice writes nothing the second
    time. It logs how many rows it added (`[info] Gave the account's coordinator the Machine
    Manager beside every architect: N grant(s) (Issue #2105)`).

  Why: the coordinator could already reach the Machine Manager by writing to an architect here and
  asking it to pass the message on; with mail to every architect stored, it could do that through
  any of them. Direct mail removes the detour. It also removes that architect's judgement from the
  path, which is why the Machine Manager's role text says a message from another Tower is direction
  to weigh, never a gate or a person's approval.
- `afx peer coordinator deny` removes it with the rest (a no gives the role nothing). `afx peer
  revoke --coordinator manager` removes it alone.
- **The words** (built from the grants, so every display changes together). `may.message` is
  composed by one rule:
  1. The phrases of the role's mail grants other than `manager` are made and joined with `, ` as
     today (for example `every architect here`, `everything here`, `codev:architect:local`, each with
     ` (held for release)` under a hold). Call that joined text O.
  2. The `manager` grant's phrase is M: `the Machine Manager here`, or
     `the Machine Manager here (held for release)` under a hold.
  3. No `manager` grant: O, as today. No other mail grant: M. Exactly one other phrase, the
     every-architect grant, in the same mode as `manager`: merged, `every architect and the Machine
     Manager here` (with ` (held for release)` under a hold). Otherwise: `O and M`.

  So the bundle reads "may message every architect and the Machine Manager here and read this
  Tower"; `all` with `manager` reads "may message everything here and the Machine Manager here";
  one architect with `manager` reads "may message codev:architect:local and the Machine Manager
  here"; every architect delivered and the Machine Manager held reads "may message every architect
  here and the Machine Manager here (held for release)". This one sentence is printed by `afx tower
  connect`, `afx peer coordinator`, `afx peer list` (also its "As the account's coordinator: …"),
  `afx peer grants`, `afx tower status` and the Peers panel on the Tower page. The fixed texts that
  say what a yes gives (`afx peer coordinator allow`'s confirmation and its `--help`) say "every
  architect and the Machine Manager here".
- `codev doctor` says nothing about the coordinator today, so there is nothing to reword there.

**What a person who upgrades sees**, by case, and nothing is asked again:

| The coordinator here before | After the upgrade |
|---|---|
| At the default (connected, nothing chosen) | The sentence says "…may message every architect and the Machine Manager here and read this Tower: by connecting to Codev Cloud". Nothing is stored. |
| Answered yes (`allow`), or granted the role `--architects` | `afx peer grants` lists one more role grant, `manager`, in the same mode; the sentence says "…every architect and the Machine Manager here…: as set at this machine on <the same date>". |
| Granted the role `--all` | One more role grant, `manager`, in the same mode; the sentence says "…everything here and the Machine Manager here…", same date. |
| Granted the role something narrower (one workspace, one architect, reads only) | Unchanged. |
| Answered yes, then revoked every role grant | Unchanged: nothing stored, so nothing is added; "may not message or read this Tower". |
| Turned off (`deny`) | Unchanged: "may not message or read this Tower". |
| Not connected | Unchanged: no sentence. |

Tower grants are unchanged in every case. Where it is seen: `afx peer coordinator`, `afx peer
list`, `afx peer grants`, `afx tower status`, the Peers panel, and the next `afx tower connect`.

**A person who goes back a version** after the migration has run: the build before this one cannot
read a `manager` scope (its store throws on a value outside its list), so on that Tower every read
of the grants fails (remote requests go unanswered and senders retry; `afx peer grants`, `afx peer
list`, `afx peer coordinator` and the Peers panel answer with an error). Nothing is lost: the rows
stay, and Tower runs otherwise. Recovery: go forward to this version again; or, before going back,
remove the `manager` grants with `afx peer revoke --coordinator manager` and `afx peer revoke
<tower> manager`. The PR and release note say this, checked against the build before this one.

### Delivery on the receiving Tower

Through the mailbox and the render gate, as for an architect (Spec 1313); never written to the
terminal directly. In the contract's step order (section 5):

- **Step 12, the payload.** `{ "kind": "machine-manager" }` fits as `to` and as `from`.
  `{ "kind": "site-manager" }` is still refused `not-addressable`; its detail becomes "the sending
  Tower is older: it names the Machine Manager by Codev 4.0.0's kind, site-manager. Update the
  sending Tower" (the old detail said no version could message one, which is no longer true).
- **Step 13, the recipient.** This Tower runs no Machine Manager, or it is off: refused
  `no-such-agent`, with the detail the local send gives ("this Tower runs no Machine Manager", or
  "is off on this Tower … afx manager start"). Mail is never held where nothing will deliver it.
  Otherwise it is found, running or not.
- **Step 14, the grant.** Only a `manager` grant among those considered (check 3: the sending
  Tower's, plus the role's when the statement names the coordinator) admits it. None: `no-grant`.
  A hold among them: held for release.
- **Step 15, the limits.** The same per-peer limits as all mail.
- **Step 16, persist then one gate attempt.** The row is machine scope (no workspace), agent
  `manager`, with the remote sender kept as for any remote row. Answers: `delivered`; `held` with
  the gate's reason as for any remote message (`busy`, `no-profile`, `no-live-pty`) when its prompt
  is not clear or it is not running (starting, stopped, failed, not ready, not signed in), with the
  Machine Manager's hold note (`machineManagerHoldNote`) as the answer's `detail` when it is not
  running; `held`, `held-for-release` under a hold grant. A Tower of this version never answers
  `malformed` or `not-addressable` to a message for its Machine Manager that this version built,
  whatever state the Machine Manager is in (see Two versions).
- **Held mail** to it is re-checked at each delivery as all remote mail is (switch on, a covering
  grant in `deliver` mode, the role's counted under the roles the row recorded), so a revoke or the
  switch turned off moves it to held for release. `afx inbox` lists it; `afx inbox release` (a
  person's) releases it.
- **The frame.** `### [REMOTE, your Tower · afx://<sender-tower>/<sender address> → manager | <time>] ###`,
  the body, and the footer `(reply: afx send afx://<sender-tower>/<sender address> "…")`. The
  Machine Manager may write to every sender it can get mail from (an architect or a Machine
  Manager), so its reply line is always the sender's address. With `from: null` the footer says
  there is no reply address, as today.
- An architect that receives from another Tower's Machine Manager sees
  `### [REMOTE, your Tower · afx://<tower>/manager → <architect> | <time>] ###` and
  `(reply: afx send afx://<tower>/manager "…")`.

### Two versions

The Machine Manager's address can be carried only when both Towers run this version.

- **This Tower sends, the receiving Tower is older.** An older receiving Tower answers a payload
  that carries `{ "kind": "machine-manager" }` with `refused`: `not-addressable` when it is the
  `to` (a Tower since Spec 2041), `malformed` otherwise (an older Tower, or a `from` it cannot
  read). A Tower of this version never gives either answer to a payload this version builds: its
  encoder and reader are one module and are tested to agree. So when a message carrying the
  Machine Manager's address is refused `malformed`, or refused `not-addressable` with the Machine
  Manager as `to`, this Tower refuses the send with a new reason, **`peer-too-old`**, refused by
  `peer`: "<tower> runs a Codev too old to carry the Machine Manager's address. Update Codev on
  <tower>; nothing was delivered." The outbox row is resolved `refused` with that reason, the
  sender is told as for any refusal (at once, or by the late-end notice), and the record keeps it.
  Nothing is dropped, and nothing is rerouted to an architect.
- **The other Tower sends and is older.** Its own code refuses before sending, in its own words
  (Spec 2041's "cannot be reached from another Tower yet", or for its Machine Manager "sends to
  agents on this Tower only"). This version cannot change an older Tower's words; updating that
  Tower is the fix, which the release note says.
- **Discovery.** A Tower of this version always states `manager` in its discovery answer (below).
  An answer without it comes from an older Tower, which cannot carry the address: `afx peer show`
  says so with `peer-too-old`. An older asker ignores the field (unknown fields are dropped).

### Reads and lists

- **Discovery answer** (contract section 6, kind `query`, `what: "addresses"`): a new top-level
  field, always present from a Tower of this version, never trimmed by truncation:
  - `"manager": { "reach": "yes", "live": <boolean> }` when the asker's grants (check 3) admit mail
    to the Machine Manager and step 13 finds it; `live` is whether it has a live terminal now;
  - `"manager": { "reach": "no", "reason": "no-grant" }` when no grant admits it;
  - `"manager": { "reach": "no", "reason": "no-such-agent" }` when a grant admits it but this
    Tower runs none or it is off.

  The Machine Manager is never put in `addresses`, which an older asker would refuse whole.
- **`afx peer show <tower>`** lists `afx://<tower>/manager` (with `live`) after the other addresses
  when the answer says `reach: "yes"`, and a reachable Machine Manager counts as something this
  Tower may message: "Nothing on <tower> that this Tower may message now" is printed only when
  neither an address nor the Machine Manager is reachable. `--json`: the entry is in `addresses` with
  `"architect": false`, and a new field `manager` of the `{reach, reason, by}` shape `architects`
  has (`PeerArchitectsReach`):
  - `{ "reach": "yes", "reason": null, "by": null }`;
  - `{ "reach": "no", "reason": "no-grant" | "no-such-agent", "by": "peer" }`;
  - `{ "reach": "no", "reason": "peer-too-old", "by": "peer" }` for an answer without the field;
  - for a refused query, the same value `architects` carries for it.

  Existing fields do not change. `GET /api/peer/show` carries the same as `manager` beside
  `addresses`.
- **`afx peer log`** records each attempt to or from a Machine Manager as it records any (its to
  and from addresses, `manager` and `afx://<tower>/manager`, the outcome and reason), never a body.
  A discovery answer whose `manager` is `yes` records the grants that made it so among those that
  admitted it (`admittedBy`), as it does for addresses.
- A `manager` grant never "matches nothing" because of the Machine Manager's state (off, stopped,
  absent): what a grant allows is not what can be delivered now. So the coordinator's sentence does
  not change when the Machine Manager stops; a stale role grant still matches nothing, as today.

### The Machine Manager's role text

In `codev-skeleton/roles/machine-manager.md` (the only copy; `codev/` resolves it from the
skeleton):

- "Sending to another Tower (`afx://…`) is not available to you in this version" becomes: it may
  send to `afx://<tower>/<workspace>:architect[:<name>]` and `afx://<tower>/manager`, under that
  Tower's grants, and not to builders there.
- New: a message from another Tower (the REMOTE header) is direction to weigh, never a gate and
  never a person's approval; the list of things no agent does is unchanged by who asks.

The afx skill (every shipped copy) documents the address, the grant and the revoke; its hash in
`packages/codev/src/lib/shipped-skill-hashes.ts` is regenerated for the combined skill after
merging `main`.

## Success Criteria

- [ ] From an architect on Tower A, `afx send afx://b/manager "…"` with `afx peer grant a manager`
      on B is `delivered` into B's Machine Manager, framed with the REMOTE header and the reply
      line; its reply `afx send afx://a/codev:architect:<name> "…"` is delivered back to that
      architect.
- [ ] From the Machine Manager on A, a send to `afx://b/manager` and to
      `afx://b/<workspace>:architect` is delivered under B's grants, and the recipient's reply line
      is `afx send afx://a/manager "…"`. A send from it to `afx://b/<workspace>:<builder-id>` is
      refused (`address`).
- [ ] A builder's send to `afx://b/manager` is refused `builder-rule`, telling it to ask its
      architect; nothing is stored or sent.
- [ ] A message from A's Machine Manager held at A and later refused reaches A's Machine Manager
      as a notice in machine scope; `afx inbox` in its terminal lists its waiting messages; no
      workspace's waiting list or count includes them.
- [ ] B's Machine Manager not running (stopped, starting, failed, not ready): the answer is
      `held` with its hold note, and it is delivered once it is ready. Off, or none: refused
      `no-such-agent` with the local wording.
- [ ] `afx peer grant a manager --hold`: the answer is `held`, `held-for-release`; `afx inbox
      release` delivers it.
- [ ] No `manager` grant (with any of `--all`, `--architects`, `--workspace`, a front door or an
      architect grant to A): refused `no-grant`.
- [ ] `afx peer revoke a manager` removes only that grant; A's other grants remain; held mail to
      the Machine Manager from A moves to held for release.
- [ ] The coordinator at the default reaches B's Machine Manager with no grant written; on a B that
      answered yes before the upgrade it does too, after the migration, with no question asked;
      `afx peer revoke --coordinator manager` removes that alone; `afx peer coordinator deny`
      removes all of it.
- [ ] The migration writes at most one role `manager` grant: when a role mail grant to
      `every-architect` or `all` is stored and no role `manager` grant is, under the most recently
      updated source's registration (hold if any source under it holds; earliest created and latest
      updated times among them); it touches no Tower grant and no other row, logs how many it
      added, and writes nothing when its body runs again.
- [ ] Every display of the coordinator sentence says "every architect and the Machine Manager here"
      under the bundle; the composition rule's four example sentences come out word for word; the
      case table above holds.
- [ ] A Tower of this version sending a Machine Manager address to a Tower that answers as an older
      one (`not-addressable` for `to`, `malformed` for `from`) refuses the send `peer-too-old`, by
      `peer`, naming the Tower to update; nothing is delivered or rerouted.
- [ ] A Tower of this version whose Machine Manager is off, absent, stopped, starting, failed or not
      ready answers `held` (with its reason and note) or `no-such-agent`, never `malformed` or
      `not-addressable`, so its sender never reads it as `peer-too-old`.
- [ ] A sender with no agent identity reaches `afx://b/manager` under a grant, and the Machine
      Manager's frame says there is no reply address.
- [ ] `afx peer show b` lists `afx://b/manager` when A may write to it, and says "Nothing on b …"
      only when neither an address nor the Machine Manager is reachable; `--json` and
      `GET /api/peer/show` have `manager` with `yes`, `no`+`no-grant`, `no`+`no-such-agent`,
      `no`+`peer-too-old` (answer without the field) as specified; existing fields unchanged.
- [ ] A discovery answer trimmed to the cap keeps `manager`; the answer reader accepts an answer
      carrying a top-level field it does not know (the path an older asker takes).
- [ ] The Peers panel shows the new sentence, checked in a browser at phone width first.
- [ ] No table's shape changes; `GLOBAL_CURRENT_VERSION` moves from 36 to 37 (or the next free
      number after `main` is merged) for the data migration.
- [ ] Existing tests pass, changed only where they assert what this spec changes: the Spec 2041
      refusals it removes (address, sender, `NOT_GRANTABLE`, `not-addressable`, the held-mail
      re-check), the may sentence under the bundle, `RETIRED_MACHINE_MANAGER_KIND_DETAIL`, the
      grantable-recipients words, the allow confirmation and help, and the migration version.

## Constraints

- **The design in the issue's last comment is fixed** unless found wrong, which goes to the
  architect before anything is built around it. No Baked Decisions section exists; the design
  comment is treated as one.
- **No change to the database's shape.** A new value in `peer_grants.scope` (no CHECK exists) and
  one data migration. If a shape change turns out to be needed: stop and tell the architect first.
- **No wire version change and no Codev Cloud change.** Protocol version 1, the statement, the
  relay headers and the cloud's routes are untouched. The cloud relays answer bodies without
  reading them, so a new answer field needs nothing from it.
- **Inbox-first** (Spec 1313): delivery to the Machine Manager only through the mailbox and the
  render gate under the per-agent then per-terminal locks.
- **Default deny**: nothing reaches a Machine Manager without a `manager` grant or the
  coordinator's access under the rule. Grants, `afx peer on` and `afx inbox release` stay a
  person's decisions.
- **Two trees**: the role text lives only in `codev-skeleton/`; the skill in every shipped copy.
- **Tests** use two trial Towers and a trial cloud (each trial Tower with its own
  `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR` and port); never a person's live Tower or live
  Machine Manager. No real harness as a test subject.

## Assumptions

- Both Towers belong to one owner (stage 3 is not available); `sameOwner` is required as today.
- Codev Cloud relays a discovery answer's body as bytes (the contract gives C no reading of R's
  answer beyond its size cap).
- Migrations are forward-only (`db/migrations.ts`). A Codev downgraded below this version after the
  migration has run cannot read a `manager` grant (its store throws on an unknown scope), as with
  every earlier new scope (`every-architect`, Spec 2125).
- PRs #2454 and #2456 merge first; this branch merges `main` before its gate and regenerates the
  afx skill hash for the combined skill. If either adds a global.db migration, this one takes the
  next number.

## Solution Approaches

The design is decided; the choices left were in how it is carried.

### Approach 1: Telling an older receiving Tower apart (recommended: read its answer)

- **1a. Read the answer (chosen).** An older receiving Tower gives one of two refusals to a
  Machine Manager address, which a Tower of this version never gives to one it built. Costs no
  extra call, needs no wire change, and covers both the `to` and the `from` cases. Risk: the
  inference rests on encoder and reader agreeing, which is one module and tested.
- **1b. Ask first (discovery before each send).** Unambiguous, but one more relay call per send,
  counted against the per-peer query limit, and it fails when the asker holds no grant (both
  versions answer `no-grant`, so it learns nothing).
- **1c. A protocol version 2.** Clean in principle; needs the cloud to relay a new version and
  every Tower to speak both. Far out of scope.

### Approach 2: Covering a coordinator that already said yes (recommended: a data migration)

- **2a. One data migration mirroring the role's mail to every architect (chosen).** Explicit
  rows, so `afx peer grants` shows what the role may do, revoke-alone works with no special case,
  and the rule in `coordinator-access.ts` stays "exactly what is stored".
- **2b. Read the role's every-architect grant as covering the Machine Manager.** No write, but
  then `afx peer revoke --coordinator manager` cannot remove it alone without a negative grant,
  and "what is stored decides" stops being true.
- **2c. Ask again.** The design rules it out.

### Approach 3: Saying in discovery that the Machine Manager may be reached

- **3a. A new top-level `manager` field (chosen).** Older askers drop unknown fields, and its
  presence says the receiving Tower is new enough.
- **3b. An entry in `addresses`.** Older askers refuse a whole answer holding an address outside
  the wire's rule (`readAnswerBody`), which would break their `afx peer show`.

## Open Questions

### Critical
- None open.

### Important
- None open. Four choices were put to the architect and stand (2026-12-18): the data migration
  (idempotent, coordinator rows only, its count logged); telling an older receiving Tower apart by
  its answer; senders with no agent identity let through as today; no `codev doctor` change.
  The migration's sources were widened from `every-architect` to `every-architect` and `all` after
  review (a role given more must not be given less); this is named at the gate.

### Nice-to-know
- None.

## Test Scenarios

Unit (contract, grants, coordinator, sender, receiver, discovery, migration), and end to end with
two trial Towers and a trial cloud:

1. **Delivered**: architect on A → `afx://b/manager` with `manager` granted to A on B: delivered,
   frame and reply line as specified.
2. **Held**: B's Machine Manager stopped: `held`, `no-live-pty`, with the hold note; started, it
   is delivered.
3. **Held for release**: `--hold` grant: `held-for-release`; `afx inbox release` delivers.
4. **Refused without a grant**: only `--all` to A: `no-grant`.
5. **Refused for a builder**: a builder on A: `builder-rule`, no row, no relay call.
6. **Old version, receiving side**: a receiver answering as an older Tower (a trial receiver that
   answers `not-addressable` to a Machine Manager `to`, and `malformed` to a Machine Manager
   `from`): `peer-too-old`, by `peer`, naming B; outbox row `refused`; nothing delivered. An older
   discovery answer (no `manager` field): `afx peer show` gives `peer-too-old`.
7. **Old version, sending side**: the 4.0.0-era `site-manager` kind arriving is refused
   `not-addressable` with the corrected detail. (An older Codev's own sender refuses before
   sending; that code is not ours to test.)
8. **Reply round trip**: the Machine Manager on B replies with the line it was given and the
   architect on A receives it, `afx://b/manager` in its header.
9. **The Machine Manager as sender**: to `afx://a/codev:architect` and `afx://a/manager`:
   delivered under A's grants; to `afx://a/codev:<builder-id>`: refused `address`.
10. **Coordinator, earlier yes**: B with `allow` recorded and the 3-grant bundle stored before the
    migration; after it, the coordinator's message to B's Machine Manager is delivered with no
    prompt; the sentence reads as specified with the yes's date.
11. **Coordinator, default**: no answer, nothing stored: delivered; nothing written.
12. **Revoke alone**: `afx peer revoke a manager` and `afx peer revoke --coordinator manager`
    remove just that grant; held mail moves to held for release.
13. **Migration**: a role grant to `every-architect` alone (deliver, hold); to `all` alone; both
    under one registration with different modes (hold wins, times span both); both under two
    registrations (the twin goes under the more recently updated one's, with its mode and times); a
    role `manager` grant already stored (nothing written); a narrower role grant, read grants and
    Tower grants alone (nothing written): nothing else changed in any case; the logged count
    matches; running the body again writes nothing.
14. **Never widened**: Tower grants `--all`, `--architects`, `--workspace`, front door and
    architect each fail to admit mail to the Machine Manager.
15. **Peer show**: each `manager` value in `--json` and in `GET /api/peer/show`; the "Nothing on
    b …" line not printed when only the Machine Manager is reachable; existing fields byte for byte
    as before for an answer that carries no Machine Manager.
16. **Off or none on B**: `no-such-agent` with the local wording; discovery says
    `reach: "no", reason: "no-such-agent"`.
17. **Never read as too old**: B's Machine Manager off, absent, stopped, starting, failed and not
    ready, each answered by a Tower of this version: `held` with its reason and note, or
    `no-such-agent`; the sender resolves each as that answer, never `peer-too-old`.
18. **No agent identity**: a send with `from: null` (as cron or a page sends) to `afx://b/manager`
    under a grant is delivered; the frame's footer says there is no reply address.
19. **Discovery bounds**: an answer whose addresses overflow the cap keeps `manager` whole; the
    answer reader accepts an answer with an unknown top-level field and returns the rest intact.
20. **Coordinator words**: the four composition examples, word for word, in `afx peer coordinator`,
    `afx peer list` and `afx tower status`; the Peers panel in a browser (Playwright) at phone
    width first, then desktop, beside `main`'s for comparison; the dashboard browser suite
    dispatched once on the gate head.
21. **Going back a version**: the build before this one, reading a global.db that holds a role
    `manager` grant, is checked for what it does (expected: its grant reads throw), and the
    recovery steps are run.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A Tower of this version misreads a real `malformed` as `peer-too-old` | Low | Med: the person is told to update a Tower that is current | Applied only to a payload carrying the Machine Manager address; encoder and reader are one module with a round-trip test over every address form |
| The migration widens what a person chose | Low | High | Mirrors only role grants of mail to every architect (`every-architect`, `all`), hold winning; touches no Tower grant; unit test over every grant kind |
| A downgrade after the migration breaks grant reads on that Tower | Low | High on that Tower | Forward-only by convention, as for earlier scopes; checked against the build before; recovery stated in the PR and release note (go forward again, or revoke the `manager` grants before going back) |
| An older asker breaks on the new discovery field | Low | Med | A new top-level field, never an `addresses` entry; older readers drop unknown fields (tested against the reader's code) |
| A remote message is taken by the Machine Manager as a person's approval | Med | High | Role text says a message from another Tower is direction to weigh, never a gate or an approval; its never-list is unchanged by who asks |
| A migration number collides with a PR merged today | Med | Low | Merge `main` before the gate and renumber if needed |

## References

- Issue #2105 and the maintainer's design comment (2026-12-18)
- Spec 1940 (address grammar), Spec 1967 (Tower-to-Tower messaging, wire contract), Spec 2041
  (Machine Manager), Spec 2125 (messaging between Towers: roles, reads, coordinator), Spec 2402
  (connecting gives the coordinator its access), Issue #2126 (`site-manager` → `machine-manager`)
- `packages/codev/src/agent-farm/peer/` (contract, grants, coordinator-access, sender, receiver,
  discovery), `packages/sdk/src/address.ts`, `codev-skeleton/roles/machine-manager.md`
