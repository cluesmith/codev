# Specification: Named agent profiles: start a builder or an architect on a chosen command in one flag

## Problem Statement

The owner's words (2026-12-10), which every requirement below is held against:

> I want you to make it easier to spawn builders and architects with custom commands that might -- for example -- use a different harness or a different mode.

Today a workspace has one command per role. Running one builder on another harness, model or mode means
editing `.codev/config.json`, spawning, and editing it back, which changes every other spawn and restart in
between. And an agent that is restarted comes back as whatever the config says at that moment, not as what
it was started as. Affected: the owner and any architect starting agents on the owner's word.

The case that motivates this, as it happens today on the owner's machine: to run one architect on agy, the
person edits three things into a workspace's config (`shell.architect` = the agy command,
`shell.architectHarness` = `agy`, and a custom `harness.agy` block), runs `add-architect`, and restores the
file at once, so nothing on disk names agy. A Tower restart keeps the same agy process, but re-arms its
restart as Claude; a clean exit reruns agy with Claude's flags; and after a stop or a reboot the next workspace
start drops the architect altogether (finding 4).
This spec makes that one flag: a profile `{ command: agy …, harness: agy }`, with the `harness.agy` block
left in config for good, started by `--profile`, and still agy after every relaunch.

## Current State

Config: `shell.architect`, `shell.builder` (command, string or array) and `shell.architectHarness`,
`shell.builderHarness` (harness name). Layers, lowest first: defaults, framework cache, `~/.codev/config.json`
(machine), `.codev/config.json` (workspace), `.codev/config.local.json` (per-engineer). Harness resolution:
the named harness, else detected from the command's basename (claude, codex, opencode; gemini is retired),
else **Claude's harness** (#1062). Message delivery needs a screen profile, which exists for claude, codex
and agy only.

How each start path resolves its command today, read in the code, and what it does under this spec:

| Path | Today | Under this spec |
|---|---|---|
| `afx spawn` (fresh) | `--builder-cmd`, else `shell.builder`; baked into `.builder-start.sh` | `--profile`/`--cmd`, else default; recorded (R5) |
| Builder crash or clean exit | the launch script's loop reruns its baked command | unchanged |
| Tower restart, builder | builder's shellper survives; loop unchanged | unchanged |
| `afx spawn N --resume` | rebuilds the script from **current** config | from the record; `--profile` re-chooses |
| `afx workspace recover` | runs `afx spawn N --resume` | the record, through `--resume` |
| `afx refresh` (builders) | harness read from `.builder-start.sh` | the record's harness, then the script |
| `main` at `afx workspace start` | Tower: `TOWER_ARCHITECT_CMD`, else `shell.architect`; harness from **current** config | the row's record, else default; `--profile` |
| `add-architect` | same as main; takes `--name` only | `--profile`/`--cmd`, else default; recorded |
| Sibling recreated at workspace start | current config; kept only if the **workspace's** harness finds its conversation, or has none | the row's record; kept by its own harness |
| Architect crash relaunch, clean-exit rerun | harness re-read from **current** config at each exit | the row's record |
| Tower restart, architect | auto-restart re-baked from **current** config | the row's record |
| Sign-in gate | one harness for all of a workspace's architects | each agent's own harness (R5) |
| Mail screen-profile config tier | the workspace's `shell.*Harness` | the agent's recorded harness first |
| Machine Manager | `shell.machineManager`, else `shell.architect`; harness on its own row | unchanged (R12) |
| `afx architect` (no Tower) | `--architect-cmd`, else env, else config | unchanged (R12) |

Findings that shape the design:

1. **`--architect-cmd` never reaches an architect Tower starts.** Tower's architect launch and restart sites
   (main, sibling, startup reconcile, reconnect) read only `TOWER_ARCHITECT_CMD` and `shell.architect`; the
   flag sets an override in the CLI process alone, and is silently ignored by `add-architect`.
2. **Every architect relaunch re-reads current config.** The architect row has a `cmd` column, written at
   each start and never read. A config edit therefore changes a live architect at its next crash.
3. **`afx workspace stop` deletes every builder row of the workspace** (`clearRuntime`). A builder's choice
   cannot live on its row; its worktree is what survives until `--resume`.
4. **agy runs only through a custom harness, and only until a relaunch.** Detection does not know agy, so an
   `agy` command with no harness named falls to Claude's harness and is handed Claude's flags
   (`--append-system-prompt`, `--session-id`, `--settings`; agy's help lists only the last): #1062's class.
   With `shell.architectHarness` naming a custom `harness.agy` block, `buildCustomHarnessProvider` hands agy
   only that block's `roleArgs` (agy reads the role from its prompt argument): no conversation session, no
   lifecycle reporter, no context reset; its mail is delivered (agy has a screen profile). Once the config is
   restored, every relaunch reads Claude again: the auto-restart Tower re-bakes at a restart names `claude`;
   a clean exit's rerun hands agy Claude's role and session flags; and at the next workspace start the
   sibling's row is **pruned**, because its liveness is judged by the workspace's harness (Claude, which has
   sessions) and an agy architect has no conversation id (#1150's rule).
5. **One command, two meanings.** A builder's command is written unquoted into a bash script (a shell line:
   `$`, redirects and backticks are live, `$VAR` is expanded first); an architect's is split on whitespace
   and run with no shell (argv).
6. **The sign-in gate holds a workspace's architects together**, `main` and its siblings under one key and
   one harness; a sibling started later by `add-architect` is checked under its own key.
7. **What rows store today:** an architect row holds `cmd` (unread) and its conversation id; a builder row
   holds no command or harness; the Machine Manager's row holds its harness and conversation id.
8. **Pages:** VS Code's *Spawn Builder* runs `afx spawn` after issue and protocol picks, and a controller can
   open it through the command relay; its *Add Architect* sends a request to `main`, which runs
   `add-architect`. The web dashboard has no control that starts an agent.

Measured on this machine, without launching any agent (versions and help text only; codex was never run,
its version and flags were read from the installed package and its binary's strings):

| Program | Version | Codev can drive it | Screen profile | Model | Mode |
|---|---|---|---|---|---|
| claude | 2.1.341 | builder and architect: role, resume, lifecycle | yes | `--model` | `--permission-mode`, `--effort` |
| codex | 0.167.0 | builder and architect: role; no conversation resume | yes | `-m`/`--model` | `-c model_reasoning_effort=…` |
| agy | 1.5.27 | through a custom harness: role by its `roleArgs`; no conversation resume | yes | `--model` | `--mode accept-edits\|auto\|plan`, `--effort` |
| opencode | 1.4.0 | builder only | no | `-m provider/model` | `--agent` |
| gemini | 0.44.1 | no: retired built-in (#1338) | no | — | — |

So three programs can be driven here today: claude and codex by their built-in harnesses, agy by a custom
one. A model is chosen by the command's flag (`--model`), never by a `/model` command, which saves the
machine default.

## Desired State

A person writes named profiles once, then starts any agent on one by name:

```json
{
  "harness": {
    "agy": { "roleArgs": ["…"], "roleScriptFragment": "…" }
  },
  "profiles": {
    "agy":        { "command": "agy --model <model> --dangerously-skip-permissions", "harness": "agy", "for": ["architect"] },
    "codex":      { "command": "codex", "harness": "codex" },
    "opus":       { "command": "claude --model opus", "harness": "claude", "for": ["architect"] },
    "plan-only":  { "command": "claude --permission-mode plan", "harness": "claude", "choose": "person" }
  }
}
```

The `harness.agy` block is the one that already works (its role arguments elided here); it stays in
config, and nothing names it unless a profile does.

```
afx spawn 42 --protocol air --profile codex
afx workspace add-architect --name design --profile agy
afx workspace add-architect --name review --profile opus
```

Each agent keeps what it was started on through every restart, and `afx status` and the panels say what
each runs. Requirements:

**R1. Profiles.** A top-level `profiles` object maps a name to:
- `command` (required): the program and its arguments, as an array of words, or a string split on
  whitespace (as Tower splits an architect's command today; a word containing a space needs the array
  form). It is never handed to a shell: where Codev writes it into a builder's launch script it quotes each
  word, so it means the same for a builder and an architect (finding 5). Nothing is expanded or substituted;
  a word containing `$` or a backtick is refused, naming the profile, because a `shell.*` command moved into
  a profile would otherwise run with that text literally. (`shell.*` keeps expanding as today.)
- `harness` (required): a built-in harness (claude, codex, opencode) or a custom one defined in the
  `harness` block, which is how a program Codev has no built-in for (agy) is driven. Never detected, never
  defaulted.
- `for`: `["builder"]`, `["architect"]` or both (the default).
- `choose`: `"anyone"` (the default) or `"person"` (R3).

Read from the layers the workspace already reads; precedence: machine < workspace < per-engineer local. A
same-named profile in a higher layer replaces the lower one whole, never merged key by key (a merged profile
could pair a command with a harness nobody wrote together); `null` removes it. Names are lowercase letters,
digits and hyphens, at most 32; `default` and `one-off` are reserved. A malformed profile fails config load
naming the profile and the file, as a malformed `harness` entry does today. No profile is built in: `default`
is the workspace's `shell.*` command and harness, resolved and run as today.

**R2. Choosing.**
- `afx spawn … --profile <name>`, in every spawn mode that makes a worktree (issue, `--task`, `--protocol`,
  `--worktree`). `--shell` has no worktree to record in (R5), so `--profile`/`--cmd` with `--shell` is refused.
- `afx workspace add-architect [--name <n>] --profile <name>`.
- `afx workspace start --profile <name>`: when `main` is not running, sets `main`'s record to that profile
  (replacing a record that survived a stop) and starts it; refused when `main` is running, saying so.
- A one-off: `--cmd "<command>" --harness <name>` on the same three commands; each of the pair requires the
  other. `--cmd` follows R1's rules for `command`.
- `--profile default` selects the workspace default explicitly (the way back).
- `--profile`, `--cmd` and the global `--builder-cmd` are mutually exclusive. The global `--architect-cmd`
  given to `add-architect` or `workspace start`, which today ignore it silently, is refused, naming `--cmd`.
- `afx profiles [--json]` lists what this workspace can choose. `--json` is an array of
  `{ name, for, harness, choose, definedIn, startsHere, why }`: `default` comes first, once per role, with
  `definedIn` naming the `shell.*` settings and the file each came from (or the built-in default) and
  `harness` null when its command names none; then each profile, with `definedIn` its file. `startsHere` is
  R4's verdict, run on this CLI's `PATH`; `why` is the refusal, or for `default` a held-mail notice it
  would print today, else null.

**R3. What an architect may choose without a person's word.** The default and any profile with
`"choose": "anyone"`: writing a profile into config is the person's standing word on it. A profile with
`"choose": "person"`, and every one-off, needs `--a-human-explicitly-approved-this`, and is refused without
it, naming the flag. The architect role (both trees) gains one line: pass it only when the person named
that choice. Codev cannot tell a person from an agent at the CLI; the flag records a person's decision, as
it does for `porch approve`, and is not a lock against an agent that types it.

A person typing a one-off pays the flag too. That is accepted: a one-off is the one choice no person has
written down, so it is exactly where cost and quota change unseen; the flag is one more word on a line the
person is already writing out in full; and a one-off used twice belongs in a profile. The lighter rule, no
flag for one-offs, was rejected because it would let an architect start any program on any harness with
nothing on record that a person chose it.

**R4. It fails loudly.** Before any worktree, porch project, terminal or row is created, a start on a
profile or one-off is refused, in this order, naming what is missing and what fixes it; it never falls back
to the default:
- a. the profile name is not defined (lists the defined names and the files read);
- b. the profile is not `for` this role;
- c. R3's flag is missing;
- d. the harness is unknown or retired (the resolver's existing words);
- e. the harness cannot serve the role (OpenCode as an architect);
- f. the mailbox finds no screen profile for it ("Codev cannot deliver messages to it"), judged as it judges
  a running agent: by the command's program first, then by the named harness's name. claude, codex and agy
  have one today, so a custom harness whose program is `agy` passes. This is stricter than the default path,
  which only warns (#2083), and it means an OpenCode builder stays a `shell.builder` choice: the issue asks
  that a harness Codev cannot deliver to be refused, and a builder that never receives its architect's
  messages is one a person would not choose;
- g. the program's name and the named harness's name both identify a harness by the mailbox's rule, and
  they identify different ones (command `codex`, harness `claude`; command `agy`, harness `claude`): the
  running command decides delivery (PIR #1475), so the pair would misdeliver. When either name identifies
  none (a custom harness named for the person's own setup, or a wrapper script), g does not apply, and the
  mail uses whichever name does identify one;
- h. the command's program is not found, as a path or on `PATH`. An architect is checked by Tower, which
  launches it. A builder is checked by `afx spawn` on its own `PATH` (limit: a Tower started with a different
  `PATH` is not detected; the builder's terminal then shows the shell's "command not found").

**R5. It sticks.** Every start records `{ profile, command, harness }` for the agent. `profile` is the
name, `default` or `one-off`; `harness` is the name. `command` is what was written: for a profile or one-off
its array of words; for `default` the `shell.*` text before expansion (an array joined with spaces, as
today), which every relaunch runs exactly as the default path runs it today.
- An architect's record is on its `architect` row, in three new nullable columns: `profile`, `harness`,
  and `command` (the JSON of the value above). `cmd` is still written as today, for older readers. The row
  survives Tower restart, reboot and `afx workspace stop`; removing the architect, or its permanent exit,
  removes the row and the record with it.
- A builder's record is a file in its worktree, `.builder-launch.json`:
  `{ "version": 1, "profile": "…", "command": [ "…" ] or "…", "harness": "…" }` (finding 3). Its name makes
  it spawn scaffold, handled by `afx cleanup` and the worktree checks like `.builder-prompt.txt`.
- Every relaunch in the table above reads the record, never current config. `afx refresh`, the mail
  screen-profile tier, and the liveness check that decides whether a sibling's row is kept at workspace start
  read the recorded harness first (so an agy sibling, which has no conversation id, is kept and recreated).
- **Custom harnesses.** The record names the harness; its `harness` block is read at each launch, being how
  to drive the program rather than the choice of it. A custom harness has no conversation session, so each
  relaunch of an agent on one starts a fresh conversation with its role given again (agy can resume a
  conversation by id but has no flag to set one at start, which Codev's stored-id resume needs). If the block
  has been removed, a start refuses (R4d) and a relaunch stops with that reason, as for a retired harness
  (#1338), never relaunching on another harness.
- `TOWER_ARCHITECT_CMD` stays what it is, a stub in Tower's environment for tests and CI: when set, it is
  the command of every architect whose record is `default` (or which has none) at every launch, as today,
  and is never recorded. It does not apply to an architect on a profile or one-off.
- **Sign-in gate.** Each agent is checked on its own harness. At `afx workspace start`, `main` is checked
  on its record's; if that harness is signed out, `main` and its siblings are held together as today (a
  sibling cannot start before `main`). Once `main` runs, each sibling is checked on its own record's harness
  as it is recreated, and only a sibling whose harness is signed out is held, under its own key. A builder
  spawn and an architect's crash relaunch are checked on the agent's own harness. A harness the gate does not
  check (it checks claude, codex, gemini and opencode; a custom `agy` is not among them) starts, as today. The not-checked notes are unchanged (one for `main`, one per
  sibling as it starts).
- Editing or removing a profile, or changing the default, never changes an agent that has a record. To
  change one: `afx spawn N --resume --profile <x>`; for `main`, stop the workspace and
  `afx workspace start --profile <x>`; for a sibling, remove it and add it again. A change of harness starts a
  fresh conversation (a conversation cannot move between harnesses), and the command says so.
- `afx workspace start` prints one line when `main`'s record differs from the current default, with the
  command that switches it.

**R6. Older agents.** An architect row with no recorded harness, or a builder worktree with no
`.builder-launch.json`, starts on the workspace default as today, says so in one line, and gets its record
at that start; from then it sticks. A `.builder-launch.json` that cannot be parsed refuses the resume,
naming the file and `--profile` to choose again.

**R7. It shows.** `afx status` shows `<profile> · <harness>` for every builder and architect, and
`unrecorded` for an older one; `--json` adds `profile` and `harness` (`null` when unrecorded). Tower's
overview carries both for each builder and architect. VS Code's Builders and Architects views and the web
dashboard's builder cards and architect list show the profile name on every row and both in its tooltip.

**R8. Page controls.** VS Code *Spawn Builder* adds a profile pick after the protocol pick (the builder
entries `afx profiles --json` reports as starting here, `default` first; skipped when only `default`
exists). VS Code *Add Architect* adds the same pick for architect entries and names the chosen profile in its
request to `main`. The pick is the person's act: neither command takes a profile as an argument, so the
command relay, which can open *Spawn Builder*, cannot choose one. A `choose: "person"` profile is confirmed in
a modal naming its harness, as *Approve* does, before `--a-human-explicitly-approved-this` is passed. The web
dashboard starts no agents today and gains no control. The feature is complete from the CLI alone.

**R9. Environment and secrets.** A profile has no `env` field, and Codev never expands anything in its
command, so no environment value is pulled into a record or a launch script. Codev cannot detect a secret
typed literally into a command, and a command is copied into the agent's record (global.db, or the
worktree file) and into a builder's launch script, so the docs say: never put a secret in a command. A
launch that needs one, or another account's environment, points `command` at a wrapper script kept outside
the repository, with the harness named. Output and logs name the profile, the harness and at most the
command's first word, never its arguments.

**R10. #1062.** Profiles and one-offs always name their harness, so through them an unrecognised command is
never taken for Claude's harness, and every relaunch pairs the recorded command with its recorded harness.
The default path (`shell.*` with no `*Harness`) keeps today's resolution and #1062 stays open for it: changing
what an unrecognised default command receives is that issue's decision, not this one's.

**R11. Mixed versions.** A CLI that asks Tower to start an architect on a profile or one-off first confirms
the running Tower supports profiles, else refuses with the existing older-Tower message; it never starts the
default instead. An older CLI against a newer Tower starts the default, recorded. An older Tower ignores the
new columns and relaunches from config as today. `afx workspace import` carries an architect's record; a
start on the new machine is checked by R4.

**R12. Unchanged.** The Machine Manager keeps `shell.machineManager` and `shell.machineManagerHarness` in
machine config and already records its harness on its row: it is one agent per machine that Tower starts,
not one a person starts with a flag. `afx architect` keeps `--architect-cmd`. `TOWER_ARCHITECT_CMD` as in R5.

**R13. Docs.** The `afx` skill and `resources/commands/agent-farm.md`, in both trees: the `profiles` block,
the flags, `afx profiles`, the examples above, R9's rule, and R3's role line; and a worked example of a
profile on a custom harness, the agy one: the `harness.agy` block (its `roleArgs` and `roleScriptFragment`
taken from the form that works today, not invented), the profile naming it, the one-line start, and what a
relaunch does (fresh conversation, role given again).

Left out, and why:
- **Per-protocol or per-phase defaults** ("experiments run on X"): not needed for the owner's sentence and a
  second resolution layer; nothing here blocks adding them later.
- **Conversation resume for custom harnesses (agy):** Codev's resume pins an id at start; agy has no flag to
  set one, and resuming "the latest" in a directory several architects share is the #1145 hijack. A relaunch
  starts fresh, with its role; a follow-on if agy gains a way to set the id.
- **Built-in profiles:** the flags that let a harness run unattended, and model names, vary by version and by
  the person's risk choice; a built-in would make that choice for them.
- **Machine Manager profiles:** R12.
- **A start control on the web dashboard:** none exists to extend.

## Success Criteria

- [ ] R1: a profile defined in machine config, overridden whole in workspace config, removed by `null` in the
      local file, resolves as stated; each malformed shape (including `$` and a backtick) fails load naming
      profile and file; a profile's words reach a builder's and an architect's process identically.
- [ ] R2: `--profile` works on `spawn` (four modes), `add-architect`, `workspace start`; `--cmd`/`--harness` on
      the same; each exclusive or unpaired combination refuses; `afx profiles --json` returns the stated shape.
- [ ] R3: `choose: person` and `--cmd` refuse without the flag and start with it.
- [ ] R4: each of a–h refuses with its own message, and no worktree, porch project, terminal or row exists after.
- [ ] R5: an agent started on profile X keeps X's command and harness after a config change across: architect
      crash relaunch, clean-exit rerun, Tower restart, `workspace stop`+`start` (main and sibling), builder
      `--resume`, `workspace recover`; `--resume --profile Y` switches a builder and records Y.
- [ ] R5: with `main` on claude and a sibling on codex, codex signed out holds only the sibling.
- [ ] R4/R5 with a custom harness: a stand-in program named `agy` and a custom harness `agy` pass R4, start
      with the block's `roleArgs`, deliver mail on agy's screen profile, and after a config restore come back
      as agy from every relaunch path, including a workspace `stop`+`start` (the sibling is kept, not pruned);
      command `agy` with harness `claude` is refused by g; a removed `harness.agy` block refuses a start and
      stops a relaunch.
- [ ] R6: an older row or worktree starts on the default with its notice, then has a record.
- [ ] R7: `afx status` (table and `--json`), both VS Code views and the web dashboard show each agent's profile.
- [ ] R8: VS Code Spawn Builder and Add Architect offer the pick; a choice reaches `afx`; the relay cannot pick.
- [ ] R11: a profile request to an older Tower refuses; nothing starts.
- [ ] Unchanged: the Machine Manager, `afx architect`, a first start on the default path, and
      `TOWER_ARCHITECT_CMD` stubs; their existing tests pass without edits.
- [ ] **Done when** the owner, with the profiles and the `harness.agy` block written into config beforehand
      and no file edited in between, runs one line each: a builder on the default (claude), a builder on
      `codex`, an architect on `agy` (the third harness, through the custom harness); restarts Tower (with his
      permission); and finds all three running what they were started as (each process's command line), each
      labelled in `afx status`. Run by him at verify (he has agy); the suites use the stand-in.

## Constraints

- No Baked Decisions section in the issue.
- Framework changes (role line, skill, command docs) go in both `codev/` and `codev-skeleton/`.
- New wire fields live in `codev-types`; codev-core and codev-sdk do not import each other.
- `global.db` changes are a migration (v28 or later) adding nullable columns; never a hand edit.
- Message delivery stays inbox-first through the render gate; this spec only changes which harness the gate
  is told an agent runs.
- Tested without launching codex and without touching a live agy agent (the suites use a stand-in program
  named `agy`); a model is chosen by `--model`.

## Assumptions

- A person who writes a profile into config has decided the cost and quota it uses (R3).
- An agent's harness never changes inside one conversation.
- Builder and architect terminals run in Tower's environment.

## Solution Approaches

### Approach 1: profiles in config, the resolved launch recorded per agent (recommended)

Profiles are named entries in the existing config layers. At start the agent's
`{ profile, command, harness }` is recorded; every relaunch and every harness reader uses the record.
Pros: an edit to config never changes a started agent; a relaunch can never pair a command with another
moment's harness; older agents keep working. Cons: a person who edits a profile must re-choose to apply it to
running agents (R5 says how). Risk: medium; it touches every architect relaunch path and the sign-in gate.

### Approach 2: record only the profile name, resolve it at each launch

Smaller record. But editing or removing a profile changes or breaks agents at their next relaunch, which the
issue rules out, and a relaunch could still pair a new command with an old conversation's harness.

### Approach 3: one-off commands only (`--cmd` and `--harness`, recorded)

Least code, but a person types the whole command each time: not "by name, in one flag", and not easier.

Builder record placement: the builder row was rejected because `afx workspace stop` deletes it (finding 3);
a separate table needs its own lifetime rules, while the worktree file lives exactly as long as the builder
can be resumed.

## Open Questions

**Critical:** none. (The third harness is agy through its custom harness, which needs no new launch support.)

**Important** (for the person at `spec-approval`):
1. `choose` defaults to `"anyone"` (config is the person's standing word). Reversing it makes every named
   profile need the person's flag; one value either way.
2. `main` sticks too (R5): editing `shell.architect` no longer changes `main` at its next start;
   `afx workspace start --profile default`, after a stop, does. This protects `main`'s conversation.

**Nice-to-know:** per-protocol defaults and a Machine Manager profile, both follow-ons.

## Test Scenarios

1. Load: machine, workspace and local layers; whole replacement; `null` removal; each malformed shape; `$`
   and backtick; reserved names.
2. Command words: a profile with a quoted or special-character word reaches a builder's and an architect's
   process as the same argv; the default path's builder command still runs as a shell line.
3. Spawn refusals a–h, each asserting no worktree, porch project, terminal or row was created; a wrapper name
   passes g.
4. R2 flag combinations, including `--shell`, unpaired `--cmd`/`--harness`, and `--architect-cmd`.
5. R3: `choose: person` and `--cmd` with and without the flag.
6. Stickiness: start on profile X, change config, drive each relaunch path in R5; assert command and harness
   are X's (resolver unit tests with a fake shellper; Tower restart in an isolated test Tower).
7. `TOWER_ARCHITECT_CMD` set: default architects launch it at every launch; a profile architect does not.
8. Sign-in gate: main and sibling on different harnesses, each signed out in turn.
8a. Custom harness, with a stand-in program named `agy` on a test `PATH` (never the real agy): a profile on
    custom harness `agy` passes R4 and starts with the block's `roleArgs`; its mail resolves agy's screen
    profile; config restored, then each relaunch path (crash, clean exit, Tower restart, workspace
    `stop`+`start`) keeps it agy and keeps the sibling's row; `agy` with harness `claude` refused by g;
    the block removed: start refused, relaunch stopped.
9. Re-choice: `--resume --profile Y` records Y; a harness change starts fresh and says so;
   `workspace start --profile` after a stop replaces main's record.
10. Older agents: architect row without harness, worktree without the file, unparseable file.
11. Display: `afx status` table and `--json`; overview fields; VS Code views; web dashboard in Playwright.
12. VS Code: profile list from `afx profiles --json`; modal for `choose: person`; relay opens but cannot choose.
13. Mixed versions: CLI against a Tower without profile support refuses.
14. Done-when, run once by hand at verify on this machine.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A relaunch path still reads current config | Medium | Agent changes harness mid-life | R5 list is the test list; every `getArchitectHarness` caller audited |
| Owner expects a `shell.architect` edit to reach `main` | Medium | Surprise | R5 notice at `workspace start`; Open Question 2 |
| A person expects shell syntax in a profile command | Medium | Command fails | `$` and backtick refused at load; docs say argv, wrapper for the rest |
| A builder edits its own `.builder-launch.json` | Low | Next resume runs another profile | Same trust as its other spawn files; not a security boundary |
| A custom `harness` block is edited or removed while agents use it | Low | Next relaunch's role args change, or it stops | Stated in R5; a removal stops loudly, never falls back |
| Tower's `PATH` differs from the CLI's | Low | Builder terminal shows "command not found" | Stated limit in R4h |
| "profile" collides with "screen profile" in code and words | Medium | Confusion | User text says "profile" and "screen profile"; code names must differ |
| An older Tower runs after upgrade | Medium | Profile ignored | R11 refuses before starting |

## References

- Issue #2178 (this), #1062 (harness hardening), #1338 (retired harnesses), #2083 (held-mail notices).
- Spec 755 and 786 (named architects), Spec 1313 (inbox and render gate), PIR #1475 (running command wins),
  Spec 2041 (Machine Manager), Spec 2104 (sign-in gate, workspace import), Issue #832/#1145/#1264/#2066
  (architect resume and relaunch), Issue #1267/#2101 (builder resume files), Spec 1448 (cleanup scaffold).
