# Specification: Named agent profiles: start a builder or an architect on a chosen command in one flag

## Problem Statement

The owner's words (2026-12-10), which every requirement below is held against:

> I want you to make it easier to spawn builders and architects with custom commands that might -- for example -- use a different harness or a different mode.

Today a workspace has one command per role. Running one builder on another harness, model or mode means
editing `.codev/config.json`, spawning, and editing it back, which changes every other spawn and restart in
between. And an agent that is restarted comes back as whatever the config says at that moment, not as what
it was started as. Affected: the owner and any architect starting agents on the owner's word.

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
| Sibling recreated at workspace start | current config + its stored conversation id | the row's record |
| Architect crash relaunch, clean-exit rerun | harness re-read from **current** config at each exit | the row's record |
| Tower restart, architect | auto-restart re-baked from **current** config | the row's record |
| Sign-in gate, mail screen-profile tier | the workspace's configured (or detected) harness | the agent's recorded harness first |
| Machine Manager | `shell.machineManager`, else `shell.architect`; harness on its own row | unchanged (R12) |
| `afx architect` (no Tower) | `--architect-cmd`, else env, else config | unchanged (R12) |

Findings that shape the design:

1. **`--architect-cmd` never reaches an architect Tower starts.** Tower's architect launch and restart sites
   (main, sibling, startup reconcile, reconnect) read only `TOWER_ARCHITECT_CMD` and `shell.architect`; the
   flag sets an override in the CLI process alone.
2. **Every architect relaunch re-reads current config.** The architect row has a `cmd` column, written at
   each start and never read. A config edit therefore changes a live architect at its next crash.
3. **`afx workspace stop` deletes every builder row of the workspace** (`clearRuntime`). A builder's choice
   cannot live on its row; its worktree is what survives until `--resume`.
4. **agy cannot be launched by Codev.** It has a screen profile but no harness provider: an `agy` command
   falls through to Claude's harness and would be handed Claude's flags (`--append-system-prompt`,
   `--session-id`, `--settings`). This is #1062's class.
5. **What rows store today:** an architect row holds `cmd` (unread) and its conversation id; a builder row
   holds no command or harness; the Machine Manager's row holds its harness and conversation id.
6. **Pages:** VS Code's *Spawn Builder* runs `afx spawn` after issue and protocol picks; its *Add Architect*
   sends a request to `main`, which runs `add-architect`. The web dashboard has no control that starts an agent.

Measured on this machine, without launching any agent (versions and help text only; codex was never run,
its version and flags were read from the installed package and its binary's strings):

| Program | Version | Codev can drive it | Screen profile | Model | Mode |
|---|---|---|---|---|---|
| claude | 2.1.341 | builder and architect: role, resume, lifecycle | yes | `--model` | `--permission-mode`, `--effort` |
| codex | 0.167.0 | builder and architect: role; no conversation resume | yes | `-m`/`--model` | `-c model_reasoning_effort=…` |
| agy | 1.5.27 | no (finding 4) | yes | `--model` | `--mode accept-edits\|auto\|plan`, `--effort` |
| opencode | 1.4.0 | builder only | no | `-m provider/model` | `--agent` |
| gemini | 0.44.1 | no: retired built-in (#1338) | no | — | — |

So two harnesses can be driven in both roles here today: claude and codex. A model is chosen by the
command's flag (`--model`), never by a `/model` command, which saves the machine default.

## Desired State

A person writes named profiles once, then starts any agent on one by name:

```json
{
  "profiles": {
    "codex":      { "command": "codex", "harness": "codex" },
    "opus":       { "command": "claude --model opus", "harness": "claude", "for": ["architect"] },
    "plan-only":  { "command": "claude --permission-mode plan", "harness": "claude", "choose": "person" }
  }
}
```

```
afx spawn 42 --protocol air --profile codex
afx workspace add-architect --name review --profile opus
```

Each agent keeps what it was started on through every restart, and `afx status` and the panels say what
each runs. Requirements:

**R1. Profiles.** A top-level `profiles` object maps a name to:
- `command` (required): a string or array, the same forms as `shell.builder`. Used as written: no
  environment-variable expansion; a `$` in it is refused.
- `harness` (required): a built-in or custom harness name. Never detected, never defaulted.
- `for`: `["builder"]`, `["architect"]` or both (the default).
- `choose`: `"anyone"` (the default) or `"person"` (R3).

Read from the layers the workspace already reads; precedence: machine < workspace < per-engineer local. A
same-named profile in a higher layer replaces the lower one whole, never merged key by key (a merged profile
could pair a command with a harness nobody wrote together); `null` removes it. Names are lowercase letters,
digits and hyphens, at most 32; `default` and `one-off` are reserved. A malformed profile fails config load
naming the profile and the file, as a malformed `harness` entry does today. No profile is built in: `default`
is the workspace's `shell.*` command and harness, resolved as today.

**R2. Choosing.**
- `afx spawn … --profile <name>`, in every spawn mode that runs the builder command.
- `afx workspace add-architect [--name <n>] --profile <name>`.
- `afx workspace start --profile <name>`: applies to `main` when this start creates it; refused when `main`
  is already running, saying so.
- A one-off: `--cmd "<command>" --harness <name>` on the same three commands. `--harness` is required.
- `--profile default` selects the workspace default explicitly (the way back).
- `--profile`, `--cmd` and the global `--builder-cmd` are mutually exclusive.
- `afx profiles [--json]` lists the profiles this workspace sees: name, `for`, harness, `choose`, the file
  that defines it, and whether it can start here or the R4 reason it cannot.

**R3. What an architect may choose without a person's word.** The default and any profile with
`"choose": "anyone"`: writing a profile into config is the person's standing word on it. A profile with
`"choose": "person"`, and every one-off, needs `--a-human-explicitly-approved-this`, and is refused without
it, naming the flag. The architect role (both trees) gains one line: pass it only when the person named
that choice. Codev cannot tell a person from an agent at the CLI; the flag records a person's decision, as
it does for `porch approve`, and is not a lock against an agent that types it.

**R4. It fails loudly.** Before any worktree, porch project, terminal or row is created, a start is refused,
in this order, naming what is missing and what fixes it; it never falls back to the default:
- a. the profile name is not defined (lists the defined names and the files read);
- b. the profile is not `for` this role;
- c. R3's flag is missing;
- d. the harness is unknown or retired (the resolver's existing words);
- e. the harness cannot serve the role (OpenCode as an architect);
- f. the mailbox has no screen profile for it ("Codev cannot deliver messages to it"; claude, codex and
  agy have one today);
- g. the command's program names a different harness than the profile does (command `codex`, harness
  `claude`): the running command decides delivery (PIR #1475), so the pair would misdeliver;
- h. the command's program is not found, as a path or on `PATH`. An architect is checked by Tower, which
  launches it. A builder is checked by `afx spawn` on its own `PATH` (limit: a Tower started with a different
  `PATH` is not detected; the builder's terminal then shows the shell's "command not found").

**R5. It sticks.** Every start records `{ profile, command, harness }` for the agent: `profile` is the
name, `default` or `one-off`; `command` is as written in config, never expanded; `harness` is the name.
- An architect's record is on its `architect` row: two new nullable columns, `profile` and `harness`; the
  existing `cmd` column holds the command. The row survives Tower restart, reboot and `afx workspace stop`;
  removing the architect, or its permanent exit, removes the row and the record with it.
- A builder's record is a file in its worktree, `.builder-launch.json`:
  `{ "version": 1, "profile": "…", "command": "…", "harness": "…" }` (finding 3).
- Every relaunch in the table above reads the record, never current config. Every reader of an agent's
  harness (sign-in gate, mail screen-profile tier, `afx refresh`) reads the record first.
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

**R8. Page controls.** VS Code *Spawn Builder* adds a profile pick after the protocol pick (builder profiles
`afx profiles --json` reports as able to start, `default` first; skipped when only `default` exists) and,
since a person clicked, passes `--a-human-explicitly-approved-this`. VS Code *Add Architect* adds the same
pick for architect profiles and names the chosen profile in its request to `main`. The web dashboard starts
no agents today and gains no control. The feature is complete from the CLI alone.

**R9. Environment and secrets.** A profile has no `env` field and no `$` expansion, so config never holds a
secret and none is written into a launch script or a record. A launch that needs a secret or another
account's environment points `command` at a wrapper script the person keeps outside the repository, with
the harness named. Output and logs name the profile, the harness and at most the command's first word,
never its arguments.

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
not one a person starts with a flag. `afx architect` and the global `--architect-cmd` keep their present
reach (finding 1). `TOWER_ARCHITECT_CMD` overrides only what `default` resolves to.

**R13. Docs.** The `afx` skill and `resources/commands/agent-farm.md`, in both trees: the `profiles` block,
the flags, `afx profiles`, the three examples above, and R3's role line.

Left out, and why:
- **Per-protocol or per-phase defaults** ("experiments run on X"): not needed for the owner's sentence and a
  second resolution layer; nothing here blocks adding them later.
- **agy launch support:** needs its role injection and resume measured by launching agy; a follow-on.
- **Built-in profiles:** the flags that let a harness run unattended, and model names, vary by version and by
  the person's risk choice; a built-in would make that choice for them.
- **Machine Manager profiles:** R12.
- **A start control on the web dashboard:** none exists to extend.

## Success Criteria

- [ ] R1: a profile defined in machine config, overridden whole in workspace config, removed by `null` in the
      local file, resolves as stated; each malformed shape fails load naming profile and file.
- [ ] R2: `--profile` works on `spawn`, `add-architect`, `workspace start`; `--cmd`/`--harness` on the same; the
      exclusive combinations refuse; `afx profiles --json` lists name, for, harness, choose, file, usable.
- [ ] R3: `choose: person` and `--cmd` refuse without the flag and start with it.
- [ ] R4: each of a–h refuses with its own message, and no worktree, porch project, terminal or row exists after.
- [ ] R5: an agent started on profile X keeps X's command and harness after a config change across: architect
      crash relaunch, clean-exit rerun, Tower restart, `workspace stop`+`start` (main and sibling), builder
      `--resume`, `workspace recover`.
- [ ] R5: `--resume --profile Y` switches a builder and records Y.
- [ ] R6: an older row or worktree starts on the default with its notice, then has a record.
- [ ] R7: `afx status` (table and `--json`), both VS Code views and the web dashboard show each agent's profile.
- [ ] R8: VS Code Spawn Builder and Add Architect offer the pick; a choice reaches `afx`.
- [ ] R11: a profile request to an older Tower refuses; nothing starts.
- [ ] Unchanged paths (R12, default path) behave byte for byte as today in their existing tests.
- [ ] **Done when** a person, with three profiles written into machine config beforehand and no file edited in
      between, runs one line each: a builder on the default, a builder on `codex`, an architect on a third
      profile; restarts Tower (with the owner's permission); and finds all three running what they were
      started as (each process's command line), each labelled in `afx status`.

## Constraints

- No Baked Decisions section in the issue.
- Framework changes (role line, skill, command docs) go in both `codev/` and `codev-skeleton/`.
- New wire fields live in `codev-types`; codev-core and codev-sdk do not import each other.
- `global.db` changes are a migration adding nullable columns; never a hand edit.
- Message delivery stays inbox-first through the render gate; this spec only changes which harness the gate
  is told an agent runs.
- Tested without launching codex and without touching a live agy agent; a model is chosen by `--model`.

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
running agents (R5 says how). Risk: medium; it touches every architect relaunch path.

### Approach 2: record only the profile name, resolve it at each launch

Smaller record. But editing or removing a profile changes or breaks agents at their next relaunch, which the
issue rules out, and a relaunch could still pair a new command with an old conversation's harness.

### Approach 3: one-off commands only (`--cmd` and `--harness`, recorded)

Least code, but a person types the whole command each time: not "by name, in one flag", and not easier.

Builder record placement: the builder row was rejected because `afx workspace stop` deletes it (finding 3);
a separate table needs its own lifetime rules, while the worktree file lives exactly as long as the builder
can be resumed.

## Open Questions

**Critical:** none.

**Important:**
1. The issue's done-when asks for an architect on a *third harness*. This machine can drive two (claude, codex);
   agy needs launch support (left out). The done-when above uses a third *profile*. Is that acceptable, or
   should agy launch support join this spec (it needs agy launched to measure)?
2. `choose` defaults to `"anyone"` (config is the person's standing word). Reversing it makes every named
   profile need the person's flag; one value either way.
3. `main` sticks too (R5): editing `shell.architect` no longer changes `main` at its next start;
   `afx workspace start --profile default` does, after a stop. This protects `main`'s conversation.

**Nice-to-know:** per-protocol defaults and a Machine Manager profile, both follow-ons.

## Test Scenarios

1. Load: machine, workspace and local layers; whole replacement; `null` removal; each malformed shape; `$`;
   reserved names.
2. Spawn refusals a–h, each asserting no worktree, porch project, terminal or row was created.
3. R3: `choose: person` and `--cmd` with and without the flag.
4. Stickiness: start on profile X, change config, drive each relaunch path in the R5 list; assert command and
   harness are X's (unit tests over the resolvers with a fake shellper; Tower restart in an isolated test Tower).
5. Re-choice: `--resume --profile Y` records Y; a harness change starts fresh and says so.
6. Older agents: architect row without harness, worktree without the file, unparseable file.
7. Display: `afx status` table and `--json`; overview fields; VS Code views; web dashboard in Playwright.
8. VS Code pickers: profile list from `afx profiles --json`; flag passed; request text to main.
9. Mixed versions: CLI against a Tower without profile support refuses.
10. Regression: default path, Machine Manager, `afx architect` unchanged.
11. Done-when, run once by hand at verify on this machine.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A relaunch path still reads current config | Medium | Agent changes harness mid-life | R5 list is the test list; every `getArchitectHarness` caller audited |
| Owner expects a `shell.architect` edit to reach `main` | Medium | Surprise | R5 notice at `workspace start`; Open Question 3 |
| A builder edits its own `.builder-launch.json` | Low | Next resume runs another profile | Same trust as its other spawn files; not a security boundary |
| Tower's `PATH` differs from the CLI's | Low | Builder terminal shows "command not found" | Stated limit in R4h |
| "profile" collides with "screen profile" in code and words | Medium | Confusion | User text says "profile" and "screen profile"; code names must differ |
| An older Tower runs after upgrade | Medium | Profile ignored | R11 refuses before starting |

## References

- Issue #2178 (this), #1062 (harness hardening), #1338 (retired harnesses), #2083 (held-mail notices).
- Spec 755 and 786 (named architects), Spec 1313 (inbox and render gate), PIR #1475 (running command wins),
  Spec 2041 (Machine Manager), Spec 2104 (sign-in gate, workspace import), Issue #832/#1145/#1264/#2066
  (architect resume and relaunch), Issue #1267/#2101 (builder resume files).
