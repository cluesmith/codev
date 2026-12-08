# Specification: The account's coordinator — mail accepted at connect, and reading another Tower with afx

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
Keep implementation phases, file paths, code, and "first we will… then we will…"
out of the spec — those belong in codev/plans/<id>-*.md.
-->

Issue: #2125, with the architect's brief in its first comment. It builds on Specs 1940 (the design
of messaging between Towers) and 1967 (stage 2, the Tower half, merged). Where this spec is silent,
those specs govern; "contract section N" means Spec 1967's wire contract.

**Names.** The owner ruled on 2026-12-08 (issue #2126, being built now as one PR) that the Site
Manager becomes the **Machine Manager** and "site", meaning the machine, becomes **machine**
everywhere: `afx site` → `afx machine`, `/api/site` → `/api/machine`. This spec uses the new
names throughout. Where it describes code on `main` today, that code still says "site".

## Problem Statement

One question runs through this issue: **what may the account's coordinator do on each of the
person's Towers?** The account's coordinator is the one Tower an owner marks, in Codev Cloud, as
the home of the agent that oversees all their machines.

Two things stand in its way today.

1. **Every machine needs two separate human acts before the coordinator can reach it.** A
   receiving Tower accepts nothing from another Tower until a person at that machine runs
   `afx peer on` and then `afx peer grant <tower> …`. For an owner with one overseeing agent, that
   is the same answer, typed again on every machine, as a step separate from connecting it.
2. **An agent cannot read another Tower through `afx`.** `afx machine` and `afx workspace list`
   read only the local Tower. The one question a Tower may ask another is which addresses it may
   message (`afx peer show`). An overseeing agent therefore reads other Towers by going around
   `afx`, through a route that hands the whole Tower API to whoever holds that Tower's key. A
   vouched, read-only question, answered with named fields and nothing else, is much narrower.

Who is affected: an owner with several Towers on one Codev Cloud account and one coordinating
agent; and, for the read half, any agent on one of the owner's Towers that needs to know how
another stands (what runs there, what waits on the owner).

## Current State

What exists on `main`, read in the source for this spec.

- **Remote messaging (Spec 1967) is merged.** A Tower has one switch (`afx peer on|off`), off by
  default, covering sending and receiving. A receiving Tower holds **grants**: each names a peer
  Tower by its immutable Codev Cloud id, one of four recipient scopes (`front-door`, `architect`,
  `architects` of one workspace, `all`), and a mode (`deliver` or `hold` for release). Default deny.
  Where several grants cover one message, hold wins. Grants never name a builder except through
  `all`, never a shell, never the Machine Manager.
- **Every relayed request carries the cloud's statement**, MACed with the tunnel session's secret
  and verified by the receiving Tower before anything is stored (contract section 5, steps 1 to 8).
  The statement names the sending Tower (`fromTowerId`, `fromTowerSlug`), its owner, and whether
  the owner is the receiver's (`sameOwner`). It says nothing about any role a Tower has on its
  account. Receivers ignore statement fields they do not know (the Tower's reader takes only the
  fields it lists).
- **There is no account's coordinator anywhere.** Codev Cloud has no such designation, the peer
  listing (`GET /api/peer/towers`, contract section 3) has no field for it, and no Tower knows it.
- **Queries.** A relay call of kind `query` carries the payload `{ "sentAt", "what": "addresses" }`
  and is answered `answered` with the addresses the asker's grants cover (`afx peer show`).
  Codev Cloud never parses a payload; it checks an answer's status, media type, size (at most
  65 536 bytes) and outcome header, and passes it through. A receiving Tower refuses any other
  `what` as `malformed`. Queries are limited to 10 a minute per pair, at the cloud and again at
  the receiving Tower; they are never held.
- **What a Tower reports about itself, locally.** Behind the local key, Tower serves the machine
  report (`GET /api/machine`, printed by `afx machine [--json]`): Codev version, load, CPUs,
  memory, volumes, workspaces with their agents, harnesses and the Machine Manager. Beside it
  `GET /api/machine/agents` (each workspace's architects and builders, with a builder's protocol,
  phase, the human gate it waits at and since when, and each agent's served attention state) and
  `GET /api/machine/decisions` (each running workspace's Decisions file, parsed). No local
  command prints the agents or decisions reads, and nothing serves any of it to another Tower.
- **Connecting.** `afx tower connect` (browser sign-in, or `--headless` device sign-in) redeems a
  token for a Tower key, writes `cloud-config.json` and signals the running Tower to open its
  tunnel. It asks nothing about messaging. Run on a Tower already connected, it offers to register
  again; `--reauth` replaces the key and keeps the Tower.
- **The record.** Each Tower records every cross-Tower attempt, queries included, in
  `peer_records`, shown by `afx peer log`; never a body. A query's record does not say which
  question it asked.

## Desired State

### What the person sees

**A fresh machine, connected with a yes.** Ana's laptop `mbp` is her account's coordinator. She
connects a new VM:

```
$ afx tower connect
… sign-in as today …
[ok] Tower 'buildbox' registered successfully.

Your Codev Cloud account has a coordinator: the Tower 'mbp'.
Allow the account's coordinator to:
  - send messages to every architect on this Tower, delivered to their prompts without waiting for release
  - read this Tower's status: its workspaces and agents, builders' phases and gates, load, memory,
    disk, harness sign-in and the Machine Manager's state
  - read the questions waiting for your ruling in each workspace's decisions file, and their rulings
Builders, shells and the Machine Manager cannot be messaged, and terminal contents, transcripts,
messages and files cannot be read.
This turns remote messaging on for this Tower. The permission belongs to whichever Tower your
account names as its coordinator, now or later.
Allow? [y/N] y
[ok] Remote messaging is on. The account's coordinator (now mbp) may message every architect here and read this Tower.
```

From then on, with no further command on `buildbox`, an agent on `mbp` can run
`afx send afx://buildbox/codev:architect "…"` and have it delivered, and can run
`afx machine --tower buildbox`, `afx machine agents --tower buildbox` and
`afx machine decisions --tower buildbox`.

**With a no**, or Enter, nothing is granted and the switch is not touched: the Tower accepts no
mail and no reads from anyone, as today.

**A machine already connected**, after its upgrade, accepts nothing new. `afx tower status`,
`afx peer list`, `afx peer coordinator`, `codev doctor` and the Peers panel say:

```
The account's coordinator (mbp) may not message or read this Tower.
A person at this machine allows it with: afx peer coordinator allow
```

`afx peer coordinator allow` shows the same text as the question at connect and asks the same
question; its yes does exactly what connect's yes does.

### 1. How a Tower knows the coordinator (issue item 1)

- The **designation** lives in Codev Cloud: at most one Tower per account is the account's
  coordinator. The owner sets, moves and clears it in a signed-in Codev Cloud session. No route
  that accepts a Tower key can change it, so no agent holding a key read from disk can make its
  own Tower the coordinator.
- The cloud's **statement** gains `fromTowerRoles`: the roles the sending Tower holds on its
  account at the moment the statement is issued, `["coordinator"]` or `[]`. It is inside the
  MACed bytes, so a receiving Tower takes it only from a verified statement, per request.
- The **peer listing** gains `roles` on `self` and on each entry of `towers`, so a Tower learns,
  at connect and afterwards, whether its account has a coordinator and which Tower it is.
- Field names, rules and the absent cases are in **The contract with Codev Cloud** below. Nothing
  that depends on them is built until the architect confirms the contract.

### 2. A grant on the role, checked on every request (issue item 2)

**The grant names the role, not a Tower.** A grant whose subject is *the account's coordinator*
applies to whichever Tower the cloud's statement names as the coordinator when the request is
issued. It survives the coordinator being renamed and being moved to another Tower.

Why the role is safe to trust: only a signed-in Codev Cloud session can move it, and a signed-in
session can already open every connected Tower's whole API through `/t/<slug>/`, which reaches
Tower stamped with its local key. A role grant therefore hands nobody a power they did not already
have. The alternative, a grant on the coordinator's Tower id, is under Solution Approaches.

**What the receiving Tower checks on every request**, mail or read, after contract section 5's
steps 1 to 8 have verified the statement:

1. The switch is on (step 10, unchanged).
2. `sameOwner` is `true` (step 11, unchanged). A role grant is never applied to another owner's
   Tower, whatever roles its statement carries.
3. The grants considered for the request are the grants whose subject is the sending Tower's id,
   **plus**, only when `fromTowerRoles` contains `coordinator`, the grants whose subject is the
   coordinator role. A role grant counts only if it was made under this Tower's current
   registration (below).
4. Among those, a grant carries the capability the request needs (below). For mail, hold wins
   across all of them, as today.

**A role grant is bound to the registration it was made under**: the Codev Cloud server and this
Tower's own id at the moment of the grant. If the Tower registers again (a new Tower id) or moves
to another server or account, its role grants stop matching, `afx peer grants` says why, and the
question is asked again at that connect. Otherwise a machine re-registered to a different account
would silently trust that account's coordinator. `--reauth`, which keeps the Tower id, keeps them.

**Mail held at the recipient.** A remote mailbox row records the roles its statement vouched for at
arrival. When held mail is re-checked at delivery (Spec 1967's withdrawal rule), a row that
arrived from the coordinator is covered by a role grant if one still covers it; the sender is not
required to still be the coordinator at delivery time, as nothing can vouch for that then.
Revoking the role grant, or turning the switch off, moves such held rows to held for release
exactly as for a Tower grant.

**A change of coordinator is recorded.** The receiving Tower remembers which Tower it last saw
named as the coordinator (from a verified statement or from a listing). When that changes, it
writes a line in its record (`afx peer log`: "the account's coordinator is now devvm, was mbp"),
and `afx peer grants` shows the role grant with the Tower that holds the role now.

### 3. The grant model: one model, with capabilities (issue item 3)

A grant has a **subject**, a **capability**, and, for mail, recipients and a mode.

| | Values | Notes |
|---|---|---|
| Subject | A peer Tower (by id, as today), or **the account's coordinator** | The role subject is own-account only (check 2 above) |
| Capability | `mail`, `read`, `read-decisions` | Every grant that exists today is a `mail` grant with a Tower subject; its meaning does not change |
| Recipients (`mail` only) | `front-door`, `architect`, `architects` (one workspace), **`every-architect`** (new: every architect of every workspace on this Tower), `all` | `every-architect` never covers a builder, a shell or the Machine Manager. It is resolved when a request arrives, so it covers workspaces and architects added later |
| Mode (`mail` only) | `deliver`, `hold` | Unchanged |

- `read` admits the `machine` and `agents` reads (section 5). `read-decisions` admits the
  `decisions` read. Neither covers anything else, and neither has recipients: they cover the whole
  Tower.
- **The decisions read has its own capability** (the architect asked which). Everything else a
  read returns is names, numbers, states and times; the decisions read returns text people wrote
  (the question and the ruling). An owner can share a machine's status without that text, and
  revoke the text alone.
- Discovery (`afx peer show`) answers from the union of the grants in check 3, unchanged
  otherwise: an address is listed when a `mail` grant covers it.

**What a yes grants**, at connect or with `afx peer coordinator allow`, in one Tower transaction:
the switch on; and, with the coordinator as subject, `mail` to `every-architect` in mode `deliver`,
`read`, and `read-decisions`. "Delivered" means not held for release: delivery still goes through
the mailbox, the render gate and the per-agent then per-terminal locks, and mail is held `busy` or
`no-live-pty` as any local mail is.

**Nothing else is loosened.** Existing grants keep their meaning; no grant is created, widened or
converted by an upgrade; a Tower grant never gains `read` unless a person adds it.

### 4. The one command for a machine already connected, and how the person learns of it (issue item 4)

| Command | What it does | Who |
|---|---|---|
| `afx peer coordinator` | Shows the account's coordinator as this Tower last learned it (or that the account has none, or that the cloud does not say), what it may do here, and whether a person has answered | Agent or human |
| `afx peer coordinator allow` | At a terminal: shows the connect question's text and asks it. Off a terminal: needs `--a-human-explicitly-approved-this`. A yes does what connect's yes does. Refused when the account names no coordinator, or names this Tower | Human only |
| `afx peer coordinator deny` | Removes every coordinator grant here and records that a person answered no, which stops the reminder | Agent or human; it only narrows access |

**The reminder** ("The account's coordinator (mbp) may not message or read this Tower. A person at
this machine allows it with: afx peer coordinator allow") is shown while all of these hold: this
Tower is connected; its latest listing names a coordinator other than itself; no role grant made
under the current registration exists; and no person has answered under the current registration.
It appears in `afx tower status`, `afx peer list`, `afx peer coordinator`, `codev doctor` (as an
information line, not a failure; `doctor` asks the running Tower, and says nothing about it when
Tower is not running) and the dashboard's Peers panel.

Not at Tower start: Tower starts as a daemon whose output a person rarely sees, and it knows the
coordinator only after its first listing. To have that listing, a Tower refreshes its peer listing
once after each tunnel connect whose `auth_ok` states a relay (within the listing's existing call
budget, contract section 3).

**What counts as an answer**: a yes or no at connect, `--allow-coordinator` or
`--deny-coordinator`, `afx peer coordinator allow` or `deny`. Each is recorded with its time and
the registration it was given under.

### 5. The question at connect (issue item 3, continued)

`afx tower connect` (every form: browser, `--headless`, `--reauth`, re-registration) gains two
mutually exclusive options, `--allow-coordinator` and `--deny-coordinator`.

After the Tower key has been obtained and written, the command asks Codev Cloud for the peer
listing with that key, then:

| Situation | What connect does |
|---|---|
| The listing names no coordinator, or has no `roles` (a cloud without the designation), or the cloud has no relay | Asks nothing, grants nothing, says nothing about it. With `--allow-coordinator`: "Your account has no coordinator; nothing was granted." The question stays unanswered, so the reminder appears if a coordinator is named later |
| The listing names this Tower as the coordinator | Asks nothing: "This Tower is your account's coordinator." |
| A role grant made under this registration already exists | Asks nothing: "The account's coordinator (mbp) may already message and read this Tower." |
| The listing cannot be read (cloud unreachable, a fault in front of it, a listing that does not fit) | Asks nothing, grants nothing: "Could not learn whether your account has a coordinator (…). A person can allow it later with: afx peer coordinator allow." Exits zero: the connection itself succeeded |
| A coordinator is named, and stdin and stdout are both terminals, and neither option was given | Asks the question shown above. Only `y` or `yes` (any case) is a yes; Enter, anything else, or end of input is a no |
| A coordinator is named and `--allow-coordinator` was given | Grants without asking, printing the same lines as the question's text first. Refused before sign-in unless `--a-human-explicitly-approved-this` is also given |
| A coordinator is named and `--deny-coordinator` was given | Grants nothing and records the no |
| A coordinator is named, and stdin or stdout is not a terminal, and neither option was given | **Never assumes.** Grants nothing and records no answer. Prints "Tower 'buildbox' is connected." then an error naming both options and `afx peer coordinator allow`, and **exits non-zero** |

- The yes is carried out by one call to the running Tower, which turns the switch on and adds the
  grants in one transaction. If Tower is not running, or is older than this feature, nothing is
  granted and connect says so ("Tower is not running here, so nothing was granted. Start it, then
  run: afx peer coordinator allow"; for an older Tower, the existing advice to restart it), and
  exits non-zero; the connection itself stands.
- The question is asked only at a terminal, and the two options are a human's, like
  `--a-human-explicitly-approved-this`: role files and skills tell agents never to answer it,
  never to pass `--allow-coordinator`, and never to run `afx peer coordinator allow`. As with
  `afx peer grant`, that is a convention, not a barrier (Spec 1940, Decision 9): a process holding
  the local Tower key can do what the owner can.
- `--allow-coordinator` together with `--deny-coordinator` is refused before sign-in.

### 6. What can be read, field by field (issue item 5)

Three reads, each answered by the receiving Tower from an allowlist: a fixed, typed set of fields
defined in `codev-types`, filled one by one from Tower's own records. No field of a read is copied
from a terminal's contents, a transcript, a mailbox body, or a file, with exactly two exceptions,
both in the `decisions` read: an item's question (its heading) and its ruling (the text after
**Your word:**). Names and meanings are those of the local machine reads; the local reads keep every
field they have today, and the remote reads carry only what is listed here.

**`machine`** (capability `read`): the machine report.

| Field | From the local machine report |
|---|---|
| `codevVersion` | as is |
| `load` (`one`, `five`, `fifteen`, or null), `cpus` | as is; `loadReason` is not read |
| `memory`: `total`, `available`, `fleetRss`, `byWorkspace` (`workspace`, `rss`) | as is; `free`, `availableBasis`, `availableReason`, `reason` are not read |
| `volumes[]`: `path`, `free`, `total`, `agentFarm`, `workspaces` | as is; `device`, `reason` are not read |
| `workspaces[]`: `path`, `name`, `running`, `repository`, `decisionsFile`, `openDecisions`, `agents` | as is; `repositoryReason`, `decisionsReason` are not read |
| `workspaces[].agents[]`: `kind` (`architect` or `builder`), `id`, `name`, `spawnedByArchitect` | **shells are left out** |
| `harnesses[]`: `name`, `installed`, `signedIn`, `checkedAt` | `plan`, `reason`, `error` are not read: a harness's own words can carry the account it is signed in as |
| `machineManager`: `state`, `since` | `harness`, `reason`, `readinessKnown`, `terminalId` are not read |

**`agents`** (capability `read`): each workspace's agents, and the gates they wait at.

| Field | From the local agents read |
|---|---|
| `generatedAt` | as is |
| `workspaces[]`: `path`, `name`, `running`, `unreadable` | `unreadable` is `true` where the local read gives an `error`; the error's text is not read |
| `workspaces[].architects[]`: `name`, `agentState` | `agentState` is `{ state, since }` or null; nothing else of the served state (no `needsInput` summary, which quotes a command or a path) |
| `workspaces[].builders[]`: `id`, `issueId`, `protocol`, `phase`, `protocolPhase`, `progress`, `blockedGate`, `blockedSince`, `spawnedByArchitect`, `pr` (`number`, `merged`), `agentState` | `issueTitle`, `planPhases` (which carry the plan's phase titles), `worktreePath`, `tabId`, `lastDataAt`, `pr.draft` are not read |

The **pending porch gates** are the builders whose `blockedGate` is set: the human output of
`afx machine agents` lists them first, under "Waiting at a gate", beside each workspace's builders.

**`decisions`** (capability `read-decisions`): what waits on the owner.

| Field | From the local decisions read |
|---|---|
| `generatedAt` | as is |
| `workspaces[]`: `path`, `name`, `hasFile` | the same workspaces the local read covers |
| `workspaces[].items[]`, or null where the file is absent or unreadable: `id`, `question`, `currentRuling` (`""` means waiting), `askedAt` | `askedAt` is the stamp's instant (ISO 8601), or null; every item of the `## Open` section, as the local read gives them. `bodyMarkdown`, `options`, `qa`, `fingerprint`, `problems`, `writable`, the raw stamp, the file's path, version and `## Ruled` section are not read |

**Never read**, by any read: terminal contents, transcripts, message bodies (mailbox or outbox),
file contents other than the two decisions fields above, issue and plan titles, and any reason or
error text Tower composed.

**Text the answers carry** is bounded and cleaned by the receiving Tower before it encodes the
answer: the code points contract section 5 excludes from `fromOwnerEmail` are removed from every
string; a question and a ruling are cut to 1 000 code points, ending in "…" when cut; other strings
have the bounds of their local meaning (a path at most 4 096 bytes, a name or id at most 256). The
plan sets the remaining numeric bounds in the shared type, and the asker enforces every one.

**Size.** An answer fits the contract's 65 536-byte cap. The receiving Tower lists workspaces in
order and leaves out whole workspaces from the end when the next would not fit, naming them in
`omitted` and setting `truncated`; a read narrowed to one workspace (`--workspace`) that still does
not fit leaves out items or builders from the end. The asker prints what was left out and the
command that reads one workspace.

### 7. The commands (issue item 6)

| Command | What it prints |
|---|---|
| `afx machine --tower <tower> [--json]` | The `machine` read of another of my Towers, printed by the same renderer as `afx machine`, under a line naming the Tower and when it was read. Fields that are not read are not printed |
| `afx machine agents [--tower <tower>] [--workspace <name>] [--json]` | New. Locally: this Tower's agents read in the shape above. With `--tower`: the same, from the other Tower |
| `afx machine decisions [--tower <tower>] [--workspace <name>] [--json]` | New. Locally: this Tower's decisions read in the shape above. With `--tower`: the same, from the other Tower |

- `--json` prints the read's object itself, the same shape locally and remotely; a remote one adds
  one field, `remote`: `{ "tower", "readAt", "truncated", "omitted" }`. `afx machine --json`
  without `--tower` is unchanged (the full local report).
- `<tower>` is one of my Towers by name, as `afx peer show` takes it. `owner@tower` is refused as
  not yet available (stage 3). This Tower's own name reads locally.
- Tower serves each read's projection from one builder function, to the local command and to a
  peer, so the local and remote shapes cannot drift. The local route is
  `GET /api/peer/read?read=machine|agents|decisions[&tower=<tower>][&workspace=<name>]`
  (without `tower`, Tower answers from itself).
- **The query on the wire**: kind `query`, payload
  `{ "sentAt": <integer>, "what": "machine" | "agents" | "decisions", "workspace"?: "<name>" }`;
  `workspace` only with `agents` and `decisions`, a component under stage 1's rule. The answer:
  status 200, outcome `answered`, `{ "v": 1, "outcome": "answered", "read": "<what>", "truncated":
  <boolean>, "omitted": [<names>], "<what>": { … } }`. The asker checks that `read` is what it
  asked.
- **The asker validates the answer strictly**: every field listed for the read is present with its
  type and within its bounds, and no string holds an excluded code point. An answer that does not
  fit is refused whole, naming the first field that did not fit and never its value. Fields it does
  not know are dropped, never printed and never passed to `--json`.
- A read is never held: offline, cloud unreachable, rate limited and every other answer but
  `answered` refuse it with the reason and exit non-zero, in the words `afx peer show` uses today.
  A refusal for want of a capability says which, and the command to run on the other Tower
  (`On buildbox: afx peer grant mbp --read`, or `afx peer coordinator allow` when the asker holds
  the coordinator role).
- A `--workspace` name that no workspace on the other Tower answers to is refused `no-such-agent`,
  with that said in `detail`.

**The grant commands** extend to the new subject and capabilities:

```
afx peer grant (<tower> | --coordinator) [<address>… | --workspace <name> | --architects | --all]
               [--read] [--read-decisions] [--deliver | --hold] --a-human-explicitly-approved-this
afx peer revoke (<tower> | --coordinator) [<address>… | --workspace <name> | --architects | --all]
               [--read] [--read-decisions]
```

- `grant` needs at least one of recipients, `--read` or `--read-decisions`; recipients make `mail`
  grants as today. `--architects` is the `every-architect` scope.
- `revoke` with no recipients and no capability removes every grant of that subject, as today for
  a Tower. With `--read` or `--read-decisions` it removes those capabilities only.

### 8. Limits and record (issue item 7)

- **Rate limits.** A read is a relay call of kind `query`: it counts against the cloud's 10 a minute
  per pair and the receiving Tower's 10 answered queries a minute per peer, shared with discovery.
  Nothing new.
- **`afx peer log`**: every read, in and out, is a row like any query's, with the read's name
  (`addresses`, `machine`, `agents`, `decisions`), the outcome and reason, and the answer's size in
  bytes; on the receiving side, whether a Tower grant or the coordinator role admitted it. Never an
  answer's content. A change of coordinator is a line of its own (section 2).
- **`afx peer grants`** lists each grant with its subject ("the account's coordinator, now mbp"),
  its capability, and for `mail` its recipients and mode; a role grant made under an earlier
  registration shows as matching nothing, saying why.
- **`afx peer list` and the Peers panel** show, for each Tower, what it may do here, including what
  it may do as the account's coordinator, and mark the coordinator. The panel shows the reminder.
- **`afx peer revoke`** removes what it names (above). **`afx peer off`** refuses all mail and
  reads from every peer, coordinator included, and keeps every grant, as today; `afx peer on`
  restores them.

### 9. Mixed versions (issue item 8)

| Who is older | What happens | What the person sees |
|---|---|---|
| The receiving Tower predates reads | It refuses a `what` it does not know as `malformed` (contract section 5, step 12; it stores nothing) | The asker prints "buildbox could not read this request: its Codev is probably older than remote reads. Upgrade Codev on buildbox." and exits non-zero |
| The receiving Tower predates role grants | It ignores `fromTowerRoles` and holds no role grant: the coordinator's mail and reads are refused `no-grant` unless a Tower grant covers them | Today's `no-grant` refusal |
| The cloud predates the designation | Statements carry no `fromTowerRoles` and listings no `roles`: read as `[]`. Role grants never match, connect asks nothing, the reminder never shows | A Tower that holds a role grant and receives a request from a Tower it last saw as coordinator, without the role, refuses `no-grant` with `detail` "Codev Cloud does not name mbp as the account's coordinator" |
| The asking Tower predates reads | It never asks one | — |
| The CLI is newer than the running Tower (upgraded, Tower not restarted) | The new local routes are missing | The existing older-Tower message: restart Tower |

The protocol version stays **1**. Every addition is a field older parties ignore or a `what` an
older receiver already refuses; nothing changes meaning.

### The contract with Codev Cloud (proposed; awaiting the architect's agreement)

Proposed to the architect, who agrees it with the service before anything that depends on it is
built. The Tower half reads every field as optional and treats absence as "no role".

| # | What | Proposed | When absent (an older cloud) |
|---|---|---|---|
| C-1 | The designation | Named `coordinator`. At most one Tower per account holds it | — |
| C-2 | Who changes it | Only the owner, in a signed-in Codev Cloud session. No route that accepts a Tower key (`ctk_`) sets, moves or clears it | — |
| C-3 | Its lifetime | Kept across a Tower's rename and key rotation; cleared when the Tower is deregistered or its row is deleted (including the deletion a name takeover performs) | — |
| C-4 | The statement | New field `fromTowerRoles`: a JSON array of the roles `fromTowerId` holds on its own account when C issues the statement, `["coordinator"]` or `[]`, for both kinds. Rule: at most 8 entries, each a string matching `^[a-z][a-z0-9-]{0,31}$`, none repeated. A present value outside the rule is `not-verified` (step 4). Unknown role names are ignored by R | R reads `[]` |
| C-5 | The listing | New field `roles` on `self` and on every entry of `towers`, with C-4's rule. At most one Tower in one listing (self included) holds `coordinator`; a listing that breaks either rule does not fit (contract section 3's strict reading) | Read as `[]`: no coordinator known |
| C-6 | Reads on the relay | **No change at C.** Reads are relay calls of kind `query`, with new `what` values inside the payload, which C never parses. Same headers, same checks, same limits, same records | — |
| C-7 | Read answers | **No change at C.** Outcome `answered`, status 200, at most 65 536 bytes, checked and passed through as today | — |
| C-8 | Answers in C's care | C never stores or logs an answer's body, as for payloads (contract section 8). A read answer carries decision questions and rulings, which cross C inside TLS on each leg, as message bodies do | — |
| C-9 | Protocol version | Stays 1 | — |
| C-10 | Shared vectors | New cases in `packages/types/fixtures/peer-contract-vectors.json`: `fromTowerRoles` absent, `[]`, `["coordinator"]`, an unknown role (verified, ignored), and each way of breaking C-4's rule (`not-verified`); listings with and without `roles`, and with two coordinators (does not fit) | — |

Until the architect confirms, the Tower code that reads C-4 and C-5 is not built; the parts that do
not depend on them (the capability model, `every-architect`, the reads and their commands, the
record) may be planned first.

## Success Criteria

- [ ] **Fresh machine, yes.** A scratch Tower connected to the stub relay, whose listing names
      another scratch Tower as coordinator, answered `y` at the question: with no further command,
      the coordinator's message to `afx://<tower>/<workspace>:architect` is delivered, and its
      `machine`, `agents` and `decisions` reads are answered.
- [ ] **Fresh machine, no.** The same with a no (and with Enter, and with end of input): the switch
      stays off; the coordinator's mail and reads are refused (`remote-off`), as today.
- [ ] **Non-interactive.** With stdin not a terminal: `--allow-coordinator
      --a-human-explicitly-approved-this` grants; `--deny-coordinator` records a no; neither, with
      a coordinator named, grants nothing, records nothing and exits non-zero after saying the
      Tower is connected; `--allow-coordinator` alone is refused before sign-in.
- [ ] **Already connected, upgraded.** A scratch Tower with today's state (switch on or off, Tower
      grants or none) upgraded to this code holds no role grant and refuses the coordinator's
      mail and reads exactly as before; the reminder appears in `afx tower status`, `afx peer list`,
      `afx peer coordinator`, `codev doctor` and the Peers panel; after `afx peer coordinator allow`
      by a person, both are accepted; after `afx peer coordinator deny`, the reminder is gone.
- [ ] **The role, per request.** A role grant admits a request only when its verified statement's
      `fromTowerRoles` contains `coordinator` and `sameOwner` is true; the same request with `[]`,
      with the field absent, or with `sameOwner: false` is refused `no-grant` and stores nothing.
      After the stub moves the role to a third Tower, that Tower is admitted, the first is not, and
      the change is a line in `afx peer log`.
- [ ] **Bound to the registration.** After the Tower registers again (a new Tower id), its role
      grants match nothing, `afx peer grants` says why, and connect asks again; after `--reauth`
      they still match.
- [ ] **Capabilities.** A read from a Tower without `read` (or, for `decisions`, without
      `read-decisions`) is refused `no-grant`, naming the command to add it, and recorded on both
      sides. A `read` grant admits no mail; a `mail` grant admits no read.
- [ ] **Never read.** With sentinel strings planted in a terminal's contents, a transcript, a
      mailbox body, an outbox body, a decision item's body, a harness's `reason`, the Machine
      Manager's `reason`, an issue title and a plan phase title, none appears in any read's answer;
      every answer's keys are exactly the fields of section 6.
- [ ] **Strict asker.** An answer with a listed field missing, of the wrong type, out of bounds, or
      holding an excluded code point is refused whole, naming the field and not its value; an
      unknown field is dropped from both outputs.
- [ ] **Same shape.** `afx machine agents --json` and `afx machine decisions --json` print the same
      object locally and, with `--tower`, remotely (plus `remote`); `afx machine --tower` uses the
      same renderer as `afx machine`.
- [ ] **Size.** An answer never exceeds 65 536 bytes; a Tower whose read would, leaves out whole
      workspaces from the end, names them, and each can be read with `--workspace`.
- [ ] **Limits and record.** The eleventh query from one peer in a minute, read or discovery, is
      refused `rate-limited` with `retryAfterSec`; every read in and out is in `afx peer log` with
      its read name, outcome and size, and the admitting subject on the receiving side.
- [ ] **Revoke and off.** `afx peer revoke --coordinator --read` stops reads and keeps mail; `afx
      peer revoke --coordinator` stops both, and held coordinator mail becomes held for release;
      `afx peer off` refuses everything and keeps the grants.
- [ ] **Mixed versions.** Each row of section 9's table, with a stub that omits the new fields and a
      receiving Tower that refuses an unknown `what`.
- [ ] **Nothing else changes.** Every existing peer test passes unchanged; a Tower grant made before
      the upgrade behaves exactly as before.
- [ ] **Mailbox rules.** Coordinator mail is persisted first and delivered through the render gate
      under the per-agent then per-terminal locks, like any remote mail.
- [ ] **Isolation and docs.** Shared shapes live in `codev-types`; the docs, the `afx` skill and the
      role files in both `codev/` and `codev-skeleton/` teach the new commands and tell agents the
      coordinator question, `--allow-coordinator` and `afx peer coordinator allow` are a human's.
- [ ] **Browser.** The Peers panel's reminder and the coordinator's row are verified in a browser
      with Playwright.

## Constraints

- **Decided by the owner (the issue's "Decided by the owner"; not open here).**
  - Consent stays on the machine. The person says yes at `afx tower connect`, a command a person
    runs on that machine anyway. There is no account-wide grant that opens machines where nobody
    said yes.
  - A machine already connected gets it with one command after its upgrade. Nothing turns itself
    on at upgrade.
  - Reading and mail are one design: one grant model with separate capabilities (send mail, read),
    not two grant systems.
  - Nothing else is loosened. Grants for ordinary Towers work exactly as today.
- **From the issue's Constraints.**
  - `afx peer on`, `afx peer grant` and `afx tower connect` are a human's acts. The yes at connect
    is given at the terminal by the person running it; no agent may answer it or pass the flag for
    them.
  - The mailbox rules are unchanged: remote mail still goes through the mailbox, the gate and the
    per-terminal lock.
  - Server/client isolation (#1189): shared shapes live in `codev-types`.
  - Tests never touch a live Tower or a real Codev Cloud account: scratch Towers and a stub relay,
    as Spec 1967's tests do.
  - Nothing about any person's machines, account or service internals in the spec, the PR or the
    tests.
- **From the architect.** The contract with the service is agreed through the architect; nothing
  that depends on it is built before the architect confirms. Public text says "the account's
  coordinator" and names no service-side product, script or machine. No `afx peer on`,
  `afx peer grant` or `afx tower connect` outside a scratch Tower with a stub relay. Rename work
  from issue #2126 is applied to this branch only after the architect says it has merged.
- **Spec 1967's contract** governs everything not changed here: the entry point, the MAC, the
  answer shape, the 65 536-byte answer cap, query limits and records.
- **Tests and load** as Spec 1967: at most 3 workers, porch's 15-minute tests check, injected clocks.
- **Platform code**: the connect question reads whether stdin and stdout are terminals, which
  differs on Windows; the PR dispatches the on-demand Windows workflow.
- **UI**: the Peers panel change is verified in a browser with Playwright.
- **Both trees** for every doc, skill and role file that teaches peers, grants and connect.

## Assumptions

- Codev Cloud can add the designation (C-1 to C-3) and the two fields (C-4, C-5) without other
  changes; reads need nothing from it (C-6, C-7).
- The owner marks the coordinator in Codev Cloud before connecting new machines; a machine
  connected before the designation exists is an "already connected" machine and gets the reminder
  once its listing names one.
- Issue #2126 (the machine rename) merges before this project's PR; this branch merges it then and
  applies its map to what it added.
- Local trust is unchanged: any process holding the local Tower key acts as the owner (Spec 1940,
  Decision 4).
- The coordinator's own Tower has remote messaging on; that is a person's act there, as today.

## Solution Approaches

### A. What the grant names

**A1. The role, named by the cloud's statement on every request** (recommended). Survives renames
and moves. Costs one statement field and one listing field at the cloud. Trust moves to "whoever can
change the designation", which is only a signed-in owner, who can already drive every connected
Tower through `/t/`.

**A2. The coordinator's Tower id, taken from the listing at connect.** Needs only the listing field
(C-5), not the statement field, and reuses today's grants unchanged. But moving the coordinator
means a person at every machine grants again, which is the step this issue removes; and the prompt
would name a Tower while the owner thinks of a role.

**A3. The role, checked against the receiving Tower's cached listing.** No statement field, but the
check rests on a listing that can be minutes or days old and is not bound to the request by the MAC.
Rejected.

### B. How a read travels

**B1. A `query` with new `what` values** (recommended). No change at the cloud: it never parses the
payload, and the answer keeps today's outcome and cap. Reads share the query rate limit with
discovery, and an older receiver answers `malformed`, which the asker words as "probably older".

**B2. A new relay kind, `read`.** Separate counting and records at the cloud, and an older cloud or
receiver says plainly that it does not know the kind. But the cloud must learn the kind (contract
section 4, step 2), older clouds refuse it as `malformed` anyway, and nothing here needs the
separation.

**B3. Relay the local machine routes.** One proxy for everything, and the full local shapes. Rejected:
every field added to a local route later would leak to other Towers, which is what the allowlist
prevents.

### C. Where decision text sits

**C1. Its own capability, `read-decisions`** (recommended; section 3). **C2. Inside `read`.** Fewer
words at the prompt, but no way to share status without people's text.

### D. Size

**D1. Keep the 65 536-byte cap; trim whole workspaces and read one at a time** (recommended): no
cloud change, and realistic machines fit. **D2. Ask the cloud for a larger cap on query answers**: a
contract change and more memory per relay at the cloud, for a case that has not been seen.

### E. A non-interactive connect told nothing

**E1. Connect, grant nothing, record nothing, exit non-zero** (recommended): never assumes, and a
script is told loudly. **E2. Connect, warn, exit zero**: friendlier to scripts, but a required
answer is easy to miss. **E3. Refuse before sign-in unless an option is given**: the command cannot
know before sign-in whether the account has a coordinator, so every non-interactive connect would
need an option, breaking scripts on accounts that have none.

## Open Questions

**Critical (blocks progress)**

1. **The contract (C-1 to C-10).** The architect agrees it with the service, or returns corrections.
   Corrections change the contract table and the Tower code that reads C-4 and C-5, not the rest of
   this spec.

**Important (shapes the design)**

2. **E1 versus E2** for a non-interactive connect told nothing (Solution Approaches, E). Recommended
   E1.
3. **Replies to the coordinator.** A coordinator's message arrives with a reply command, but the
   reply is accepted only if the coordinator's Tower grants the replying Tower, one
   `afx peer grant <tower> <address>` on the coordinator per machine, as today. Recommended: leave
   it so in this project (the issue asks what the coordinator may do on each machine, not the
   reverse); a grant on the coordinator naming "any of my Towers" as subject would be its own,
   owner-decided change.
4. **Agents' attention state in the `agents` read** is reduced to `state` and `since`. If the
   coordinator needs more (whether the agent is alive; the activity time), say so at the gate.

**Nice-to-know**

5. Whether 10 queries a minute per pair is enough for an overseeing agent that polls several reads
   per machine (three reads a minute fits).

## Test Scenarios

All with scratch Towers on their own ports and databases and Spec 1967's stand-in relay, taught the
new fields. No test touches the live Tower or a real cloud.

**Connect.**
- The question shown at a pseudo-terminal: `y`, `yes`, `YES` grant; `n`, Enter, `maybe`, end of
  input do not.
- Each row of section 5's table, including: no coordinator; this Tower is the coordinator; already
  allowed; listing unreadable (stand-in down, bodyless 502, a listing with two coordinators); older
  cloud (no `roles`, no relay); Tower not running; an older Tower.
- Non-interactive: both options; neither; `--allow-coordinator` without the human flag; both
  options together.
- Re-registration with a new Tower id asks again; `--reauth` does not.

**The role.**
- A message and each read from the coordinator under the yes bundle: delivered / answered.
- The same request with `fromTowerRoles` `[]`, absent, `["other"]`, and with `sameOwner: false`:
  refused `no-grant`, nothing stored, recorded.
- `fromTowerRoles` breaking its rule (not an array, 9 entries, a repeated name, an upper-case name):
  `not-verified`, nothing stored.
- The role moves to a third Tower: the third is admitted, the first refused, the change logged; a
  rename of the coordinator changes nothing.
- Hold wins: a Tower grant in `hold` and the role grant in `deliver` for the same sender and
  recipient: held for release.
- Held coordinator mail survives a restart of the receiving Tower and is delivered; after `afx peer
  coordinator deny`, it is held for release.

**Capabilities and scopes.**
- `every-architect`: covers each architect of two workspaces, one registered after the grant; does
  not cover a builder, a shell or the Machine Manager.
- `read` without `read-decisions`: `machine` and `agents` answered, `decisions` refused naming the
  command; `read-decisions` alone: the reverse.
- A Tower grant with `--read`: reads answered for that Tower only.
- Discovery under the role grant lists every architect, no builder.

**Reads.**
- Each read's answer has exactly section 6's keys (a test compares the key set recursively).
- The sentinel test of the success criteria.
- Excluded code points in a workspace name and a question: removed by the receiver; injected past
  it (a forged answer from the stand-in), refused by the asker naming the field.
- A question of 1 200 code points arrives cut to 1 000, ending in "…".
- A Tower with enough workspaces to pass 65 536 bytes: whole workspaces omitted and named; each read
  with `--workspace`; a single workspace too large leaves out items from the end.
- `--workspace` naming nothing: refused `no-such-agent`.
- An older receiver (a `what` it does not know): the asker's "probably older" message, non-zero exit.
- Offline, cloud unreachable, rate limited, switch off: refused, never held.
- Local and remote `--json` of `agents` and `decisions` are equal apart from `remote`.

**Record and listings.**
- `afx peer log` on both sides after each read, refusals included: read name, outcome, size,
  admitting subject; no answer content in the record or the logs.
- `afx peer grants`, `afx peer list` and the Peers panel (Playwright) with the role grant, the
  coordinator marked, and the reminder.
- `codev doctor` with Tower running (the reminder line) and not running (nothing about it).

**Unchanged.**
- The whole existing peer suite passes; a database copied from today's schema with Tower grants and
  held remote mail upgrades with every grant meaning what it meant.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A role grant trusts a Tower the owner did not expect after the role moves | Low | High | Only a signed-in owner can move it (C-2), who can already drive every Tower through `/t/`; every change is logged and shown in `afx peer grants` |
| A machine re-registered to another account trusts that account's coordinator | Low | High | Role grants are bound to the registration they were made under |
| An agent answers the question or passes `--allow-coordinator` | Low | High | Asked only at a terminal; the option needs the human flag; role files and skills forbid it; the same convention as `afx peer grant` |
| A field added to a local machine read leaks to other Towers | Medium | Medium | Reads are allowlisted projections in `codev-types`; the key-set test fails on any extra field |
| Private text reaches another Tower through a read | Low | Medium | Only the decision question and ruling, under their own capability, cut to 1 000 code points; harness and Machine Manager reasons are never read |
| The contract changes after Tower code exists | Medium | Low | C-4/C-5 readers are built only after confirmation; reads need no contract change |
| A read answer outgrows the cap | Low | Low | Trimming by whole workspaces, named, and `--workspace` |
| A non-interactive connect fails scripts on accounts with a coordinator | Medium | Low | The error says the Tower is connected and names the option; accounts without a coordinator are unaffected |

## References

- `codev/specs/1940-tower-to-tower-messaging-proto.md` — Decisions 4 (trust, grants), 6
  (discovery) and 9 (commands)
- `codev/specs/1967-tower-to-tower-messaging-stage.md` — the wire contract (sections 3 to 8)
- `codev/specs/2041-site-manager-a-machine-scope-a.md` — the machine report and the Machine Manager
- Specs 2045 and 2093 — the agents and decisions reads
- Issue #2125 and its first comment (the architect's brief); issue #2126 (the machine rename);
  issue #1968 (stage 3)
