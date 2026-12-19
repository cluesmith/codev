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

**Names.** The owner ruled on 2026-12-08 (issue #2126, merged as PR #2130 before this project's
implementation began) that the Site Manager becomes the **Machine Manager** and "site", meaning the
machine, becomes **machine** everywhere: `afx site` → `afx machine`, `/api/site` → `/api/machine`.
This spec uses the new names throughout.

## Problem Statement

One question runs through this issue: **what may the account's coordinator do on each of the
person's Towers?** The account's coordinator is the one Tower of an account that Codev Cloud names
as the home of the agent that oversees all the owner's machines. How the service comes to name it
is the service's; the Tower half assumes nothing about it.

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
  - send messages to every architect on this Tower. They arrive in the architects' prompts without
    waiting for your release, and an architect may act on them as on any instruction: run
    commands, read and change files, start builders.
  - read this Tower's status: its workspaces and agents, builders' phases and gates, load, memory,
    disk, harness sign-in and the Machine Manager's state
  - read the questions waiting for your ruling in each workspace's decisions file, and their rulings
Builders, shells and the Machine Manager cannot be messaged. The reads return only the above:
never terminal contents, transcripts, messages, or any other file contents.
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
  coordinator. The service decides which Tower holds the role. It is set only in the owner's
  signed-in session; no route that accepts a Tower key or a personal access token sets, moves or
  clears it, so no agent holding a credential read from disk can make its own Tower the
  coordinator. A coordinator that does not exist yet is not a Tower of the account, so it is never
  stated or listed with the role before it exists.
- The cloud's **statement** gains `fromTowerRoles`: the roles the sending Tower holds on its
  account at the moment the statement is issued, `["coordinator"]` or `[]`. It is inside the
  MACed bytes, so a receiving Tower takes it only from a verified statement, per request.
- The **peer listing** gains `roles` on `self` and on each entry of `towers`, so a Tower learns,
  at connect and afterwards, whether its account has a coordinator and which Tower it is.
- Field names, rules and the absent cases are in **The contract with Codev Cloud** below, agreed by
  the service side. Nothing that reads them is built before the owner approves this spec.

### 2. A grant on the role, checked on every request (issue item 2)

**The grant names the role, not a Tower.** A grant whose subject is *the account's coordinator*
applies to whichever Tower the cloud's statement names as the coordinator when the request is
issued. It survives the coordinator being renamed, the role being given to another Tower, and the
coordinator's machine being replaced (a new Tower id).

Why the role is safe to trust: it changes only in the owner's signed-in Codev Cloud session, and
that session can already open every connected Tower's whole API through `/t/<slug>/`, which
reaches Tower stamped with its local key. A role grant therefore hands nobody a power they did not
already have. The alternative, a grant on the coordinator's Tower id, is under Solution Approaches;
it would also have to be given again whenever the coordinator's machine is replaced, since a
replacement has a new Tower id.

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

**A change of holder is recorded.** The receiving Tower remembers which Tower it last saw named as
the coordinator, and when. When that changes (the service gave the role to another Tower, or the
coordinator's machine was replaced and has a new Tower id), it writes a line in its record
(`afx peer log`: "the account's coordinator is now devvm, was mbp"), and `afx peer grants` shows
the role grant with the Tower that holds the role now.

- Observations come from verified statements (timed by their `issuedAt`) and from listings (timed
  by this Tower's clock when the listing arrived). An observation older than the one remembered is
  ignored, so a delayed statement from the former holder does not record a false change back. The
  two clocks may differ by up to the 5-minute freshness window, so two observations within 5
  minutes of each other can be ordered wrongly; the remembered holder is for display and the
  record only.
- **Authorization never reads the remembered holder.** Each request is admitted or refused on its
  own verified statement alone (check 3 above).

### 3. The grant model: one model, with capabilities (issue item 3)

A grant has a **subject**, a **capability**, and, for mail, recipients and a mode.

| | Values | Notes |
|---|---|---|
| Subject | A peer Tower (by id, as today), or **the account's coordinator** | The role subject is own-account only (check 2 above) |
| Capability | `mail`, `read`, `read-decisions` | Every grant that exists today is a `mail` grant with a Tower subject; its meaning does not change |
| Recipients (`mail` only) | `front-door`, `architect`, `architects` (one workspace), **`every-architect`** (new: every architect of every workspace on this Tower), `all` | `every-architect` never covers a builder, a shell or the Machine Manager. It is resolved when a request arrives, so it covers workspaces and architects added later |
| Mode (`mail` only) | `deliver`, `hold` | Unchanged |

- `read` admits the `machine` and `agents` reads (section 6). `read-decisions` admits the
  `decisions` read. Neither covers anything else, and neither has recipients: they cover the whole
  Tower.
- **The decisions read has its own capability** (the architect asked which). Everything else a
  read returns is names, numbers, states and times; the decisions read returns text people wrote
  (the question and the ruling). An owner can share a machine's status without that text, and
  revoke the text alone.
- Discovery (`afx peer show`) answers from the union of the grants in check 3: an address is
  listed when a `mail` grant covers it. Its answer gains one field, `reads`: the reads the asker
  may make (`machine`, `agents`, `decisions`), so an asker learns what it may read without spending
  a query on a refusal, and `afx peer show` prints them. A peer that holds only read grants is
  answered, with no addresses and its `reads`, rather than refused `no-grant`. An older
  asker drops the unknown field (its reader keeps only the fields it knows); an older receiver
  sends none, and the asker then says it does not know.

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
| `afx peer coordinator allow` | At a terminal: shows the connect question's text and asks it. Off a terminal: needs `--a-human-explicitly-approved-this`. A yes does what connect's yes does, bound to the registration Tower holds. Refused when the latest listing names no coordinator, or names this Tower | Human only |
| `afx peer coordinator deny` | Removes every coordinator grant here. Run by a person (at a terminal it asks to confirm; off a terminal it needs `--a-human-explicitly-approved-this`), it also records that a person answered no, which stops the reminder. Without either, it removes the grants and records no answer, so an agent can withdraw access but cannot silence the reminder the owner is meant to see | Removing: agent or human. Recording the answer: human only |

**The yes bundle and partial grants.** The *yes bundle* is the three role grants a yes makes:
`mail` to `every-architect` in `deliver`, `read`, `read-decisions`. A person may also give the role
less, or more, with `afx peer grant --coordinator …` (section 7). Every message about the
coordinator names what it may do here **now**, from the role grants that exist ("may message every
architect here and read this Tower; may not read decisions"), never a fixed phrase. A yes adds
whatever of the bundle is missing and removes nothing.

**What counts as an answer**: a yes or no at connect, `--allow-coordinator` or
`--deny-coordinator`, `afx peer coordinator allow`, `afx peer coordinator deny` run by a person,
and `afx peer grant --coordinator` (a person choosing what the role may do has answered). Each is
recorded with its time and the registration it was given under. `afx peer revoke --coordinator` removes grants and is not, by
itself, an answer.

**The reminder** ("The account's coordinator (mbp) may not message or read this Tower. A person at
this machine allows it with: afx peer coordinator allow") is shown while all of these hold: this
Tower is connected; its latest listing names a coordinator other than itself; and no person has
answered under the current registration. It depends on the answer, not on which grants exist. It
appears in `afx tower status`, `afx peer list`, `afx peer coordinator`, `codev doctor` (as an
information line, not a failure; `doctor` asks the running Tower, and says nothing about it when
Tower is not running) and the dashboard's Peers panel.

Not at Tower start: Tower starts as a daemon whose output a person rarely sees, and it knows the
coordinator only after its first listing. To have that listing, a Tower refreshes its peer listing
once after each tunnel connect whose `auth_ok` states a relay (within the listing's existing call
budget, contract section 3).

### 5. The question at connect (issue item 3, continued)

`afx tower connect` (every form: browser, `--headless`, `--reauth`, re-registration) gains two
mutually exclusive options, `--allow-coordinator` and `--deny-coordinator`.

After the Tower key has been obtained and written, the command asks Codev Cloud for the peer
listing with that key. Then the first row that applies decides:

| Situation | What connect does |
|---|---|
| The listing names no coordinator, or has no `roles` (a cloud without the designation), or the cloud has no relay | Asks nothing, grants nothing, says nothing about it. With `--allow-coordinator`: "Your account has no coordinator; nothing was granted." The question stays unanswered, so the reminder appears if a coordinator is named later |
| The listing names this Tower as the coordinator | Asks nothing: "This Tower is your account's coordinator." |
| The listing cannot be read (cloud unreachable, a fault in front of it, a listing that does not fit) | Asks nothing, grants nothing: "Could not learn whether your account has a coordinator (…). A person can allow it later with: afx peer coordinator allow." Exits zero: the connection itself succeeded |
| A coordinator is named, but Tower is not running here, is older than this feature, or has not taken up the registration just written within 10 seconds of being signalled | **Checked before asking**, so a person is never asked a question whose answer cannot be stored. Asks nothing, grants and records nothing: "Tower is not running here, so the coordinator question was not asked. Once Tower is running, a person allows it with: afx peer coordinator allow" (for an older Tower, the existing advice to restart it). Exits zero, unless `--allow-coordinator` or `--deny-coordinator` was given, which could not be carried out: then non-zero. The question stays unanswered, so the reminder appears once Tower runs |
| The whole yes bundle exists under this registration | Asks nothing, and prints what the coordinator may do here now |
| Some role grants exist under this registration, but not the whole bundle | Prints what the coordinator may do here now, then asks the question; a yes adds what is missing |
| A coordinator is named, and stdin and stdout are both terminals, and neither option was given | Asks the question shown above. Only `y` or `yes` (any case) is a yes; Enter, anything else, or end of input is a no |
| A coordinator is named and `--allow-coordinator` was given | Grants without asking, printing the same lines as the question's text first. Refused before sign-in unless `--a-human-explicitly-approved-this` is also given |
| A coordinator is named and `--deny-coordinator` was given | Grants nothing and records the no |
| A coordinator is named (and the whole bundle does not exist), and stdin or stdout is not a terminal, and neither option was given | **Never assumes.** Grants nothing and records no answer. Prints "Tower 'buildbox' is connected." then an error naming both options and `afx peer coordinator allow`, and **exits non-zero** (Solution Approaches, E1) |

- A yes (or a no) is carried out by one call to the running Tower. For a yes, it turns the switch
  on and adds the missing grants of the bundle in one transaction. **The call names the
  registration the answer was given under** (the server and the Tower id connect has just written),
  and Tower refuses it if that is not the registration Tower holds at that moment, so an answer can
  never be bound to an earlier registration. If the call fails all the same (Tower stopped between
  the check and the call, or refused it), nothing is granted, connect says what was not done and
  names `afx peer coordinator allow`, and exits non-zero; the connection itself stands.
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
| `machineManager`: `state`, `since` | `harness`, `reason`, `readinessKnown`, `address`, `terminalId` are not read |

**`agents`** (capability `read`): each workspace's agents, and the gates they wait at.

| Field | From the local agents read |
|---|---|
| `generatedAt` | as is; `ide` (the IDE's availability and its reason) is not read |
| `workspaces[]`: `path`, `name`, `running`, `unreadable` | `unreadable` is `true` where the local read gives an `error`; the error's text and `lastUsed` are not read |
| `workspaces[].architects[]`: `name`, `agentState` | `agentState` is `{ state, since }` or null, plus, while `state` is `needs-input`, `needsInput` (`kind`, `screen`): identifiers only (amended by Issue #2191). `kind` is the served kind; `screen` is, for a `dialog`, the id of the screen Tower recognised from its fixed set (`dialog:account`, `first-run:folder-trust`, …), else null. The reader words it; an id it does not know reads as "needs a person". `needsInput` is optional: a Tower before #2191 does not send it. Nothing else of the served state: no `needsInput` summary or tool, which quote a command or a path, and no screen's words. `tabId` and `lastDataAt` are not read |
| `workspaces[].builders[]`: `id`, `issueId`, `protocol`, `phase`, `protocolPhase`, `progress`, `blockedGate`, `blockedSince`, `spawnedByArchitect`, `pr` (`number`, `merged`), `agentState` | `agentState` as for an architect; `issueTitle`, `planPhases` (which carry the plan's phase titles), `worktreePath`, `tabId`, `lastDataAt`, `pr.draft` are not read |

The **pending porch gates** are the builders whose `blockedGate` is set: the human output of
`afx machine agents` lists them first, under "Waiting at a gate", beside each workspace's builders.
Then, under "Needs a person" (Issue #2191), it lists the architects and builders at `needs-input`,
with the words the reader writes for each one's `needsInput`.

**`decisions`** (capability `read-decisions`): what waits on the owner and active architect follow-ups.

| Field | From the local decisions read |
|---|---|
| `generatedAt` | as is |
| `workspaces[]`: `path`, `name`, `hasFile` | the same workspaces the local read covers |
| `workspaces[].items[]`, or null where the file is absent or unreadable: `id`, `question`, `currentRuling` (`""` means waiting), `askedAt` | `askedAt` is the stamp's instant (ISO 8601), or null; every item of the `## Open` section, as the local read gives them. `bodyMarkdown`, `options`, `qa`, `fingerprint`, `problems`, `writable`, the raw stamp, the file's path, version and `## Ruled` section are not read |
| `workspaces[].followups[]`: `id`, `architect`, `title`, `owes`, `dueAt`, `openedAt`, `latestNewsAt` (Spec 2462) | Active only; not waiting on the owner. `dueAt` and `latestNewsAt` are null when absent. Never any posts or request threads. A Tower older than this omits `followups`; a current Tower sends an empty list if none are active. Follow-ups page after the workspace's items, by id. |

**Never read**, by any read: terminal contents, transcripts, message bodies (mailbox or outbox),
file contents other than the decisions fields above, issue and plan titles, and any reason or
error text Tower composed.

**Bounds.** The receiving Tower cleans and bounds every value before it encodes an answer, and the
asker refuses an answer with any value outside these bounds (section 7). The code points contract
section 5 excludes from `fromOwnerEmail` are removed from every string by the receiver and refused
in any string by the asker.

| Value | Bound |
|---|---|
| A path (`path`, `workspaces` entries of a volume, `byWorkspace[].workspace`) | 1 to 1 024 bytes as UTF-8. A workspace or volume whose path is longer is not listed; the answer counts them in `unlisted` (an integer, 0 when none) |
| A name or id (workspace `name`, agent `id` and `name`, architect `name`, builder `id`, `spawnedByArchitect`, `issueId`, `protocol`, `phase`, `protocolPhase`, `blockedGate`, harness `name`, decision `id`) | 1 to 256 bytes as UTF-8; enumerated values (`kind`, harness `name`, `state`, Machine Manager `state`, `needsInput.kind`) only from their local type's set |
| A screen id (`needsInput.screen`, Issue #2191) | 1 to 64 bytes: lowercase letters and digits in words joined by `:` or `-` (`dialog:account`), or null. The receiver sends only an id from its own fixed set |
| `repository` | 1 to 2 048 bytes as UTF-8, or null |
| `codevVersion` | 1 to 64 bytes |
| `question` | 1 to 1 000 code points; a longer question is cut to 999 and ends in "…" |
| `currentRuling` | 0 to 1 000 code points, cut the same way |
| Follow-up `title` and `owes` | Single lines of 1 to 200 and 1 to 500 code points respectively |
| A time (`since`, `checkedAt`, `generatedAt`, `blockedSince`, `askedAt`, `dueAt`, `openedAt`, `latestNewsAt`) | An ISO 8601 UTC instant of at most 32 characters, or null where the field allows null |
| A size, count or number (`total`, `available`, `free`, `fleetRss`, `rss`, `cpus`, `openDecisions`, `pr.number`, `unlisted`) | A JSON integer from 0 to 2^53 − 1, or null where the field allows null; `progress` 0 to 100 |
| `load.one`, `five`, `fifteen` | A finite JSON number, 0 or more |
| `volumes` | At most 16 per answer; `harnesses` at most 8 |

**Pages.** The contract's answer cap (65 536 bytes) will not rise (the service's answer to C-7), so
every read is paged, the same way for all three:

- **Entries.** A read's workspaces are its entries, in a fixed order: by `path`, byte order. Inside
  one workspace, the `agents` read's architects then builders, and the `decisions` read's items,
  are entries of that workspace. The `machine` read's agents stay with their workspace.
- **A page** is one answer. It holds as many whole entries as fit, in order. The `machine` read's
  machine-wide fields (`codevVersion`, `load`, `cpus`, `memory` totals, `volumes`, `harnesses`,
  `machineManager`) are on every page; its per-workspace lists (`workspaces`, `memory.byWorkspace`,
  each volume's `workspaces`) hold only that page's workspaces. A workspace whose own entries do
  not all fit is split: it appears again on the next page, marked `continued: true`, with the rest.
  The bounds above make every single entry, and the machine-wide fields, fit one page with room to
  spare, so a page always makes progress.
- **The cursor.** A page that is not the last carries `next`, an opaque string of at most 512
  bytes in the base64url alphabet, made by the receiving Tower; the last page carries `next: null`.
  The asker asks again with that string as `page` in the query payload and never reads or builds
  it. It names the last entry sent: the workspace's path, and the architect's name or the
  builder's id, or, for a decision item, its position in the file together with the file's
  version (below). The next page resumes after it in the order of that moment. Architects are
  ordered `main` first, then by name; builders by id; items in file order. A cursor the receiving
  Tower cannot read is refused `malformed`.
- **Decisions across pages.** The cursor of a `decisions` page that ends inside a workspace also
  carries that file's version (its SHA-256, which the local read already computes). If the file has
  changed when the next page is asked for, that workspace's items start again from the first item,
  marked `restarted: true`, and the asker replaces what it had for that workspace. So a workspace's
  decisions that exceed the cap arrive as consecutive pages of whole items, each read against one
  version of the file or restarted.
- **Between pages the Tower can change.** Each page has its own `generatedAt`. A workspace added
  before the cursor's position after the first page was read is not seen by that read; one removed
  is simply not listed again. The asker prints each page's time when the pages differ by more than
  a minute.
- **The asker** follows `next` itself and prints one result. Each page is one query, so pages count
  against the query rate limits (section 8). If a page is refused (rate limited, offline, …), the
  command prints what it has, says the read is incomplete and why, and exits non-zero; `--json`
  then carries `remote.complete: false`.

**The answer deadline.** Contract section 5 has the receiving Tower answer within 5 seconds, and a
read is never held. A read that the receiving Tower cannot build within 4 seconds (a loaded
machine, a slow disk) is answered `refused` with the new reason `busy` and `retryAfterSec`, rather
than leaving Codev Cloud to answer `504 no-answer`, which the asker would have to word as "cloud
unreachable". The asker prints "buildbox is too busy to answer this read now (busy); ask again in
N seconds" and exits non-zero. `busy` as a refusal reason is new between Towers and needs nothing
from the cloud, which does not read the body; it is given only to reads, which only Towers running
this code ask, so an older asker never receives it. A read refused `busy` counts against the query
limit like any answered query.

### 7. The commands (issue item 6)

| Command | What it prints |
|---|---|
| `afx machine --tower <tower> [--workspace <name>] [--json]` | The `machine` read of another of my Towers, printed by the same renderer as `afx machine`, under a line naming the Tower and when it was read. Fields that are not read are not printed |
| `afx machine agents [--tower <tower>] [--workspace <name>] [--json]` | New. Locally: this Tower's agents read in the shape above. With `--tower`: the same, from the other Tower |
| `afx machine decisions [--tower <tower>] [--workspace <name>] [--json]` | New. Locally: this Tower's decisions read in the shape above. With `--tower`: the same, from the other Tower |

- `--json` prints the read's object, with its pages joined; a remote one adds one field, `remote`:
  `{ "tower", "readAt", "pages", "complete" }`. The `agents` read's `--json` also adds `words` to
  each `needsInput` it carries (Issue #2191): the reader's own words for those identifiers, the
  same locally and remotely, never a field from the wire. For `agents` and `decisions`, which are new
  commands, the object is the same shape locally and remotely. For `machine`, the local
  `afx machine --json` is unchanged (the full local report) and the remote one is the read of
  section 6: the same field names and meanings, restricted to the fields listed there.
  `--workspace` without `--tower` narrows the local `agents` and `decisions` reads; `afx machine
  --workspace` without `--tower` prints the narrowed `machine` read in the remote shape.
- `<tower>` is one of my Towers by name, as `afx peer show` takes it. `owner@tower` is refused as
  not yet available (stage 3). This Tower's own name reads locally.
- Tower answers the local command and a peer from the same projection, so the local and remote
  shapes of `agents` and `decisions` cannot drift. The local route the commands call is
  `GET /api/peer/read?read=machine|agents|decisions[&tower=<tower>][&workspace=<name>]`
  (without `tower`, Tower answers from itself).
- **The query on the wire**: kind `query`, payload
  `{ "sentAt": <integer>, "what": "machine" | "agents" | "decisions", "workspace"?: "<name>",
  "page"?: "<cursor>" }`. `workspace` is a component under stage 1's rule; `page` is a cursor from
  an earlier page of the same read, with the same `workspace`. The payload is far below the
  102 400 bytes a query payload may have, and is hashed into the statement like any payload. The
  answer: status 200, outcome `answered`,
  `{ "v": 1, "outcome": "answered", "read": "<what>", "next": "<cursor>" | null, "unlisted": <integer>, "<what>": { … } }`.
  The asker checks that `read` is what it asked.
- **The asker validates every page strictly**: every field listed for the read is present with its
  type and within section 6's bounds, `continued` and `restarted` where present are booleans, and
  no string holds an excluded code point. An answer that does not
  fit is refused whole, naming the first field that did not fit and never its value. Fields it does
  not know are dropped, never printed and never passed to `--json`.
- A read is never held: offline, cloud unreachable, rate limited and every other answer but
  `answered` refuse it with the reason and exit non-zero, in the words `afx peer show` uses today
  (after a first page, as "incomplete", section 6).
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
- `grant --coordinator` is refused, as `afx peer coordinator allow` is, when the latest listing
  names no coordinator or names this Tower: no role grant is made for a holder nobody has seen.
  Its grants are bound to the registration Tower holds.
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
| The asking Tower predates reads | It never asks one; its discovery reader drops `reads` | `afx peer show` as today |
| The receiving Tower predates reads, asked for discovery by a newer Tower | Its answer has no `reads` | `afx peer show` lists the addresses and says it does not know what may be read there |
| The CLI is newer than the running Tower (upgraded, Tower not restarted) | The new local routes are missing | The existing older-Tower message: restart Tower |

The protocol version stays **1**. Every addition is a field older parties ignore or a `what` an
older receiver already refuses; nothing changes meaning.

### The contract with Codev Cloud (agreed by the service; final at the owner's spec approval)

Proposed to the architect, who took it to the service side. The service agreed C-1 and C-4 to
C-10, and changed C-2 and C-3 as written below (2026-12-08). The rows become final when the owner
approves this spec. The Tower half reads every new field as optional and treats absence as "no
role".

| # | What | Agreed | When absent (an older cloud) |
|---|---|---|---|
| C-1 | The designation | Named `coordinator`. At most one Tower per account holds it | — |
| C-2 | Who changes it | The service decides which Tower holds the role. It is set only in the owner's signed-in session; no route that accepts a Tower key or a personal access token sets, moves or clears it. The Tower half assumes nothing about how the role is given, and records every change of holder it observes (a replaced machine has a new Tower id) | — |
| C-3 | Its lifetime | Kept across a Tower's rename and key rotation; cleared when the Tower is deregistered or its row is deleted (including the deletion a name takeover performs). A coordinator that does not exist yet is not a Tower of the account, so it is never stated or listed with a role before it exists | — |
| C-4 | The statement | New field `fromTowerRoles`: a JSON array of the roles `fromTowerId` holds on its own account when C issues the statement, `["coordinator"]` or `[]`, for both kinds. Rule: at most 8 entries, each a string matching `^[a-z][a-z0-9-]{0,31}$`, none repeated. A present value outside the rule is `not-verified` (step 4). Unknown role names are ignored by R | R reads `[]` |
| C-5 | The listing | New field `roles` on `self` and on every entry of `towers`, with C-4's rule. At most one Tower in one listing (self included) holds `coordinator`; a listing that breaks either rule does not fit (contract section 3's strict reading). Codev 4.0.0's listing reader ignores unknown fields, so the field reaches every Tower | Read as `[]`: no coordinator known |
| C-6 | Reads on the relay | **No change at C.** Reads are relay calls of kind `query`, with new `what` values inside the payload, which C never parses. Same headers, same checks, same limits, same records. A query payload may be up to 102 400 bytes and is hashed into the statement, as today | — |
| C-7 | Read answers | **No change at C.** Outcome `answered`, status 200, at most 65 536 bytes, checked and passed through as today. The cap will not rise: reads stay split into three, and every read is paged (section 6, "Pages"), including one workspace's decisions | — |
| C-8 | Answers in C's care | C never stores or logs an answer's body, as for payloads (contract section 8). A read answer carries decision questions and rulings, which cross C inside TLS on each leg, as message bodies do | — |
| C-9 | Protocol version | Stays 1 | — |
| C-10 | Shared vectors | New cases in `packages/types/fixtures/peer-contract-vectors.json`: `fromTowerRoles` absent, `[]`, `["coordinator"]`, an unknown role (verified, ignored), and each way of breaking C-4's rule (`not-verified`); listings with and without `roles`, and with two coordinators (does not fit) | — |

The plan may plan the Tower code that reads C-4 and C-5; it is built only after the owner approves
this spec.

## Success Criteria

- [ ] **Fresh machine, yes.** A running scratch Tower connected to the stub relay, whose listing names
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
      After the stub gives the role to a third Tower, that Tower is admitted, the first is not, and
      the change is a line in `afx peer log`.
- [ ] **Bound to the registration.** After the Tower registers again (a new Tower id), its role
      grants match nothing, `afx peer grants` says why, and connect asks again; after `--reauth`
      they still match. An answer naming a registration Tower does not hold is refused.
- [ ] **Tower not running at connect.** No question is asked and nothing is recorded; the reminder
      appears once Tower runs.
- [ ] **Only a person silences the reminder.** `afx peer coordinator deny` without the human flag
      removes access but leaves the reminder.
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
- [ ] **Deadline.** A read the receiving Tower cannot build in time is refused `busy` within the
      contract's 5 seconds, never left to a cloud `504`.
- [ ] **Pages.** No answer exceeds 65 536 bytes. A Tower whose read would is read in pages that the
      asker joins into one result equal to the local read; one workspace's decisions larger than
      the cap arrive across pages of whole items; a decisions file changed between pages restarts
      that workspace's items; a page refused midway leaves the command incomplete and non-zero.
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
- **From the architect.** The contract with the service is agreed through the architect; its rows
  become final at the owner's spec approval, and nothing that reads C-4 or C-5 is built before
  then. The Tower half assumes nothing about how the service gives the role. Public text says "the account's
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

- Codev Cloud adds the designation (C-1 to C-3) and the two fields (C-4, C-5), as agreed; reads
  need nothing from it (C-6, C-7).
- A machine connected before its account has a coordinator is an "already connected" machine: it
  gets the reminder once its listing names one.
- Everything another Tower receives uses the new names from the first commit that adds it,
  whatever the state of issue #2126: the read is `what: "machine"`, and every field inside the
  remote reads is named as section 6 names it (`machineManager`, not `siteManager`). The remote
  read types are new and separate from the local report's types, so they take the new names at
  once, and no released Tower ever speaks two spellings on the wire. (Owner ruling main-171,
  2026-12-08.) Issue #2126 merged (PR #2130) before implementation began, so the local command
  family, routes and report types use the new names too (`afx machine`, `/api/machine*`).
- Local trust is unchanged: any process holding the local Tower key acts as the owner (Spec 1940,
  Decision 4).
- The coordinator's own Tower has remote messaging on; that is a person's act there, as today.

## Solution Approaches

### A. What the grant names

**A1. The role, named by the cloud's statement on every request** (chosen). Survives renames, the
role being given to another Tower, and the coordinator's machine being replaced. Costs one
statement field and one listing field at the cloud (agreed). Trust moves to whatever sets the role,
which happens only in the owner's signed-in session, which can already drive every connected Tower
through `/t/`.

**A2. The coordinator's Tower id, taken from the listing at connect.** Needs only the listing field
(C-5), not the statement field, and reuses today's grants unchanged. But a new holder of the role,
including a replacement machine with a new Tower id, means a person at every machine grants again,
which is the step this issue removes; and the prompt would name a Tower where the owner thinks of a
role.

**A3. The role, checked against the receiving Tower's cached listing.** No statement field, but the
check rests on a listing that can be minutes or days old and is not bound to the request by the MAC.
Rejected.

### B. How a read travels

**B1. A `query` with new `what` values** (chosen; agreed as C-6). No change at the cloud: it never parses the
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

**C1. Its own capability, `read-decisions`** (chosen; section 3). **C2. Inside `read`.** Fewer
words at the prompt, but no way to share status without people's text.

### D. Size

**D1. Keep the 65 536-byte cap and page every read** (chosen; section 6, "Pages"): no cloud change,
nothing is ever out of reach, and a realistic machine fits one page. **D2. Trim and name what was
left out**: simpler, but what is left out cannot be read, and a single workspace's decisions could
exceed the cap with no way to read the rest. **D3. A larger cap on query answers**: the service
declined it (C-7).

### E. A non-interactive connect told nothing

**E1. Connect, grant nothing, record nothing, exit non-zero** (chosen): never assumes, and a
script is told loudly, as the issue's "must be told explicitly" asks. **E2. Connect, warn, exit zero**: friendlier to scripts, but a required
answer is easy to miss. **E3. Refuse before sign-in unless an option is given**: the command cannot
know before sign-in whether the account has a coordinator, so every non-interactive connect would
need an option, breaking scripts on accounts that have none.

## Open Questions

**Critical (blocks progress)**

None. The contract was agreed by the service side (C-2 and C-3 as it changed them) and becomes
final at the owner's spec approval.

**Important (shapes the design)**

1. **Replies to the coordinator.** A coordinator's message arrives with a reply command, but the
   reply is accepted only if the coordinator's Tower grants the replying Tower, one
   `afx peer grant <tower> <address>` on the coordinator per machine, as today. Recommended: leave
   it so in this project (the issue asks what the coordinator may do on each machine, not the
   reverse); a grant on the coordinator naming "any of my Towers" as subject would be its own,
   owner-decided change.
2. **Agents' attention state in the `agents` read** is reduced to `state` and `since`. If the
   coordinator needs more (whether the agent is alive; the activity time), say so at the gate.

**Nice-to-know**

3. Whether 10 queries a minute per pair is enough for an overseeing agent that polls several reads
   per machine (three single-page reads a minute fits; a paged read spends one query a page).

## Test Scenarios

All with scratch Towers on their own ports and databases and Spec 1967's stand-in relay, taught the
new fields. No test touches the live Tower or a real cloud.

**Connect.**
- The question shown at a pseudo-terminal: `y`, `yes`, `YES` grant; `n`, Enter, `maybe`, end of
  input do not.
- Tower not running when a coordinator is named: no question is shown, nothing is recorded, exit
  zero; with `--allow-coordinator` or `--deny-coordinator`, exit non-zero; after Tower starts, the
  reminder shows.
- The answer call names a registration other than the one Tower holds (Tower still on the previous
  registration): Tower refuses it, nothing is granted, connect exits non-zero naming
  `afx peer coordinator allow`.
- `afx peer coordinator deny` without the human flag off a terminal removes the role grants and
  records no answer (the reminder stays); with it, records the no.
- Each row of section 5's table, including: no coordinator; this Tower is the coordinator; already
  allowed; listing unreadable (stand-in down, bodyless 502, a listing with two coordinators); older
  cloud (no `roles`, no relay); Tower not running; an older Tower.
- Non-interactive: both options; neither; `--allow-coordinator` without the human flag; both
  options together.
- Re-registration with a new Tower id asks again; `--reauth` does not.
- Partial role grants (`afx peer grant --coordinator --read` only): connect prints "may read this
  Tower; may not message it or read decisions" and asks; a yes adds the two missing grants and
  removes nothing. That grant alone counts as an answer: the reminder is gone.
- Every message about the coordinator (connect, `afx peer coordinator`, `afx peer list`) names what
  it may do now, for each combination of the three role grants.

**The role.**
- A message and each read from the coordinator under the yes bundle: delivered / answered.
- The same request with `fromTowerRoles` `[]`, absent, `["other"]`, and with `sameOwner: false`:
  refused `no-grant`, nothing stored, recorded.
- `fromTowerRoles` breaking its rule (not an array, 9 entries, a repeated name, an upper-case name):
  `not-verified`, nothing stored.
- The stub gives the role to a third Tower: the third is admitted, the first refused, the change logged; a
  rename of the coordinator changes nothing.
- Out of order: after a listing names the new holder, a delayed but valid statement from the former
  holder issued before that listing arrived records no change back; it is still admitted or refused
  on its own statement.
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
- A read that cannot be built within 4 seconds (the stand-in's receiving Tower given a slowed
  machine probe): refused `busy` with `retryAfterSec` well inside the 5-second deadline, never a
  `504`; the asker's wording.
- Discovery under read-only grants answers with no addresses and `reads`; under the yes bundle,
  every architect and all three reads; an older asker's reader drops `reads`.
- The sentinel test of the success criteria.
- Excluded code points in a workspace name and a question: removed by the receiver; injected past
  it (a forged answer from the stand-in), refused by the asker naming the field.
- A question of 1 200 code points arrives cut to 1 000, ending in "…".
- A Tower with enough workspaces to pass 65 536 bytes, for each read: the pages join to the local
  read exactly; no page exceeds the cap; a workspace split across pages is marked `continued`.
- One workspace whose decisions alone pass the cap: consecutive pages of whole items; the file edited
  between two pages restarts that workspace's items, marked `restarted`, and the joined result is
  the new file's; a forged or stale cursor is refused `malformed`.
- A page refused midway (the stand-in rate-limits the second page): the command prints the first,
  says it is incomplete and why, exits non-zero; `--json` has `remote.complete: false`.
- A workspace path over 1 024 bytes is not listed and is counted in `unlisted`.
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
| A role grant trusts a Tower the owner did not expect after the role is given to another Tower | Low | High | The role changes only in the owner's signed-in session (C-2), which can already drive every Tower through `/t/`; every change of holder is logged and shown in `afx peer grants` |
| A machine re-registered to another account trusts that account's coordinator | Low | High | Role grants are bound to the registration they were made under |
| A stolen key of the coordinator's Tower now reaches every machine that said yes: delivered mail to every architect, and status and decision reads | Low | High | This amplification is the feature, and the owner accepts it at the gate. Bounds: reads are read-only and allowlisted; builders, shells and the Machine Manager are never reached; every request is in `afx peer log` on both sides; `afx peer coordinator deny` or `afx peer off` on any machine cuts it off there; replacing the key closes its tunnel (contract section 1) |
| An agent answers the question or passes `--allow-coordinator` | Low | High | Asked only at a terminal; the option needs the human flag; role files and skills forbid it; the same convention as `afx peer grant` |
| A field added to a local machine read leaks to other Towers | Medium | Medium | Reads are allowlisted projections in `codev-types`; the key-set test fails on any extra field |
| Private text reaches another Tower through a read | Low | Medium | Only the decision question and ruling, under their own capability, cut to 1 000 code points; harness and Machine Manager reasons are never read |
| The contract changes after Tower code exists | Medium | Low | C-4/C-5 readers are built only after confirmation; reads need no contract change |
| A read answer outgrows the cap | Low | Low | Every read is paged; bounds make each entry fit a page |
| Pages of one read see a Tower that changed between them | Medium | Low | Cursors name entries, not positions; a changed decisions file restarts its workspace; each page carries its own time |
| A non-interactive connect fails scripts on accounts with a coordinator | Medium | Low | The error says the Tower is connected and names the option; accounts without a coordinator are unaffected |

## References

- `codev/specs/1940-tower-to-tower-messaging-proto.md` — Decisions 4 (trust, grants), 6
  (discovery) and 9 (commands)
- `codev/specs/1967-tower-to-tower-messaging-stage.md` — the wire contract (sections 3 to 8)
- `codev/specs/2041-site-manager-a-machine-scope-a.md` — the machine report and the Machine Manager
- Specs 2045 and 2093 — the agents and decisions reads
- Issue #2125 and its first comment (the architect's brief); issue #2126 (the machine rename);
  issue #1968 (stage 3)
