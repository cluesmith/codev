# Specification: Builders say how far along they are, in steps of ten percent, and every list of builders shows it

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

## Problem Statement

The owner asked for this in his own words: "whenever a builder updates its progress to the
architect, it gives a[n] estimate of what fraction is completed (in 10 percent increments). It
should bubble up through the ui."

Today a builder row says a phase and "last active". Neither says how much of the work is behind
the builder, so the person and the architect ask, or read the builder's screen. Each builder
knows its own position best, and nothing records what it knows. The owner reads these lists on a
phone, so whatever is added must take no room.

## Current State

**No record of the builder's own view.** Porch keeps each project's state in
`codev/projects/<id>-<name>/status.yaml` (phase, plan phases, gates, PR history). Nothing in it,
or anywhere else, holds the builder's judgment of how far along it is.

**A different percentage is already shown, and it is not the builder's.** `calculateProgress`
(`agent-farm/servers/overview.ts`) derives a percentage from the phase alone: an even split of
the protocol's phases, with SPIR's plan phases counted. It knows nothing of how big a phase is,
so a builder that has just entered `implement` and one that is nearly through it show the same
figure. It appears as:

| Surface | What a person sees today |
|---|---|
| Workspace page (dashboard Work tab, and VS Code's Work view, which renders the same `BuilderCard`) | A **Progress** column: an 80 px green bar (yellow when blocked) and `N%` beside it; `0%` and an empty bar for a builder porch does not drive |
| `afx machine agents` (and `--tower`) | `N%` in each builder line, after the phase |
| VS Code sidebar builder row tooltip | `Protocol: … \| Mode: … \| Progress: N%` |
| Stream Deck touch strip | A bar (no number) |

The same computed number travels as the field `progress` (an integer 0–100, required) in
`OverviewBuilder` (`types/api.ts`), `MachineBuilderRow` (`types/machine-reads.ts`) and
`PeerAgentsBuilder` (`types/peer-reads.ts`), whose Tower-to-Tower rule (`PEER_READ_RULES.agents`)
requires it. An older Tower reading a newer one fails the read if it is missing.

**Where the phase is shown and read.**
- `afx status` reads each builder's live `status.yaml` from its worktree
  (`discoverBuildersWithStatus`) and prints `ID, Owner, Type, Profile, Phase, Gate, Last active`.
  `--json` carries `porchPhase` and the rest, and has no `progress` field.
- The Tower page (`apps/web/src/machine`) prints each builder's phase as muted text,
  `implement 2 of 3`, followed by its gate and PR chips. It shows no percentage.
- The VS Code sidebar shows the phase as a group header (grouping by stage) or as a `[phase] `
  label prefix (grouping by area). The row's dim description carries its profile and held counts.
- The workspace page's builder rows show no phase.

**Messages to the architect.** Tower frames every builder → architect message in
`formatMessageForTarget` (`tower-routes.ts`) using `formatBuilderMessage`
(`utils/message-format.ts`):

```
### [BUILDER builder-aspir-2458 MESSAGE → architect | 2026-12-18T15:55:45.052Z] ###
<body>
###############################
```

Two pieces of code read that header line:
- **Tower's delivery check** (`mailbox-delivery.ts`) reduces the first line to its letters and
  digits (`echoNeedle`) and watches for it on the recipient's screen. It does the same with the
  stored head (`framesLeftOnLine`) to recognise its own frame left on an input line. It reads no
  field of the header.
- **The web app's conversation parser** (`apps/web/src/conversation/model/messages.ts`) parses
  `### [<sender part> → <to> | <time>] ###` and derives the sender's name from the sender part.

The frame is deliberately three lines: `message-write.ts` sends a frame of 4 or more lines, or
over 256 bytes, as a bracketed paste (#1567).

**Porch writes.** Every porch state write commits and pushes `status.yaml`
(`writeStateAndCommit`). Porch already keeps one thing of its own out of git: failed-check logs
in `codev/projects/<id>-<name>/checks/`, a folder whose own `.gitignore` reads `*`.

## Desired State

A builder says how far along it is with `porch progress <id> <percent>`, in steps of ten. It does
so when it starts each phase and before each message to its architect. The figure then shows,
as plain text, wherever builders are listed, and rides on the header of every message the
builder sends its architect. Where no figure has been said, nothing shows: never `0%`. Wherever
a person sees a percentage for a builder, it is the builder's own figure. The phase-computed
percentage is no longer shown to anyone.

### The record: `porch progress`

```
porch progress [id] <percent>
```

- `<percent>` is one of `0 10 20 30 40 50 60 70 80 90 100`, written as plain decimal digits.
  Anything else (`45`, `40%`, `-10`, `110`, `4e1`, `040`, empty, missing) is refused with exit
  code 1 and a message naming the allowed values, and nothing is written.
- `[id]` is optional, auto-detected as for every porch command. With one positional argument,
  it is the percent; with two, the first is the id.
- An unknown project is refused (`Project <id> not found.`), as every porch command refuses one.
  A builder with no porch project (soft mode) therefore has no figure, and shows nothing.
- It finds the project as every porch command does (`findStatusPath`). In a builder's worktree,
  that is its own project. From the main checkout, an id resolves to the builder worktree holding
  that project, and only otherwise to main's copy, as `porch status` and `porch approve` resolve
  it. `porch -C <dir>` chooses where porch runs. No branch rule applies: porch's base-branch guard
  belongs to its commit path, which this command never enters. A figure written into main's own
  copy is harmless, since no reader reads one there.
- The figure may go down. Setting the figure it already has is accepted and updates the time.
- It writes `codev/projects/<id>-<name>/local/estimate.json`, in the same project folder as
  `status.yaml`:

  ```json
  {"estimate":40,"setAt":"2026-12-18T16:20:00.000Z"}
  ```

  `setAt` is an ISO 8601 UTC instant. The write is atomic (temporary file and rename, both inside
  `local/`), so a reader sees the old file or the new one, never a partial one.
- `local/` is porch's own folder of state that is never committed. Porch creates it with a
  `.gitignore` reading `*`, as it does for `checks/`. A figure written at any time, including
  after porch's merge task and after the merge, changes nothing git sees: no tracked file
  changes, `git status --porcelain` stays empty, no commit, no push, and the PR's head does not
  move.
- It does not touch `status.yaml`. It never blocks `porch next`, `porch done` or any gate, and
  no porch command requires a figure.
- On success it prints the figure it recorded and asks Tower to refresh its views (best effort,
  as other porch commands that change what pages show already do).
- `porch status` gains one line: `estimate: 40% (set <time>)`, or `estimate: not set`.

**Reading the record.** One reader function, shared by every surface, returns
`{ estimate: number; setAt: string } | null`. The record is valid only when the file is at most
1 KiB and parses as a JSON object, `estimate` is one of the eleven allowed integers, and `setAt`
is an ISO 8601 UTC instant (`YYYY-MM-DDTHH:MM:SS[.fraction]Z`) that names a real time. Under any
other condition the whole record is `null`, never half of it: a missing file, an oversized or
unparseable one, a value outside the eleven, or a missing, non-string, zoned (`+02:00`) or
impossible (`2026-02-30T…`) `setAt`. A reader never throws on it and never shows a guess.
Surfaces that show only the figure take its `estimate`; `porch status` and `afx status --json`
also take `setAt`.

### Messages to the architect

When a builder's message to an architect is framed within one workspace and the builder has a
figure, the header carries it in the sender part:

```
old: ### [BUILDER builder-aspir-2458 MESSAGE → architect | 2026-12-18T15:55:45.052Z] ###
new: ### [BUILDER builder-aspir-2458 MESSAGE · 40% → architect | 2026-12-18T15:55:45.052Z] ###
```

- Tower reads the figure from the sender's worktree when it frames the message, so a builder on
  an older `afx` CLI still sends it. It finds the sender's worktree through its builder record
  (sender id and workspace). It finds the project folder inside it through the same resolution the
  pages use (`discoverBuildersWithStatus`'s match of worktree name to project folder, with
  zero-padding and case-insensitive keys), shared as one function. So the header and the page can
  never disagree about which figure is a builder's. The figure is the one current at the send. A message held and
  delivered later keeps it, as it keeps its time.
- Only the shared reader's validated integer is ever put into the frame, and it is formatted by
  Tower (`· <n>%`), never copied from the file. The file sits in the builder's own worktree, where
  an agent could write it by hand. A value carrying `] ###`, a newline, or anything else outside
  the eleven integers is read as no figure, so the header is exactly today's. No file content can
  forge `### [...] ###` framing.
- With no figure, or an unreadable one, the header is exactly today's. The message is never held
  or refused because of the figure.
- Only the builder → architect frame within one workspace carries a figure. `--raw` sends (no
  frame), messages from architects, builder → builder messages, the pseudo-senders (cron,
  notices, import) and frames to another workspace or another Tower are unchanged.
- The frame stays three lines. The header grows by at most 8 bytes (` · 100%`).
- Tower's delivery check is unchanged and keeps working: the first line is still unique by its
  timestamp, and the stored head is the same text that was written.
- The web app's conversation parser reads both headers. The sender's name is the same with or
  without a figure (`builder-aspir-2458`, not `builder-aspir-2458 MESSAGE · 40%`). The
  conversation view does not show the figure, since it is not one of the listed surfaces.

### Where it shows

The field is named `estimate` everywhere: `number | null`, `null` when unset. The computed
`progress` stays in the wire formats that require it, and no surface shows it to a person.

| Surface | Set (40) | Unset |
|---|---|---|
| `afx status` table | A new **Estimate** column after **Phase**: `40%` | Empty cell |
| `afx status --json` (each builder) | `"estimate": 40, "estimateSetAt": "<ISO>"` | `"estimate": null, "estimateSetAt": null` |
| Workspace page builder row (dashboard, and VS Code's Work view) | The **Progress** column shows `40%` as plain text in its existing secondary text style; the bar is gone | Empty cell |
| Tower page builder row | `40%` as muted plain text right after the phase text (`implement 2 of 3`), before the gate and PR chips | Nothing |
| VS Code sidebar builder row | `40%` first in the row's dim description (`40% · <profile> · …`); tooltip `Estimate: 40%` in place of `Progress: N%` | Description as today; the tooltip has no percentage |
| `afx machine agents` builder line | `40%` after the phase phrase, in place of the computed figure | No percentage |
| `afx machine agents --json` and `--tower` | `"estimate": 40` | `"estimate": null`; absent from an older Tower |

- **No bar, no colour, no new control, no explaining line.** The figure takes the text style
  already used beside it.
- **Accessible name.** Wherever a page shows the figure, a screen reader hears it as the
  builder's estimate ("builder's estimate 40%"), since it is a judgment, not a measurement. In
  VS Code the row's accessibility label says the same. The visible text stays `40%`.
- **Phone width.** At 390 CSS px wide, no builder row on the workspace page or the Tower page
  wraps to more lines, or grows taller, with a figure than without one. Removing the bar also
  narrows the workspace page's Progress column, which leaves more room for the title.
- **Staleness is out of scope.** A figure stands until the builder says another. The record keeps
  the time it was set, `porch status` shows it, and `afx status --json` carries it as
  `estimateSetAt`, read from the worktree's file like the rest of `afx status`'s porch state,
  whether or not Tower is up. A reader who needs to judge freshness has it. No surface greys out
  or hides an old figure: doing so would be a second judgment laid over the builder's, and the
  builder is told to restate its figure at every phase change and before every message.
- **Stream Deck** is not changed: it shows a bar and no percentage, and the issue does not list
  it. It keeps the computed bar.

**Wire formats.**
- `OverviewBuilder.estimate?: number | null` (`types/api.ts`). Tower always sends it (`null` when
  unset). A client treats an absent field (an older Tower) as `null`.
- `MachineBuilderRow.estimate: number | null` (`types/machine-reads.ts`).
- `PeerAgentsBuilder.estimate?: number | null` (`types/peer-reads.ts`), with the rule
  `{ kind: 'integer', max: 100, step: 10, nullable: true, optional: true }` in
  `PEER_READ_RULES.agents`. The integer rule gains an optional `step`: a value that is not a
  multiple of it fails the check, as a value over `max` does. So `45` fails exactly as `110`
  does, and an asking Tower never shows a value outside the eleven. The answering Tower sends
  only what the shared reader returned. Optional, so a read of an older Tower still checks. A
  newer field reaching an older Tower is dropped there, as every field not on its allowlist is.

### What tells a builder to do it

- **The builder role, both trees** (`codev/roles/builder.md`, `codev-skeleton/roles/builder.md`):
  set your estimate with `porch progress <id> <percent>` when you start each phase and before
  each message to your architect. It is your own judgment of how much of the whole project is
  done, in steps of ten; it may go down.
- **The protocol prompts, both trees.** One shared fragment, resolved through the four-tier chain
  like every framework file, is rendered by porch into every phase task it hands out, for every
  protocol, so a project told nothing at spawn is still told at its next phase. Each protocol's
  spawn prompt (`builder-prompt.md`, "Notifications") names it beside `afx send architect`.
- **The porch skill** (`.claude` and `.codex`, both trees) lists `porch progress`. The afx command
  reference names the new column and field.

### Cleanup and the worktree check

`codev check worktree` and `afx cleanup` read the same keep-list definitions
(`agent-farm/lib/keep-list.ts`). Today the default keep list (`codev/projects/**`) would make an
ignored file under a project folder a "keep-list file that would be lost". Porch's `local/` folder
(the figure and its `.gitignore`) is therefore defined as never kept. `codev check worktree` does
not count it as uncommitted or as a keep-list file that would be lost. `afx cleanup` neither
copies it nor names it as a reason to keep the worktree.

## Success Criteria

- [ ] `porch progress <id> <p>` with each of the eleven allowed values writes
      `local/estimate.json` holding that value and the time it was set. Any other value is refused
      with exit 1 and nothing written.
- [ ] After `porch progress`, in a git repository: `git status --porcelain` is empty, no commit is
      made, `HEAD` is unchanged, and nothing is pushed. This is pinned by a test, including a write
      after the merge task.
- [ ] `codev check worktree` on a worktree holding the figure reports it neither as uncommitted
      nor as a keep-list file that would be lost. `afx cleanup`'s evaluation names no reason for it
      and does not copy it. Both are pinned by tests.
- [ ] `porch progress` never changes `status.yaml`. No porch command requires a figure.
- [ ] The shared reader returns `{ estimate, setAt }` for a valid file. It returns `null` for a
      missing, oversized or unparseable file, a figure outside the eleven, or a `setAt` that is
      missing, not a string, zoned or impossible, and it never throws.
- [ ] The Tower-to-Tower rule refuses `45` and `110` alike, and accepts `null` and an absent field.
- [ ] `afx status` shows an **Estimate** column (`40%` / empty). `afx status --json` carries
      `estimate` and `estimateSetAt` (both `null` when unset), with or without Tower running.
- [ ] The overview, machine and peer reads carry `estimate`; an older Tower's read (no field) still
      checks and shows nothing.
- [ ] The workspace page's builder row shows `40%` as plain text, no bar, empty when unset, and
      `100%` at 100. Its accessible name says it is the builder's estimate.
- [ ] The Tower page's builder row shows `40%` after the phase, nothing when unset, and its
      accessible name says it is the builder's estimate.
- [ ] At 390 px wide, neither page's builder row gains a line or grows taller because of the
      figure. This is pinned in the browser suite, phone width first.
- [ ] The VS Code sidebar row shows `40%` first in its description, its tooltip says
      `Estimate: 40%`, and no row or tooltip shows the computed percentage.
- [ ] `afx machine agents` prints the figure in the builder line when set and no percentage when
      unset.
- [ ] A builder → architect message from a builder with a figure has the header
      `### [BUILDER <id> MESSAGE · 40% → <to> | <time>] ###`. Without a figure it is
      byte-for-byte today's shape. Raw, cross-workspace and non-builder frames are unchanged.
      The frame stays three lines.
- [ ] Tower's delivery check confirms such a message as it does today, and recognises such a frame
      left on an input line (unit tests on `echoNeedle`, `submitEvidence` and `framesLeftOnLine`
      with a figure in the header).
- [ ] The web conversation parser reads old and new headers to the same sender name.
- [ ] The builder role, the shared phase fragment, the spawn prompts and the porch skill say when
      to set the figure, in both trees.
- [ ] None of the three places that showed the computed figure to a person (`BuilderCard`,
      `machine-render`'s builder line, and VS Code's `builderRowTooltip`) reads `progress` any
      more. Stream Deck's bar is excepted, as stated.
- [ ] The page-row browser tests run in a config that `dashboard-e2e.yml` runs. The workflow is
      dispatched once on the gate head, and the run is named in the PR.

## Constraints

**The issue's design** (the architect: "keep to it unless you find it wrong; then say so before
building around it"), with the architect's three rulings of 2026-12-18 on the points this spec
raised:

- **Where it lives.** "In the builder's own project record, written only by porch:
  `porch progress <id> <percent>`, where percent is 0, 10, … 100 and anything else is refused. It
  records the figure and when it was set. It may go down (a builder that finds more work says
  so). A builder with no porch project shows nothing."
  *Ruling 2:* a small file of porch's own beside `status.yaml`, kept out of git the way the check
  logs are. `afx cleanup` and `codev check worktree` must not count it as work that would be lost,
  and a write after porch's merge task must change nothing git sees; both are pinned with a test.
  It is not on main after the merge, and that is right.
- **When a builder sets it.** "At each phase change and before any message to its architect. The
  protocol prompts and the builder role say so, in both trees. Porch does not block on it."
- **With every message to the architect.** "A builder's message to its architect carries the
  current figure: in the header if that is safe for the delivery check that reads the header,
  otherwise as the first line. Nothing is added when no figure is set."
  *Ruling 3:* in the header, read by Tower. Every reader of that header line in the repository is
  listed in the PR, with what changed. The exact old and new header lines are given at the gate.
- **Where it shows.** "`afx status` (a column; [the figure] in `--json`, null when unset), the
  workspace page's builder rows, the Tower page's builder rows, the VS Code sidebar's builder
  rows, and `afx machine agents` (and so `--tower`, a bounded additive field)."
  *Ruling 1:* the field is named `estimate` everywhere, `afx status --json` included. Wherever a
  person sees a percentage it is the builder's own figure, plain text, nothing when unset; the
  bar goes. The computed `progress` stays only where wire formats need it. The loss is said
  plainly in the PR and at the gate, and shown in the pictures.
- **How it looks.** "Plain text beside the phase: `40%`. No bar, no colour, no new control, no
  explaining line. Nothing at all when unset: never `0%` for 'not said'. Its accessible name says
  it is the builder's estimate, since it is not a measurement."
- **Database.** "None expected: it is read where the phase is read." None is used.
- **Tests.** "Unit tests for the command and each reader; the page rows in the browser suite,
  phone width first. Never a person's live Tower."

**The architect's brief.** The figure is plain text beside the phase, nothing else. A row that
wraps or grows at 390 wide because of it is a fault to fix. The gate brings pictures at phone
width first, main beside this build, of the workspace and Tower builder rows with a figure set,
unset and at 100. The dashboard browser suite runs once on the gate head. A changed skill means
merging `origin/main` and regenerating `shipped-skill-hashes.ts` before the gate.

**System constraints.**
- Every framework change goes into both `codev/` and `codev-skeleton/`. Framework text is
  delivered through the four-tier resolver, never fetched by path.
- `codev-sdk` and `codev-core` stay isolated. Types live in `codev-types`.
- Every message writer still routes through the inbox and the render gate. The figure only
  changes the frame's text before it is stored.
- Tower-to-Tower reads are an allowlist with bounds. A new field is optional, so mixed versions
  keep working.
- Tests never use the live Tower on port 4100 or the live Machine Manager. A trial Tower gets its
  own port and its own `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`.

## Assumptions

- Builders follow their role and prompts. Porch cannot check that a figure was set before a
  message, and does not try. A builder that never sets one shows nothing.
- Builders already running when this ships learn of it at their next phase (porch hands them the
  fragment) or at a context refresh. Until then they show nothing.
- Pages served by a Tower are its own build, so the page and the overview it reads agree. VS Code
  may talk to an older Tower, hence the optional overview field.
- The only code that parses the builder header's fields is the web conversation parser. The
  delivery check reads its letters and digits only. This was grepped across the repository (the
  VS Code extension, the render gate and its tests, the conversation views, the skill and role
  texts and documents in both trees). Docs that print an example header are updated where they
  describe the builder frame.

## Solution Approaches

### Where the figure is written

**A — in `status.yaml`, committed and pushed like every porch write.** A single record, and it
travels with the PR. But a figure before each message means a commit and a push each time. Each
push re-runs CI on an open PR, and every commit lands on main, since PRs merge without squashing.
A figure set after porch's merge task moves the head that task named, so the merge must be
re-planned. Rejected.

**B — in `status.yaml`, uncommitted.** No commit noise, but the tree is dirty between porch
writes. Any figure set after the merge leaves a modified tracked file, which makes `afx cleanup`
refuse and needs a person. Rejected.

**C — a file of porch's own beside `status.yaml`, out of git (chosen; the architect's ruling 2).**
Porch is still the only writer, readers find it in the folder they already read, and git never
sees it. The cost is a second file per project, and a keep-list exception so cleanup does not
treat it as data.

### How the message carries the figure

**A — in the header's sender part (chosen; ruling 3).** The delivery check matches only the
letters and digits of the first line, which the timestamp keeps unique, so a figure there is
safe. The frame stays three lines. The sender part already has a ` · ` form
(`REMOTE, your Tower · …`). One parser in this repository must learn it.

**B — as the first line of the body.** No header reader changes, but every builder message
becomes four lines and so goes by bracketed paste (#1567). That is a delivery change to every
message, made as a side effect. Rejected.

**C — from the CLI rather than Tower.** The CLI would read the figure and send it in the request.
This needs a new route field, and a builder on an older CLI would send none. Tower already knows
the sender's worktree. Rejected.

### Where the instruction lives

**A — a line added to every phase prompt of every protocol, in both trees.** About forty files.
It misses an adopter's own prompts and any protocol added later.

**B — one shared fragment porch renders into every phase task, plus the builder role and spawn
prompts (chosen).** One text per tree, resolved like other framework files, so an adopter can
override it. It reaches every protocol and any project at its next phase.

## Open Questions

**Critical:** none. All three were settled by the architect on 2026-12-18.

**Important:** none open.

**Nice-to-know:**
- Whether the Stream Deck should drop its computed bar too. It shows no number and is not listed,
  so it is unchanged here and named at the gate.
- Whether the porch check logs should move into `local/` one day. Out of scope.

## Test Scenarios

**`porch progress` (unit).**
1. Each of 0…100 in tens is written: the file holds the value and a valid `setAt`; the output
   names it.
2. `45`, `40%`, `-10`, `110`, `040`, `4e1`, `''` and a missing value are each refused with exit 1;
   no file is created and an existing one is unchanged.
3. Two arguments (`porch progress 2458 40`) and one (`porch progress 40`, auto-detected) both work.
4. Unknown project: refused, nothing written.
5. Going down (60 then 30) and repeating (40 then 40) are accepted; the time updates.
6. In a real git repository with a remote: after a write, `git status --porcelain` is empty, `HEAD`
   is unchanged, nothing is pushed, and `status.yaml` is byte-identical. The same holds for a write
   after porch's merge task.
7. `local/.gitignore` is created once with `*` and is itself ignored.

**Reader (unit).** Valid file; missing file; >1 KiB; invalid JSON; a JSON array; `estimate` 45,
`"40"`, negative, 110 or missing; `setAt` missing, a number, `2026-12-18T16:20:00+02:00`,
`2026-02-30T10:00:00Z` or `yesterday`. Each gives the whole record or `null`, never half of one,
and never throws.

**Cleanup and check (unit).** `codev check worktree` on a worktree with the figure: the
`uncommitted` and `ignored` checks do not list it. `afx cleanup`'s keep list does not include it.
A real keep-list file beside it is still kept (the exception is no wider than `local/`).

**Readers (unit).**
- Overview row: `estimate` set or `null`; soft builder `null`.
- `afx status`: the column and JSON with the figure set and unset, with Tower down.
- Machine row and peer read: the field is carried; a read without it checks; `null` checks;
  `45` and `110` each fail the rule. The `step` addition leaves every existing integer rule
  unchanged.
- `machine-render`: the line shows `40%` when set and no percentage when unset or absent.
- VS Code: the description, tooltip and accessibility label for set and unset.
- `BuilderCard`: text `40%`, no `.progress-bar`, empty cell when unset, `100%` at 100, accessible
  name.
- Tower page row: the same.

**Message header (unit).**
- `formatBuilderMessage` with and without a figure: exact header text, three lines.
- `formatMessageForTarget`: a builder sender with a figure gets it; a sender with an unreadable
  figure gets today's header; raw, architect, cross-workspace and pseudo-senders are unchanged.
- A hand-written `estimate.json` whose value is `"40] ###"`, `"40\n### [ARCHITECT"` or `45`
  yields byte-for-byte today's header.
- The header path and the page agree: a builder whose project folder is zero-padded or keyed in
  capitals (`0386-…`, `ENG-123-…`) shows the same figure in both.
- `echoNeedle`, `submitEvidence` and `framesLeftOnLine` work on a header carrying a figure.
- Web `messages.ts`: old and new headers give the same `from`. A `REMOTE, your Tower · …` header
  still parses as before.

**Browser suite (dashboard-e2e, phone width first).** The suite joins `PEERS_SUITE`, run by
`playwright.peers.config.ts`: a fresh Tower on a throwaway port with its own state and socket
folders, never the live Tower, and already a step of its own in `dashboard-e2e.yml`. Like the
suites there, it route-mocks the reads it asserts (the workspace overview and the machine agents
read), with builders whose figure is set (40), unset and at 100. If the plan finds it needs a
config of its own, that config gets its own `dashboard-e2e.yml` step in the same PR, or the
dispatched run would not exercise it. At 390×844 first, then at desktop width:
- Workspace page rows: the text, no bar, the accessible name, and the same row height for set and
  unset.
- Tower page rows: the text after the phase, nothing when unset, the accessible name, and the same
  row height for set and unset.

**By hand at the gate.** Screenshots at phone width first, main beside this build, of both pages'
builder rows with set, unset and 100. A real `afx send architect` from a builder with a figure,
seen arriving with the new header and confirmed delivered.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Rows with no figure lose today's bar and computed `%`, so a page shows less than before for unset builders | Certain | Low–Medium | Decided by the architect. Said plainly in the PR and at the gate, and shown in the pictures. The figure appears as soon as a builder sets one. |
| Another repository copies the conversation parser and misreads the new header | Medium | Low | The exact old and new header lines go to the architect at the gate. The figure sits in the sender part, which such a parser already treats as free text. |
| Builders forget to set the figure, so pages stay blank | Medium | Low | The role, every phase task and the spawn prompts say so. A blank cell is honest. |
| A message within 8 bytes of the 256-byte single-write limit now goes by bracketed paste | Low | Low | Bracketed paste is the tested path for longer frames. The frame stays three lines. |
| The keep-list exception hides a real file | Low | Medium | The exception is exactly porch's `local/` folder under a project folder. A test pins that a keep-list file beside it is still kept. |
| A reader trips on a malformed file | Low | Low | One reader with a size cap. Anything invalid is `null`, never an error, never a guess. |
| The figure grows a phone row | Medium | Medium | A browser test compares row heights for set and unset at 390 px. A fault found there is fixed, not reported. |
| The VS Code cockpit harness and the sidebar snapshot (`architect-tree.test.ts.snap`, which pins `Progress: 0%`) read what is removed | Certain | Low | Both are updated with the change. |

## References

- Issue #2458, and the architect's brief and rulings of 2026-12-18
- Spec 1313 (inbox-first messaging), #1567 (frame line and byte limits), #1574 (self-attesting
  frames), #1584 / #2427 (the delivery check)
- Spec 1229 (nothing a merge needs is written after it)
- Spec 1448 / 1951 (`afx cleanup` and `codev check worktree`, keep list)
- Spec 2045 / 2449 (machine reads and Tower-to-Tower reads)
- `codev/resources/arch.md` — Agent Farm Internals (message frames)
