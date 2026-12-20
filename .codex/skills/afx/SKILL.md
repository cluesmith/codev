---
name: afx
description: Agent Farm CLI — the tool for spawning builders, managing Tower, workspaces, and cron tasks. ALWAYS consult this skill BEFORE running any `afx` command to get the exact syntax. This prevents wasting time guessing flags that don't exist. Use this whenever you need to spawn a builder, check status, send messages, clean up worktrees, manage Tower, or run cron tasks. If you're about to type `afx` followed by anything, check here first.
---

# Agent Farm CLI

**Which Tower.** Every command that talks to Tower takes `-p, --port`. Without it, afx uses
`CODEV_TOWER_PORT`, which Tower sets to its own port in every terminal it starts (architects,
builders, shells, the Machine Manager, cron task commands), so an agent always talks to the Tower
that started it; outside a Tower terminal it is unset, and the port is 4100. A `CODEV_TOWER_PORT`
that is not a port is an error, and when no Tower answers on the port it names, the command fails
saying so: afx never tries 4100 in its place.

## afx spawn

Spawns a new builder in an isolated git worktree.

```
afx spawn [number] [options]
```

**The ONLY flags that exist:**

| Flag | Description |
|------|-------------|
| `--protocol <name>` | Protocol: spir, aspir, air, bugfix, pir, maintain, experiment. **Required for numbered spawns.** |
| `--task <text>` | Ad-hoc task (no issue number needed) |
| `--shell` | Bare Claude session |
| `--worktree` | Bare worktree session |
| `--files <files>` | Context files, comma-separated. **Requires `--task`.** |
| `--no-comment` | Skip commenting on the GitHub issue |
| `--force` | Skip dirty-worktree and collision checks |
| `--soft` | Soft mode (AI follows protocol, you verify) |
| `--strict` | Strict mode (porch orchestrates) — this is the default |
| `--resume` | Resume builder in existing worktree |
| `--branch <name>` | Build on an existing remote branch instead of creating one. **Requires `--protocol`.** |
| `--remote <name>` | Remote to fetch the `--branch` from (fork PRs) |
| `--no-role` | Skip loading role prompt |
| `--profile <name>` | Run the builder on this profile, which it then keeps (see `afx profiles`). `default` is `shell.builder`. With `--resume`, choose again. Not with `--shell`. |
| `--cmd <command>` | Run the builder on a one-off command. **Requires `--harness` and the person's flag, next.** Not with `--shell`. |
| `--harness <name>` | The harness that drives `--cmd`. |
| `--a-human-explicitly-approved-this` | A person named this choice. Needed for `--cmd` and for a profile marked `"choose": "person"`; **never pass it on your own initiative.** |
| `--max-load <n>` | Refuse while the one-minute load average is ≥ N: exit 75, nothing created. Unsupported on native Windows (exits 1). |
| `--wait <seconds>` | With `--max-load`: re-check every 15s for up to this long, then spawn or exit 75 |

**There is NO `-t`, `--title`, or `--name` flag.** The worktree is `.builders/<protocol>-<id>` and the branch `builder/<protocol>-<id>`, unless `--branch` reuses an existing one.

**Examples:**
```bash
afx spawn 42 --protocol spir           # SPIR builder for issue #42
afx spawn 42 --protocol aspir          # ASPIR (no spec/plan gates)
afx spawn 42 --protocol air            # AIR (small features)
afx spawn 42 --protocol bugfix         # Bugfix
afx spawn 42 --protocol pir            # PIR (plan, dev and pr gates)
afx spawn 42 --protocol spir --branch fix/foo --remote fork   # Reuse a contributor's branch
afx spawn 42 --protocol spir --soft    # Soft mode
afx spawn 42 --resume                  # Resume existing builder
afx spawn --task "fix the flaky test"  # Ad-hoc task (no issue)
afx spawn 42 --protocol spir --force   # Skip dirty-worktree check
afx spawn 42 --protocol air --max-load 18 --wait 300   # Wait up to 5 min for load < 18
afx spawn 42 --protocol air --profile codex            # On a profile: another harness, model or mode
```

**Pre-spawn checklist:**
1. `git status` — worktree must be clean (or use `--force`)
2. Commit specs/plans first — builders branch from HEAD and can't see uncommitted files
3. `--protocol` is required for numbered spawns

When the builder's harness is one Codev identifies (its profile, its command, or
`shell.builderHarness`) and it reports signed out, spawn refuses before creating anything and names the sign-in command
(`claude auth login`). A command that names no known harness spawns, with a note that its sign-in
was not checked. In an imported workspace that is still a copy, `afx spawn <issue> --resume` of a
builder that came by import first warns that its original may still run on the source Tower.

## afx profiles

A **profile** is a command with a name, written into config once: another harness, model or mode for
one builder or one architect, chosen in one flag and kept by that agent for life.

```bash
afx profiles                    # What this workspace can start an agent on, and why one would not start
afx profiles --json             # The same, as an array of { name, for, harness, choose, definedIn, startsHere, why }
afx spawn 42 --protocol air --profile codex
afx workspace add-architect --name review --profile opus
afx workspace start --profile opus          # main's profile; main must not be running
```

```json
{
  "profiles": {
    "codex":     { "command": "codex", "harness": "codex" },
    "opus":      { "command": "claude --model opus", "harness": "claude", "for": ["architect"] },
    "plan-only": { "command": "claude --permission-mode plan", "harness": "claude", "choose": "person" }
  }
}
```

- `command` (required): the program and its arguments, as a string split at spaces or an array of
  words. It is not a shell line: nothing is expanded (write full paths, not `~`), and a `$` or a
  backtick is refused. Use a wrapper script for anything that needs a shell.
- `harness` (required): `claude`, `codex`, or a name defined in the config's `harness` block (the agy
  example below). It is never guessed from the command.
- `for`: `["builder"]`, `["architect"]` or both (the default). `choose`: `"anyone"` (the default), or
  `"person"`, which starts only with `--a-human-explicitly-approved-this`.
- **Never put a secret in a command**: it is copied into Codev's database, or into the builder's
  worktree and launch script. Name a wrapper script kept outside the repository instead.
- Read from `~/.codev/config.json`, then `.codev/config.json`, then `.codev/config.local.json`. A later
  file's profile replaces the same-named one whole; `null` removes it.

**A one-off** takes `--cmd "<command>" --harness <name>` in place of `--profile`, with
`--a-human-explicitly-approved-this`. Pass that flag only when the person named that choice.

**It stays with the agent.** A crash, a Tower restart, a workspace stop and start, and `--resume` all
bring back what the agent was started on, whatever config says by then. To change it: for a builder,
`afx spawn <n> --resume --profile <name>`; for `main`, `afx workspace stop`, then
`afx workspace start --profile <name>`; for another architect, remove it and add it again with
`--profile`. A change of harness starts a new conversation. `--profile default` returns to the
workspace's `shell.*` command.

**A profile that cannot start is refused, never replaced by the default**: unknown name, wrong role,
missing flag, a harness that is unknown or that Codev cannot deliver messages to (it can to claude,
codex and agy), a program that belongs to another harness, or one that is not installed.

**Example: an architect on agy.** Codev has no built-in harness for agy, so the config also says how to
drive it, in a `harness.agy` block; without one the start is refused. Every value here is an example:

```json
{
  "harness": {
    "agy": {
      "roleArgs": ["--prompt-interactive", "Your role is in ${ROLE_FILE}. Read it, then wait for instructions."],
      "roleScriptFragment": ""
    }
  },
  "profiles": {
    "agy": {
      "command": "agy --model <model-id> --dangerously-skip-permissions",
      "harness": "agy",
      "for": ["architect"]
    }
  }
}
```

```bash
afx workspace add-architect --name design --profile agy
```

Both blocks stay in config. `roleArgs` gives an architect its role (`${ROLE_FILE}` is the role file's
path, `${ROLE_CONTENT}` its text); `roleScriptFragment` is the same for a builder, as shell text.
Codev cannot resume an agy conversation, so each restart is agy again with a new conversation and its
role given again.

An agy architect started before profiles is untouched while its process runs; once it exits it does not
come back as agy. To keep it, add the profile, then remove that architect and add it again with
`--profile agy`: that starts a new conversation, and from then on it survives every restart.

## afx codex-view

```bash
afx codex-view          # Once, in the person's own terminal: Codex starts with Codev's reporter; trust its hooks there, then quit
afx codex-view --off    # Stop giving Codex agents the reporter (for this Codex home)
```

A Codex agent shows its conversation in the dashboard only when Codex runs Codev's reporter, and Codex
stops at start-up on a hook it has not been told to trust, so Codev gives agents the reporter only after
this command has seen Codex run it. Agents started afterwards get it (on Codex's command line, with
`--no-daemon`; nothing is written to Codex's home); agents already running keep their launch, and their
tab says so. A Codev release that changes the hooks needs it run again. It runs Codex interactively in the
terminal it is started from, and trusting the hooks happens in Codex's own screen: it is the person's to
run, not an agent's.

## afx send

Sends a message to a builder or an architect (see the addressing forms below).

```
afx send [builder] [message]
```

| Flag | Description |
|------|-------------|
| `--all` | Send to all builders |
| `--file <path>` | Append a file's content to the message |
| `--message-file <path>` | Read the message body from a file — no shell quoting. Combines with `--file`; 48 KB limit on the result. |
| `--interrupt` | Send Ctrl+C first, or Esc at a permission prompt or a question, which it declines. Nothing is sent, and the command fails, when the target shows a panel or dialog instead of its input box. When the box still holds text after the key (codex's Ctrl+C can leave it), the key goes but the message is held, so its Enter cannot submit that text |
| `--force` | With `--interrupt`, for an app Tower cannot read (not Claude Code, codex or agy): write without looking. Overrides nothing on those three |
| `--raw` | Skip structured formatting |
| `--no-enter` | Don't press Enter after message |
| `--delay <seconds>` | Deliver after N seconds (persisted; survives a Tower restart, except a delayed `--interrupt` ^C) |
| `--exit-code` | Exit by outcome (below). Without it, a held message exits 0 like a delivered one. |
| `--retry <n>` | Up to N retries in total, only when the request provably never reached Tower (connection refused, Tower down). Never after held, refused or a timeout. |
| `--json` | Print one JSON object: the outcome, its reason code, the message id, the recipient. See **`--json`** below. |

```bash
afx send spir-42 "The human approved the PR. Run: porch approve 42 pr --a-human-explicitly-approved-this"
afx send 585 "check the test output" --file /tmp/test-results.txt
afx send architect --message-file /tmp/report.md --exit-code --retry 3
```

The reply is `delivered`, or `held` with a reason: a held message waits in Tower's inbox and
delivers once the recipient's prompt is clear. See `afx inbox`. **Never resend a held message** —
it is persisted and will deliver; a resend arrives twice.

One exception is refused instead of held (exit 1, `STOPPED_IMPORTED`): a stopped builder that came
by `afx workspace import` into a workspace still a copy, since its original may still be running on
the source Tower. The refusal names the command that resumes it here, `afx spawn <issue> --resume`.

`--exit-code` (with `--all`, the worst across recipients; 1 if there are none):

| Exit | Outcome |
|------|---------|
| 0 | delivered, or scheduled by `--delay` |
| 1 | failed or refused |
| 3 | held |
| 4 | delivered but unverified — header not seen, input raced the write, the write was not serialized, or the message was not seen to leave the input line after its Enter. Recorded as delivered; not resent. |

**Addressing forms** — the recipient isn't only a builder ID:

| Form | Routes to |
|------|-----------|
| `afx send spir-585 "…"` | Builder `spir-585`. A bare `585` also works when exactly one builder id ends in it; leading zeros are ignored. |
| `afx send architect "…"` | From a builder: its spawning architect. From an architect: the `main` architect (else first registered). |
| `afx send architect:<name> "…"` | A specific named architect in your own workspace (sibling-architect messaging). Architects can address any architect; a builder may only use its own `spawnedByArchitect`. |
| `afx send <workspace>:architect "…"` | The **front door** of another workspace: its `main` architect, else the first registered. Any sender, builders included. |
| `afx send <workspace>:architect:<name> "…"` | A named architect in **another workspace** on this Tower. Architects and humans only: a builder is refused, and the error names the front door to use instead. (A builder may still write its own workspace's name in front of its own spawning architect; that is the same as `architect:<name>`.) |
| `afx send <workspace>:<builder-id> "…"` | A builder in another workspace. |
| `afx send manager "…"` | The **Machine Manager**, this machine's own agent (see `afx manager`). Any agent on the Tower. It belongs to no workspace, so `manager` is never read as `<workspace>:manager`. |
| `afx send afx://<tower>/<workspace>:architect "…"` | An agent on **another of your own Towers**, through Codev Cloud. After the slash, any `<workspace>:` form above but a shell. Needs remote messaging on at both Towers and a grant on the receiving one (`afx peer`). A builder may not name an architect there, only the front door. |
| `afx send afx://<tower>/manager "…"` | The **Machine Manager on another of your Towers**, through Codev Cloud, under a `manager` grant there. From an architect or the Machine Manager; a builder is refused (`builder-rule`: ask your architect to send it). The Machine Manager itself writes to architects and Machine Managers on other Towers, never to a builder there. |

```bash
afx send architect:ob-refine "PR-iter-2 feedback ready"   # sibling architect, same workspace
afx send taqwabench:architect "use porch.checks, don't fork protocol.json"  # another workspace's front door
afx send codev-cloud:architect:tunnel "relay endpoint is on staging"         # a named architect in another workspace
afx send afx://devvm/codev:architect:local "CI is green on the tunnel branch"  # an architect on another of your Towers
```

**To another of your Towers.** Take the address from `afx peer show <tower>`. The reply is
`delivered`; `held on <tower>` (its prompt is not clear, it has no live terminal there yet, as after
a reboot, or a grant there holds messages for a human's release); `held on this Tower` (that Tower is
offline or the cloud unreachable: it is sent once it can be, in the order sent, within 30 days, and
`afx inbox` lists it under Waiting for a peer — never resend it; if it is refused then, or expires,
you get a message from `af-mailbox` saying why); or `refused` with the reason, exit 1, nothing stored there (remote messaging off
at either end, no grant, no such agent on record there (for its Machine Manager: it runs none, or it
is off there), a Tower that does not speak the protocol, a Tower too old to carry the Machine
Manager's address (`peer-too-old`: update Codev there), a cloud with no relay). `--raw`,
`--interrupt`, `--no-enter` and `--delay` are refused for a recipient on another Tower.

**Find the address first: `afx workspace list`** — guessing fails with `NOT_FOUND`. It prints every
workspace on this Tower with its agents, each as an address ready to paste (see `afx workspace`
below). `<workspace>` is the workspace's directory name, or the name it was given with
`afx workspace name`. A named architect that is not registered fails, listing the workspace's
architects and its front door; nothing is rerouted. A message to a registered architect with no live
terminal is held (`no-live-pty`), like any other, while its workspace is running; an address that
names a stopped workspace on this Tower (one with no open terminal) is refused as not running.

**Replying to another workspace.** A message from another workspace names its sender by full
address, and its last line is the command that answers it. Run it as printed:

```
### [ARCHITECT codev:architect:review MESSAGE → tunnel | <time>] ###
hello
###############################  (reply: afx send codev:architect:review "…")
```

| Last line | Meaning |
|-----------|---------|
| `(reply: afx send <address> "…")` | The command that reaches the sender. A builder written to by an architect in another workspace is given that workspace's front door, and only when the front door reaches that architect. |
| `(reply through your architect: afx send architect "…")` | To a builder, when the front door would not reach the architect that wrote: ask your own architect to pass the answer on. |
| `(no reply address; the sender's workspace needs: afx workspace name <name>)` | The sender's workspace has no usable address name yet. |

A message from another of your Towers is marked remote and names that Tower; reply the same way:

```
### [REMOTE, your Tower · afx://mbp/codev:architect:main → local | <time>] ###
CI is green on the tunnel branch
###############################  (reply: afx send afx://mbp/codev:architect:main "…")
```

Only the Tower in that address (`mbp`) is verified, by Codev Cloud. The workspace and agent after
the slash are what that Tower says, and are worth what that Tower is worth. A Machine Manager's
address is `afx://<tower>/manager`: an architect it writes to sees
`### [REMOTE, your Tower · afx://mbp/manager → local | <time>] ###` and answers with
`afx send afx://mbp/manager "…"`.

## afx interrupt

Sends an ESC keystroke to a builder's PTY — the only thing that reaches it **mid-turn**.

```
afx interrupt <builder>
```

| Flag | Description |
|------|-------------|
| `--no-enter` | Send ESC alone, without the trailing Enter |
| `--force` | Send even when the builder shows a dialog only a person answers |

A builder chaining foreground waits inside one turn queues every `afx send` unread — including your order
to stop. ESC ends the turn so the queue processes. Distinct from `afx send --interrupt` (Ctrl+C, then your message). The Enter
goes only onto an input box Tower sees after the ESC; with a panel open none is sent, and the command says so.

At a Claude Code dialog that waits for a person's choice (e.g. "This session belongs to another account",
where Enter or Esc ends the session) or a first-run screen, Tower refuses the keys and says why; open the
builder's terminal and let the person choose. The same refusal covers `afx refresh --interrupt-first`;
`--force` sends the ESC anyway. `afx send --interrupt` is refused there with `--force` too, and at an open
panel (`NO_INPUT_BOX`); sent without `--interrupt`, the message waits and is delivered once the box is back.

```bash
afx interrupt spir-42
afx send spir-42 "That producer died — stop waiting and report."
```

## afx refresh

Refreshes a builder's context: save working state → `/clear` → re-orient. Use when a builder's context window
is exhausted; `afx spawn --resume` reattaches the *same* conversation and does **not** give it a fresh one.

```
afx refresh <builder>
```

| Flag | Description |
|------|-------------|
| `--dry-run` | Print what would be sent; write nothing to the builder |
| `--note <text>` | Extra context appended to the re-orientation |
| `--file <path>` | Append file content (48KB max, read from *your* filesystem) |
| `--interrupt-first` | ESC before the save request, for a builder already wedged |
| `--force` | Send its ESCs even into a dialog only a person answers |
| `--mode <strict\|soft>` | Override mode if it cannot be detected |
| `--timeout <seconds>` | Wait for the save-state receipt (default 300) |
| `--min-bytes <n>` | Minimum state-file size to accept (default 1000) |
| `--quiet-window <ms>` | Terminal silence counting as turn-ended (default 1500) |

Every gate fails safe: if the state file never arrives, carries a stale nonce, is a stub, is still being
written, or the builder will not go quiet, the command **aborts without clearing** and exits non-zero,
naming the gate. Requires a harness with in-session context clearing (Claude Code); others abort loudly.

`afx reset` is a deprecated alias: it still works, prints a one-line notice to stderr, and will be removed
in a future release.

```bash
afx refresh spir-42 --dry-run                # inspect first — touches nothing
afx refresh spir-42
afx refresh spir-42 --note "PR #90 merged while you were mid-phase. Rebase first."
afx refresh spir-42 --interrupt-first        # builder is wedged mid-turn
```

## afx self-refresh

A builder refreshes **its own** context at a protocol boundary: save state, verify it, clear,
re-orient. Two steps — `--begin` issues the challenge and prints what to save, then a second
call verifies the saved state and clears. Porch chooses the moment (a context-refresh task);
the `builder-refresh` skill carries the procedure.

| Flag | Description |
|------|-------------|
| `--begin` | Issue the challenge and print what to save (step 1 of 2) |
| `--boundary <id>` | Protocol boundary this refresh is for (e.g. `enter:review`) |
| `--note <text>` | Addendum appended to the re-orientation |
| `--dry-run` | Verify and assemble; send and clear nothing |
| `--delay <seconds>` | Seconds Tower holds the re-entry before delivering it |

## afx inbox

Held (undelivered) messages for this workspace, in three groups: waiting for a local agent, held
for release (messages from another Tower that a grant holds for a human), and waiting for a peer (messages
from here to another Tower, held on this Tower). In the Machine Manager's terminal, the Machine
Manager's own: no workspace's list or count includes them.

```bash
afx inbox                       # List held messages, by group
afx inbox --json                # The same as one JSON object (see `--json` below); never a body
afx inbox show <id>             # One message, including its body; a message from another Tower shows the sender's full address and owner
afx inbox release <id> --a-human-explicitly-approved-this   # Deliver one held for release (human only)
afx inbox dismiss <id>          # Mark it dismissed; it is never delivered (or, waiting for a peer, never sent)
```

## afx peer

Messaging between your own Towers through Codev Cloud. One switch on each Tower covers sending and
receiving. A switch nobody has touched reads on; `afx peer off` turns it off, and off always wins.
Set up two Towers in this order:

1. **Connect both**, to the same cloud under one account: `afx tower connect --service <url>`
   (without `--service`, the default cloud). A Tower holds one registration: connecting it to
   another cloud replaces it.
2. **The switch is on** unless a person turned it off. Then a person turns it back on:
   `afx peer on --a-human-explicitly-approved-this`.
3. **Grant on the receiving Tower** (human only): `afx peer grant <sender> codev:architect:local
   --a-human-explicitly-approved-this` (`manager` for its Machine Manager). A reply needs a grant
   the other way, on the sending Tower.
4. **Find the address**: `afx peer show <tower>` on the sending Tower.
5. **Send**: `afx send afx://<tower>/codev:architect:local "…"`.

**The account's coordinator.** Codev Cloud may name one Tower of the account its coordinator (it
decides which, and the role changes only in the owner's signed-in session). Connecting a Tower to
Codev Cloud lets the account's coordinator message every architect and the Machine Manager on it
and read it: nobody is asked, and `afx tower connect` says so in one line, with the command that
turns it off. The access follows the role, not a Tower: whichever Tower Codev Cloud names as
coordinator when a request arrives, including one named after this Tower connected. Nothing is
stored for it, so nothing is written at connect, at upgrade or when the role moves. It is refused
here while remote messaging is turned off, and once a no is recorded (`afx peer coordinator deny`,
or `afx tower connect --deny-coordinator`). A no is to the role, not to one Tower: it holds when
the role moves or is taken away and given again, and across restarts, upgrades and `--reauth`. A
new registration (another account, or a new Tower id) is a new connect and starts from yes again.
Once a person has made a choice here (`allow`, or a grant or revoke for `--coordinator`), the
coordinator may do exactly what is stored, never more. Where a person's stored choice lets it
message every architect here (`allow`, `--architects` or `--all`), upgrading to this version
stores one grant more, `manager`, in the same mode: nobody is asked again.

Whoever can sign in to your Codev Cloud account, or runs the service, chooses the account's
coordinator, and so reaches every architect and Machine Manager on every connected Tower. The
signed-in session can already open each connected Tower's page.

```bash
afx peer list                   # The switch, and your other Towers: online or not, what each may message and read here
afx peer show <tower>           # What runs on <tower> that this Tower may message, as addresses to paste, and what it may read there
afx peer list --json            # As one JSON object, with whether this Tower can reach each one's architects (see `--json` below)
afx peer show <tower> --json    # As one JSON object: the addresses, and yes, no or unknown for its architects
afx peer on --a-human-explicitly-approved-this   # Turn remote messaging back on after it was turned off (human only)
afx peer off                    # Turn it off: this Tower sends nothing to other Towers and accepts nothing
afx peer grants [<tower>]       # What the account's coordinator may do here, then this Tower's grants
afx peer grant <tower> <address>... [--hold] --a-human-explicitly-approved-this   # Let <tower> message recipients here (human only)
afx peer grant <tower> manager [--hold] --a-human-explicitly-approved-this   # Let <tower> message the Machine Manager here (human only)
afx peer grant <tower> --read [--read-decisions] --a-human-explicitly-approved-this   # Let <tower> read this Tower (human only)
afx peer grant --coordinator --architects [--read] [--read-decisions] --a-human-explicitly-approved-this   # The same for the account's coordinator (human only)
afx peer revoke <tower> | --coordinator [<address>...] [--read] [--read-decisions]   # Remove those grants, or all of them for that subject
afx peer revoke <tower> manager # Remove the Machine Manager's grant alone (`--coordinator manager` for the role's)
afx peer coordinator            # The account's coordinator: who holds it, what it may do here and why, the switch
afx peer coordinator deny       # Turn it off for this machine (anyone, agents included)
afx peer coordinator allow      # Turn it back on after a no (human only; asks to confirm at a terminal)
afx peer log [--peer <tower>] [-n <count>]   # The record of cross-Tower attempts and reads, in and out; never a body
afx peer limits                 # The limits this Tower enforces, and Codev Cloud's
```

- A grant names `codev:architect:local` (one architect), `codev:architect` (the front door),
  `--workspace codev` (every architect there), `--architects` (every architect of every workspace
  here, now and later), `--all` (every architect and builder) or `manager` (this Tower's Machine
  Manager, which no other grant covers, `--all` included; a bare word beside any others). Never a
  shell. `--hold` holds its messages for `afx inbox release`; where grants of both modes cover one
  recipient, hold wins.
- `--read` lets that Tower read this one's machine, agents and quota shares (`afx machine --tower`,
  `afx machine agents --tower`, `afx machine quota --tower`); `--read-decisions` its Attention items,
  and your recent answers there in your own words (`afx machine attention --tower`). `revoke` with
  `--read` or `--read-decisions` removes that capability only.
- By connecting, the coordinator may message every architect and the Machine Manager here,
  delivered (still through the mailbox and the render gate), and make every read, the quota shares
  included. Each request is admitted on Codev Cloud's statement that it comes from the same owner's
  coordinator, never another owner's. Grants to ordinary Towers are unchanged: a person gives each.
- A round trip needs the switch on at both Towers and a grant on each receiving one.
- **"Does not speak remote messaging":** a Tower states its protocol only when it connects, so that
  Tower must be upgraded and reconnected (its Tower restarted: a human's decision).
- **Just gone away:** a Tower that has just gone offline is still listed online for up to about two
  minutes. A send to it then is held on this Tower as `no-answer`, and is sent when it returns.
- **Human only:** `afx peer on`, `afx peer grant` and `afx inbox release` let another machine write
  into an agent's prompt or read this Tower. An agent does not run them on its own initiative.
  Through Codev Cloud's browser proxy they are refused: they are done at the Tower's own machine.
- **The account's coordinator:** Connecting a Tower to Codev Cloud lets the account's coordinator
  message every architect and the Machine Manager on it and read it. Anyone may turn that off for
  one machine with `afx peer coordinator deny`. Turning it back on (`afx peer coordinator allow`)
  is a person's decision: don't run it on your own initiative.
- `afx peer off` and `afx peer revoke` refuse further messages and reads at once; `off` keeps every
  grant. Messages from that Tower accepted but not yet delivered move to held for release.

## `--json` (send, peer list, peer show, inbox)

For a program: read these, never the printed lines, which are written for people and change. Each
prints exactly one JSON object on stdout and nothing else there (notices go to stderr). Without
`--json` nothing changes. The field names and codes are a contract, typed in `@cluesmith/codev-types`
(`afx-json.ts`, where every reason code is listed); a value Tower cannot determine is `null` or
`"unknown"`, never a guess. A command that cannot answer (Tower down, or older than the command)
prints `{"error": "…"}` and exits 1, so a caller never parses half an answer. Times are epoch ms.

**`afx send --json`** — `to` (as addressed), `resolvedTo`, `outcome`, `reason`, `detail`,
`messageId`, `remote`. The exit is as without `--json` (one failed send exits 1; `--exit-code` as
above). With `--all`: `{"results": [ … one per builder … ]}`.

| `outcome` | `reason` |
|---|---|
| `delivered`, `scheduled` | `null` |
| `held` — stored; **never resend** | `busy` (with `detail`: `user-text`, `tower-frame` (a message Tower delivered is on its input line, not submitted: a person submits or clears it), `no-composer-marker`, `dialog:account`, …), `no-live-pty`, `no-profile`, `held-for-release`; to another Tower `queued`, `tower-offline`, …; `REMOTE_HELD_ON_FAULT` |
| `unverified` — recorded as delivered; never resend | `no-echo`, `input-raced`, `submit-wait-ceiling-expired`, `not-submitted` |
| `refused` | Tower's code: `NOT_FOUND`, `REFUSED`, `MALFORMED_ADDRESS`, `AMBIGUOUS`, `DIALOG_SHOWING`, `NO_INPUT_BOX`, …; to another Tower the refusal's reason (`no-grant`, `remote-off`, `peer-too-old`, …) with `remote.refusedBy` |
| `unknown` — no answer to read; check `afx inbox` before sending again | `null` |

`remote` is `null` for a recipient on this Tower; else `tower`, `heldWhere` (`recipient` or
`this-tower`), `ahead`, `duplicate`, `refusedBy` (`this-tower`, `cloud`, `peer`), `retryAfterSec`.

```
$ afx send spir-42 "rebase on main" --json
{"to":"spir-42","resolvedTo":"builder-spir-42","outcome":"held","reason":"busy","detail":"user-text","messageId":"01JHX…","remote":null}
```

**`afx peer list --json`** — Tower's peer list as fields: `remoteMessaging` (this Tower's switch),
`towerName`, `tunnel`, `relay`, `listing`, `clockSkewSince`, `coordinator` (what the account's
coordinator may do here, with `access`, `may` and the `sentence` the displays print), and `towers`,
each with `name`, `online`, `remoteMessaging` (its switch as listed), `mayMessage` and `mayRead`
(grants, each with its `scope` and `mode`), `coordinator`, `marks`, and `architects`.
`architects` is `{reach, reason, by}`: can this Tower reach that Tower's architects. The list says
`no` (`remote-off`, `not-connected`, `not-registered`, `no-relay` by `this-tower`; `remote-off` by
`peer`) or `unknown`, never `yes`: that Tower's grants are known only by asking it.

```
$ afx peer list --json
{"remoteMessaging":"on","towerName":"laptop",…,"towers":[{"towerId":"01JS…","name":"studio","online":true,"remoteMessaging":"on","mayMessage":[{…,"scope":"architect","mode":"deliver","recipient":"codev:architect:local",…}],…,"architects":{"reach":"unknown","reason":null,"by":null}}]}
```

**`afx peer show <tower> --json`** — `asked`, `towerId`, `tower`, `answered`, `addresses` (each
`address`, `live`, `architect`), `truncated`, `reads`, `architects`, `manager`, `retryAfterSec`.
`architects` is `yes` when an address names an architect, `no` (`no-grant`, by `peer`) when none
does, `unknown` in a trimmed list. `manager`, of the same shape, is that Tower's Machine Manager:
`yes` (its address, `afx://<tower>/manager`, is then the last of `addresses`, with `architect:
false`), `no` with `no-grant` or `no-such-agent` (it runs none, or it is off) by `peer`, or `no`
with `peer-too-old` by `peer` when that Tower is too old to carry its address; `null` from a Tower
older than the field. A refusal is an answer too: `answered: false`, the answer's fields `null`,
`architects` and `manager` `no` with its reason, or `unknown` with it when it may pass
(`tower-offline`, `no-answer`, `rate-limited`, …); it exits 1, as without `--json`.

```
$ afx peer show studio --json
{"asked":"studio","towerId":"01JS…","tower":"studio","answered":true,"addresses":[{"address":"afx://studio/codev:architect:local","live":true,"architect":true},{"address":"afx://studio/manager","live":true,"architect":false}],"truncated":false,"reads":["machine","agents"],"architects":{"reach":"yes","reason":null,"by":null},"manager":{"reach":"yes","reason":null,"by":null},"retryAfterSec":null}
```

**`afx inbox --json`** — `workspace` (`null` in the Machine Manager's terminal, which lists its own
mail), `waitingForLocalAgent` and `heldForRelease` (each `id`, `to`,
`from`, `workspacePath`, `reason`, `detail`, `escalated`, `since`, `notBefore`), `waitingForPeer`
(each `id`, `to`, `from`, `tower`, `state`, `reason`, `since`, `expiresAt`, `nextAttemptAt`,
`inFlight`, `attempts`), `peerPaused`. Never a message's text: that stays behind `afx inbox show`.

```
$ afx inbox --json
{"workspace":"/path/to/codev","waitingForLocalAgent":[{"id":"01JHX…","to":"builder-spir-42","from":"architect:main","workspacePath":"/path/to/codev","reason":"busy","detail":"user-text","escalated":false,"since":1765540800000,"notBefore":null}],"heldForRelease":[],"waitingForPeer":[],"peerPaused":null}
```

## afx cleanup

Removes a finished builder's worktree and local branch, for every protocol. Otherwise keeps
them and says why.

```
afx cleanup -p <id> | -i <issue> | -t <task> [options]
```

| Flag | Description |
|------|-------------|
| `-p, --project <id>` | Builder ID (no leading zeros: `585` not `0585`), or a worktree directory under `.builders/` with no registry row |
| `-i, --issue <number>` | Cleanup bugfix builder by issue number |
| `-t, --task <id>` | Cleanup task builder (e.g., `task-bEPd`) |
| `-f, --force` | Waive the merged-PR requirement only (an abandoned lane, a builder that never had a PR) |
| `--keep-worktree` | Stop the session and remove the registry row; leave the worktree and branches as they are |
| `--keep-ignored` | No longer needed: the keep list is always copied out. Prints a notice |

```bash
afx cleanup -p 585                   # Remove if finished; otherwise prints every reason it was kept
afx cleanup -p 585 -f                # Abandoned lane: no merged PR needed, everything else still checked
afx cleanup -p 585 --keep-worktree   # Deregister only; worktree and branches stay
```

It removes the worktree and local branch only when all four hold:

1. **The PR is merged.** No PR, an open one, one closed unmerged, or one whose state cannot be
   read all keep the worktree.
2. **Nothing would be lost:** no uncommitted work beyond spawn's files, every commit on the
   remote, an `origin` remote to check that against, no initialized submodule, and no git
   repository nested under a keep-list path (a clone in `tmp/`): push any work in it, move it out
   or delete it, then run cleanup again. These are `codev check worktree`'s own checks, run with
   no `check.skip`.
3. **Nothing uses it:** no process running from it or naming its path (an `afx dev` server, a
   shell), and no `cleanup.integrationPaths` entry resolving into it.
4. **No hold is set** (`afx hold`, or any git worktree lock).

If any fails, it changes nothing, prints `Kept <worktree>` with every reason, and exits 1.
`--force` waives part 1 only. To remove, it stops the builder's own session, checks again,
copies the keep-list files and spawn's files to `~/.agent-farm/kept/<workspace>/<worktree-dir>/`
(checksum-verified), and runs `git worktree remove` without `--force`. **It never deletes the
remote branch.** Exit codes: `0` removed (also a shell builder, or `--keep-worktree`); `1` kept,
every reason printed; `2` the command failed: it prints what remains and keeps the registry row,
so a re-run picks up where it stopped.

The keep list is the ignored files matching `cleanup.keepIgnored` in `.codev/config.json`
(default `codev/projects/**`, `codev/state/**`, `.builder-*`, `tmp/**`, `scratch/**`).
Dependency and build output (`node_modules`, `dist`, virtualenvs, …) and symlinks are never
copied. A kept folder left by another worktree is a reason to keep. `cleanup.integrationPaths`
lists machine paths (absolute or `~/…`) that may point into a worktree, such as an OS plugin
folder.

**Note:** `afx cleanup -p` takes the plain number (`585`), not a zero-padded one (`0585`). `afx send` takes the full builder id (`spir-585`) or the bare number.

## afx hold / afx unhold

A hold records "this worktree is in use"; `afx cleanup` keeps a held worktree. Set one the moment
a worktree becomes load-bearing (a sideload target, a running service), even after its lane is
finished.

```bash
afx hold 585 --reason "Elgato sideload target"     # reason required: 1-200 characters, one line
afx unhold 585                                     # lift a hold you set
afx unhold 585 --a-human-explicitly-approved-this  # another's hold, or a lock set outside Codev
```

- The target resolves as `afx cleanup -p` does. A worktree takes one hold: to change the reason,
  unhold and hold again.
- Holds belong to architects and the human: a builder, or the Machine Manager, is refused. Only the
  setter lifts a hold; anyone else, and any lock set outside Codev, needs a human's explicit
  decision.
- A hold is a git worktree lock, so `git worktree list` shows it `locked` and git refuses
  `git worktree remove --force` on it. Git 2.31 or later is needed to list locks; on an older
  git `afx hold` fails rather than set a hold it cannot read back. `afx status` lists every hold under `Holds:` (`holds` in
  `--json`).
- Exit codes: `0` done; `1` refused (already held, nothing to lift, not the setter); `2` failed.

## afx status

```bash
afx status                      # Tower, workspace, architects and every builder
afx status --mine               # Only builders this architect spawned
afx status --activity           # Also: last transcript lines, API-error flag, running test/review processes (slower)
afx status --json               # Machine-readable (add --activity for the activity fields)
```

Under `Tower`, `Build` is what the running Tower was built from: version, commit, build time. When
another build is installed, a line says `Installed but not live`: a restart makes it live, and a
restart of Tower is a person's decision. `--json` carries both (`tower.build`, `tower.notLive`).
A `Remote messaging` line gives the switch, peers online, and this workspace's messages held for
release and waiting for a peer. Each builder row shows its live porch **Phase**, its own **Estimate** (`40%`, set with `porch progress`; empty when it has said none; `estimate` in `--json`), the **Gate** it waits at with its age (read from the builder's own worktree `status.yaml`), and **Last active** — time since its terminal last printed (`stopped` = no live session). A field that cannot be read shows `unknown`.
Every architect and builder shows its **Profile** and harness (`codex · codex`), or nothing when
it was started before profiles; `--json` carries `profile` and `harness`.
A `Holds:` section lists every held worktree under `.builders/` (with or without a builder row);
owner filters never hide it, and no section means no holds.

## afx whoami

```bash
afx whoami                      # Report this terminal's identity (workspace, type, name) and its address
afx whoami --json               # Same, as a single JSON object
```

Resolves identity from Tower/global.db's perspective: builder-worktree cwd
match first, then the Tower-injected `CODEV_ARCHITECT_NAME` env var. Exits 1
with an explanation when identity cannot be determined — it never guesses and
never defaults to `main` (issue #1094). Builders also get an `architect:`
field naming their spawning architect when recorded. Works without Tower.

In the Machine Manager's terminal (Tower sets `CODEV_MACHINE_MANAGER=1` there and nowhere else) it
reports type `machine-manager`, name and address `manager`, with no workspace.

The last line, `address:`, is this terminal's own address as another workspace on this Tower
types it (`codev:architect:review`, `codev:builder-spir-42`); `address` in `--json`. When there is
none it reads `address: none (<why, with the remedy>)` (`addressUnavailable` in `--json`): identity
and exit code are unaffected.

## afx machine

```bash
afx machine                        # How this machine stands, in one call
afx machine --json                 # The same figures as JSON (GET /api/machine)
```

Load averages and CPUs; memory available to new work (on macOS from the kernel's memory-status
level, as `memory_pressure` reports it; never the free pages alone), fleet RSS and RSS by workspace; disk
free and total for each volume that holds a running workspace or the agent-farm directory (each
volume once); each workspace with its live agents (a builder's spawning architect in JSON,
`spawnedByArchitect`), its repository (`origin`, never with a credential) and how many Attention
items wait on the owner (`attention: N waiting`, from its decisions file; JSON `decisionsFile`,
`openDecisions`, `decisionsReason`), with `, M responding` for the owner's requests `main` is still
answering (JSON `openRequests`); the installed Codev version; each harness, installed and signed in, from `codev doctor`'s checks
(Tower re-runs them at most every 10 minutes); and the Machine Manager's state. It reports numbers,
not verdicts. A figure that cannot be read says why. A stopped workspace is listed so it can be
started, and nothing of it is read (#2156): its repository and decisions are null in JSON, with no
reason, and the text prints only its line.

**Reads, of this Tower or another of yours** (through Codev Cloud, with a read grant there):

```bash
afx machine --tower <tower>        # <tower>'s machine read, printed as afx machine prints, under the line naming it
afx machine agents [--tower <tower>]      # Each workspace's architects and builders; builders waiting at a gate first, then who is stuck
afx machine attention [--tower <tower>]   # What waits on the owner in each workspace: each item's title, word, recommended word and Impact, and the owner's own words
afx machine quota [--tower <tower>]       # Each harness's quota shares: its reader's state, and each account's windows, current first
afx machine [agents | attention | quota] --all-towers   # Read this Tower and every other Tower on your account, with an outcome for each
```

Each takes `--json` and `--all-towers` (not combinable with `--tower`), and each but `afx machine quota` takes `--workspace <name>`. A read carries a fixed set of fields: names, states,
phases, gates, numbers and times, and for Attention items the title, the word, the kind, the recommended
word, the Impact line as plain text and when Tower first saw the item; for each workspace, the owner's recent
answers on the Attention page in their own words (a word with a note, or a note alone: at most 3, none older
than 7 days); and for an agent Tower lists as stuck, the cause's identifier and since when (JSON: `kind`,
`recommended`, `impact`, `firstSeenAt`, `ownWords`, `stuck`; absent from an older Tower). On this Tower
`afx machine attention` also prints the owner's requests, tracked ones marked so, the stuck terminals
with why, and the code of each in brackets, the code `afx notify --item` takes (JSON: `code` on each,
`requests`, with `setAside` on one in the Tracking list, and `stuck`). Never terminal contents, transcripts, message bodies or
other file contents. With `--tower`, `--json` adds `remote: { tower, readAt, pages, complete }`; a
long read arrives in pages, joined. Without
`--tower`, `afx machine --json` is unchanged, and `afx machine --workspace <name>` gives the read's
shape. A refusal exits 1 and says why: a missing grant names the command to run on the other Tower
(`On devvm: afx peer grant mbp --read`, or, when this Tower is the account's coordinator,
`On devvm: afx peer coordinator`, which says why the role may not); a read that
stopped midway prints what arrived and says it is incomplete.

With `--all-towers`, the command takes the account's Towers from the listing `afx peer list` uses,
reads this Tower locally and each other online Tower through Codev Cloud a few at a time, and gives
every Tower an outcome: `read`, `not-connected`, `refused` (with its reason and the command the
refusal names), or `failed` (with why). Text prints one block per Tower (this Tower first, then by
name), and a Tower that was not read says so in one line with its remedy. `--json` prints
`{ generatedAt, towers: [{ tower, self, outcome, code, reason, remedy, read }] }`, where `code` is
the wire reason code (`no-grant`, `remote-off`, `tower-offline`, `rate-limited`, `busy`,
`no-answer`, `no-such-agent`, `unsupported-version`, …) or local code (`incomplete`, `older-tower`,
`tower-down`), `null` when `outcome` is `read` (or no known code applies), and `read` is what the
single-Tower `--json` gives and is `null` unless `outcome` is `read`. Exits 0 whenever the
listing could be read (whatever the per-Tower outcomes); exits 1 only when the listing itself could
not (not connected to Codev Cloud, Tower down), with `{"error": …}` under `--json`. Uses the same
grants, limits and `afx peer log` records as single-Tower reads; `--workspace <name>` applies to
each Tower's read.

`afx machine quota` (machine-wide: no `--workspace`) prints what Tower's quota readers last found:
per harness its state (`read`, `reading`, `stale`, `refused`, `changed`, `signed-out`, `unavailable`,
`unreadable`, `off`) and next try, and per account an `accountKey` (16 hex digits, a one-way digest of
the provider's own account id: the same on two machines signed in to one account, naming none; null for
Gemini), whether it is current, when it was read, and each window's share used and reset time. Never an
account's address, plan or a provider's words. Asking lets a reading that is due start; it never waits
on a provider, so asking often gives the same `asOf` back. It needs `read` on the other Tower; an older
Tower says it does not know the read.

**Quota watch.** In the machine's `~/.codev/config.json`, set `quota.alarmLines` to percentages used
(default `[60, 75, 90]`; `[]` disables the watch). Set `quota.alarmTo` to an ordinary send address, such
as `my-project:architect` or `afx://<tower>/<workspace>:architect`. The usual grants apply to remote
addresses. Without `quota.alarmTo`, the Machine Manager gets the alarm. For an active harness, Tower
also asks the existing reader after more than 30 minutes without an attempt; ordinary limits and
back-offs still apply. If a reading passes several new lines, it reports only the highest and keeps
the lower lines quiet until reset. Tower labels the first reading of a window since startup so a
person can tell a reading that may repeat an alarm from a newly observed crossing.
If either setting is malformed, Tower tells the Machine Manager which setting is wrong, once per
distinct error until the settings are valid again. The quota watch is off until it is fixed.

Example, as the Machine Manager sees it:

```text
### [TOWER, quota watch] ###
Quota watch: 90% line (first reading since Tower started) — claude · 0123456789abcdef · "5-hour" · 92% used · reset 2026-12-01T15:00:00.000Z · read 2026-12-01T10:00:00.000Z · current yes
###############################
```

## afx manager

The **Machine Manager** is this machine's own agent: one per Tower, in no workspace, running in
`~/.agent-farm/site-manager/` on the harness in `shell.machineManager` (else `shell.architect`) of
`~/.codev/config.json`. Tower starts it when Tower starts, unless `machineManager.enabled` is false.
On every launch Tower writes its role and the `afx` and `codev` skills into that directory.
It sets up and tears down workspaces, watches what they share, keeps Codev and the harnesses fit,
and answers questions about the machine. Reach it with `afx send manager "…"`; from another of your
Towers, `afx send afx://<tower>/manager "…"`, under a `manager` grant on its Tower
(`afx peer grant <sender> manager`, a person's).

```bash
afx manager status [--json]     # starting, running, not ready, stopped, off or failed, with the reason
afx manager attach              # Attach this terminal to its terminal (detach with Ctrl-\; it keeps running)
afx manager start               # Start it (for this Tower session, even when the config turns it off)
afx manager stop                # Stop it until it is started again or Tower next starts
afx manager restart             # Stop it and start it again
afx manager start --new-conversation    # Start (or restart) it in a new conversation, not the recorded one
```

Each takes `-p, --port`. Start, stop and restart are idempotent and never leave two Machine Managers.
`not ready` means its harness is waiting at a prompt on its screen (a fresh directory's
folder-trust question, a sign-in): `afx manager attach` and answer it.
A start resumes its recorded conversation. If another process holds that conversation, the start
waits up to 10 s and then fails, naming the process: end it, or start with `--new-conversation`
(the conversation before stays on disk and is not resumed).

Tower tells the Machine Manager of every change on the Attention tab of every running workspace:
one message, headed as Tower's changes on the Attention page, whose first line begins `ATTENTION:`.
A message is written only for a change that wakes the Machine Manager: an item filed that waits on
the owner (`WAITING`), a ruling in the owner's own words, alone or beside a listed word (`WORDS`), an
answer to a request the owner tracks, while it waits on them (`ANSWERED`), or a terminal still stuck
two minutes after Tower found it (`STUCK`). Every other change rides along: it waits, untold, for
the next such message, and is told there as its item is by then, an answer to a request the owner
does not track and the owner's own Done among them.
Each changed item has a line: the word for its kind, or `ALSO` for one riding along, the waking
lines first; its code in brackets, its workspace, and what happened in a few words (filed, edited,
ruled, ruled in the owner's own words, closed, a question asked or answered, a request sent,
answered, replied to, tracked or ended). Among the waking lines and among the riding ones, Stuck
items come first, each as `stuck since <time>`, the terminal and why; `cleared` means it went on.
The Machine Manager's own terminal is never one. Every line about a
request the owner tracks says `tracked`, and `ended, no longer tracked` once they press Done. A line
with no code is about a whole workspace, such as a Decisions file that cannot be read: notify about
it without `--item`, naming the workspace. Under the lines come how many items wait on the owner and
the owner's notification rules, quoted from `notification-rules.md` in its directory, or that there
are none, or that they cannot be read. The Machine Manager writes that file: the owner's own words,
one rule to a line, each with the date they gave it, such as
`- Notify me whenever any attention request comes in. (14 December 2026)`. While it is busy or
stopped, that one message waits and is kept up to date.
`machineManager.attentionChanges: false` in `~/.codev/config.json` turns these messages off.

While the Machine Manager is stopped or at a dialog, no rule is applied. So when a change that wakes
it has waited 15 minutes untold, and a rule exists, or the rules cannot be read, or a change to a
tracked request has waited that long with it, Tower sends one notification of its own, saying that
the Machine Manager is not listening. A change that rides along waits untold by design, so it alone
never counts.
No second follows until a message has been delivered to it.

## afx notify

Notify the owner, on the Tower pages they have open. The Machine Manager runs it, when a change
matches a rule the owner gave it, and so may the owner from a plain shell; it is refused in an
architect's or a builder's terminal. Put what the owner must see on the Attention page instead: the
Machine Manager is told of it.

```bash
afx notify --item <code> "<text>"   # About one Attention item or request, by its code; pressing it opens the item
afx notify "<text>"                 # About no one item
afx notify --file <path>            # The text from a file, which never passes through a shell
afx notify --status                 # The browsers with notifications on, the last notifications, how many more may be sent
```

It shows as the browser's own notification from a Tower page open in a tab, once in each browser
the owner turned on (the Attention tab, "Turn on notifications in this browser"); not on a phone.
With no page open it waits, for up to 24 hours, and shows when one opens; a browser that cannot
notify shows it inside the page. It prints where it was shown, or that it waits: a waiting one is
recorded, so do not send it again. It is refused, exit 1 with the reason, for a text over 300
characters once put on one line, an item no longer open, a code two open items share, and past the
limit of 10 in any 10 minutes and 100 in any 24 hours (it says when the next may be sent). `--json`
prints Tower's answer, or `{ "error", "code", "retryAt" }`. A code is the same in every message,
after a rename and after a restart. When no browser has notifications on, it says so and where to
turn them on: the Attention tab of the Tower page, "Turn on notifications in this browser".

## afx tower

```bash
afx tower start                 # Start Tower (-p, else CODEV_TOWER_PORT, else 4100)
afx tower stop                  # Stop Tower
afx tower log                   # Tail Tower logs
afx tower status                # Daemon, its build (and whether the installed one is live) and cloud connection; time reporting while on; this Tower's name and remote messaging
afx tower connect               # Connect to Codev Cloud
afx tower connect --service <url>   # To a cloud other than the default
afx tower connect --retry       # Try the connection again now with this registration (displaced, rate limited, flapping); never re-registers
afx tower connect --claim       # Re-register, taking the name back from your disconnected tower
afx tower connect --headless    # Sign in with a code entered on any device (default over SSH / no display)
afx tower connect --deny-coordinator   # Connect with the account's coordinator turned off for this machine (needs Tower running here)
afx tower disconnect            # Disconnect from Codev Cloud
```

There is NO `afx tower restart` — use `afx tower stop && afx tower start`.

`afx tower connect` asks nothing about the account's coordinator, at a terminal or off one. After
connecting it prints one line: which Tower is the coordinator (or that none is named yet, and one
named later has the same), what it may do here, and `afx peer coordinator deny`, which turns it
off. With `--deny-coordinator`, a no that could not be recorded is said, and connect exits 1;
the connection stands.

**Reporting your time to Codev Cloud** (Issue #2113) is off unless the owner turns it on:
`{ "tower": { "reportTime": true } }` in `~/.codev/config.json`. Then, while connected, Tower sends
Codev Cloud each closed 6-minute block's input counts per workspace, by address name (counts, never
minutes or paths); workspaces named in `tower.reportTimeExclude` are never sent, and their counts
go after 25 hours, so taking one off the list sends at most the last 25 hours. Turning it on sends
what the record holds, up to 25 hours back; other unsent counts are kept 30 days. The Overview's
Your time note and `afx tower status` show when it last sent and how many blocks are owed. What this
Tower has sent stays in your Codev Cloud account until you delete it there. Turning it on is the
owner's decision: never set it yourself.

## afx ide

Manages the Codev IDE server (VS Code server-web) that Tower forwards at `/ide/`. Tower spawns
and owns the process; these commands drive it. Open a workspace at
`http://localhost:4100/ide/?folder=<abs path>`.

```bash
afx ide install                 # npm i -g @cluesmith/codev-ide, then report the installed version
afx ide start                   # Find codev-ide-server, ask Tower to spawn it (port 8200)
afx ide start --server-path <bin>   # Use this binary instead of discovery
afx ide start -p <port>         # Run the server on another port
afx ide stop                    # Stop the server
afx ide status                  # Port, PID, server path/version, extensions dir, sidebar version
```

**Discovery** (when `--server-path` is absent): `codev-ide-server` on `PATH`, then
`@cluesmith/codev-ide` next to the running codev install, then under `npm root -g`. Nothing
found exits 1 before Tower is contacted, naming `afx ide install` and `--server-path`.

**On every start** Tower checks `codev-ide-server --version` against a minimum (an older server
is refused with the installed version, the floor, and the upgrade command), installs the
sidebar vsix that ships inside `@cluesmith/codev` into `~/.agent-farm/ide-extensions` (skipped
when that version is already installed; other extensions in the directory are left alone), and
spawns the server with `--extensions-dir` pointing there. The first start can take a minute or more.

The server loads extensions only from `~/.agent-farm/ide-extensions`, so anything installed into
its default extensions directory is no longer loaded. Install additional extensions there:
`codev-ide-server --install-extension <id-or-vsix> --extensions-dir ~/.agent-farm/ide-extensions`.

A server that is already running is never killed by `start`. If it predates the current server
or sidebar, `start` warns: restart it with `afx ide stop && afx ide start`.

There is NO `afx ide restart` and NO `afx ide upgrade`. To upgrade, run `afx ide install`, then
`afx ide stop && afx ide start`.

## afx workspace

```bash
afx workspace start             # Start workspace for current project
afx workspace stop              # Stop workspace processes (takes -p, --port)
afx workspace start --profile <name>        # The same, with main on a profile (see afx profiles)
afx workspace add-architect --name <name>   # Add a named sibling architect terminal (takes --profile too)
afx workspace remove-architect <name>       # Remove a sibling architect (cannot remove main)
afx workspace recover           # Revive builders whose shellper died (e.g. after reboot)
afx workspace list [--json]     # Every workspace on this Tower and its agents, as addresses
afx workspace name <name>       # Give the current workspace an explicit address name
afx workspace name --clear      # Remove it: addressed by its directory name again
afx workspace setup <repo> [<dir>]          # Clone a repository and launch it as a workspace
afx workspace remove <workspace>            # Dry run: what removal would delete, and what blocks it
afx workspace remove <workspace> --yes      # Delete the directory, then Tower's records of it
afx workspace remove <workspace> --records-only   # Dry run: forget an entry at a protected place; nothing on disk
afx workspace export [<workspace>] [-o <file>]   # One archive: the folder, Tower's rows, the conversations
afx workspace import <archive> [--dry-run]       # Same absolute path here; a copy until cutover
afx workspace cutover [<workspace>] [--yes]      # Make the imported copy the live one on this Tower
```

**`afx workspace setup <repo> [<dir>]`** clones, then launches (a repository without `codev/`
is adopted). `<repo>` must be `https://…`, `ssh://…`, `user@host:path` or an absolute local
path; anything else (`ext::…` and every `<transport>::` form, other schemes, a leading `-`) is
refused before git runs. Without `<dir>` it clones into `machineManager.workspacesDir/<repo name>`
from `~/.codev/config.json`. The destination must not exist. A failed clone leaves nothing; a
clone that fails to launch stays, and the error names the path to retry with
`cd <path> && afx workspace start`. Takes `-p, --port`.

**`afx workspace remove <workspace>`** takes the workspace's name, as `afx workspace list`
prints it, or its directory. A name that is also, from the current directory, the path to
something else is refused as ambiguous: pass the full path. The full path comes first in the
output. Stop the workspace first.
Without `--yes` it deletes nothing: it reports what it would delete (with the files git ignores,
which are not counted as work) and everything that blocks it. With `--yes` every check runs
again, then the tree is deleted, then Tower removes its records: registry entry (it is no
longer listed), architect and builder records, file tabs, cron state and peer grants. Its Attention
history is kept, and the output says how to read it (`afx attention history --workspace <name>`). Messages still held
for its agents are dismissed, and messages they sent that have not left (for another Tower, or a
delayed send not yet due) are cancelled, counted in the dry run. Refused whatever the flags: a workspace Tower does not know (a
builder worktree never is: use `afx cleanup`), one still running (anything a stop left behind is
listed), a symbolic link, a filesystem root, the home directory, the Machine Manager's home, the
agent-farm directory (an entry Tower recorded at one: `--records-only`, below), a directory inside or holding another workspace, a tree holding a mount
point, any entry whose kind cannot be determined (on Windows, a reparse point that is not a
symlink or junction) or whose existence cannot be checked, and a workspace holding its
repository's git data while a worktree of that repository lies outside it (remove that worktree
first: `git worktree remove`, or `afx workspace remove` if it is a workspace). Links, junctions included, are removed as links and never followed; the dry
run lists them with their targets. Refused unless `--force`: uncommitted or untracked files,
stashes, and commits no remote-tracking ref reaches (with no remote, every commit), in the
workspace, its worktrees and its submodules, and a directory that is not a git repository. It
judges from local state only and never fetches. A deletion that fails part-way exits non-zero,
lists what remains and keeps the records. Takes `-p, --port`. Removing an imported copy also deletes
the conversation folders its import created.

**`afx workspace remove <workspace> --records-only`** is for an entry Tower recorded at a protected
place (a filesystem root, the home directory, the agent-farm directory, the Machine Manager's home)
before it refused those places: Tower can neither start nor delete it. Tower forgets the same records
a removal clears; nothing on disk is touched, not the directory and not a conversation folder. A
workspace recorded inside it keeps its own. Refused for any other workspace (use `afx workspace
remove`), and while anything of the workspace itself runs (what runs of a workspace inside it, of the
Machine Manager or of a machine shell is theirs). Without `--yes`, a dry run. **A person's act: an
agent never runs it on its own initiative.** With `--yes` it also needs
`--a-human-explicitly-approved-this`; without that it refuses.

**Moving a workspace to another machine** (`export`, `import`, `cutover`). On the old machine, while
the workspace runs (a stop deletes builder rows): `afx workspace export [-o <file>] [--include-env]
[--exclude <pattern>] [--no-attention-history]`. It writes one `0600` archive: the folder (`.git`, worktrees and gitignored
state included; ignored dependency/build folders, untracked credential files and untracked `.env*`
left out and named; a tracked file always travels), Tower's `known_workspaces`, `architect`,
`builders` and `cron_tasks` rows (no runtime columns, no cron output), its Attention history (a Codev
older than that refuses the archive: `--no-attention-history` leaves it out), nothing else of `global.db`,
and each agent's Claude Code sessions whose recorded `cwd`s all lie in the workspace (other
harnesses' conversations are not carried). The archive holds conversations: treat it as sensitive.
On the new machine: `afx workspace import <archive> --dry-run`, then without `--dry-run`. Import puts
the workspace at exactly the same absolute path and never overwrites (anything at the path, any row,
any conversation folder it would write is a refusal). The result is a **copy**, labelled
`copy of <tower> · not cut over`: its cron tasks are held (`held: copy until cutover`), its
architects resume their conversations at `afx workspace start` and are told they are copies, its
builders are stopped (`afx spawn <issue> --resume`), and a message to a stopped imported builder is
refused. A trust offer (re-apply the source's Claude Code folder trust) is made once, only on a
terminal, at import or the next `afx workspace start`. `afx workspace cutover [--yes]` makes the copy
the live one: the label clears, cron fires, each `@startup` task runs once, and it prints the
`afx workspace stop` to run on the original. Codev never touches the original. Import and cutover
take `-p, --port`; all three refuse on native Windows.

**`afx workspace list`** is how to find an address for `afx send`. One block per workspace, one
address a line:

```
$ afx workspace list
codev          /Users/ana/dev/codev
  codev:architect:main            live
  codev:architect:review          live
  codev:builder-spir-1940         live
codev-cloud    /Users/ana/dev/codev-cloud
  codev-cloud:architect:main      live
  codev-cloud:architect:tunnel    no live terminal
```

A line that is only an address and `live` / `no live terminal` is ready to paste; a message to an
agent with no live terminal is held until it has one. The listing is for the caller: an agent
you may not name carries `reach through <address>` (for a builder, another workspace's front
door). A workspace that is not running is listed with no agents. A workspace shown as
`(no address name)` says why on the next line, with the command that fixes it.

**`afx workspace name <name>`** sets the name other workspaces write before the colon. It is the
remedy when two workspaces share a directory name (neither can be addressed until one is named)
or when a directory name cannot be written in an address. Letters, digits, `.`, `_` and `-`,
starting with a letter or digit, stored lower-cased; `architect`, `arch`, `builder` and `manager` are
reserved; a name another workspace already answers to is refused. Run it from the workspace to name (from a
builder worktree it names the builder's workspace).

These (`workspace list`, `workspace name`, the `address:` line of `whoami`, and
`afx send <workspace>:architect:<name>`) need a Tower of this version. Right after an upgrade the
running Tower is the old one: each says so, and `afx tower stop && afx tower start` fixes it.

**Recreating a dead architect** (its process died while Tower kept the registration):
re-add it under the SAME name, then re-init its identity:

```bash
afx workspace add-architect --name <name>
afx send architect:<name> 'You are architect <name> in this workspace. Use your arch-init skill with the name <name>: read codev/state/<name>.md and follow it.'
```

Plain words, which every harness acts on: Codex does not run skills as slash commands, and leaves
`/arch-init <name>` unsent in its input box.

If it ran on a profile, name it again (`--profile <name>`): an architect that has exited for good has
lost its record. Builder-to-architect affinity survives the death (builders keep their Owner), so a
same-name re-add restores routing with no worktree impact and no builder disruption.
`afx workspace recover` revives builders only, not architects.

`afx dash` is a deprecated alias — use `afx workspace` instead.

## afx cron

```bash
afx cron list                   # List all cron tasks
afx cron status <name>          # Check task status
afx cron run <name>             # Run immediately
afx cron enable <name>          # Enable
afx cron disable <name>         # Disable
```

There is NO `afx cron add` — create YAML files in `.af-cron/` directly:

```yaml
name: Service Health Check      # required, unique per workspace
schedule: "*/15 * * * *"        # required, cron expression (or @hourly/@daily/@startup)
command: ./health-check.sh      # required, run via shell
message: "Health alert: ${output}"  # required, ${output} = trimmed command output
condition: "exitCode != 0"      # optional JS expression, see below
target: architect               # optional, default architect
timeout: 30                     # optional, seconds, default 30
enabled: true                   # optional, default true
```

`condition` is a JavaScript expression with two variables in scope: `output` (string — the command's trimmed output) and `exitCode` (number — 0 on success, the command's exit code on non-zero exit, 124 on timeout, -1 on spawn failure). With a `condition`, the message is delivered exactly when it evaluates truthy — including on failed runs (e.g. `exitCode != 0` alerts when the command fails). Without a `condition`, the message is delivered only when the command exits 0.

The command runs through the platform shell — `/bin/sh` on macOS/Linux, `cmd.exe` on Windows. cmd.exe does not treat single quotes as quotes, so quote arguments with double quotes (`\"` for a quote inside one, e.g. `--jq "select(.conclusion == \"failure\")"`). But cmd.exe still counts every `"` as a quote toggle, so the text *between* an escaped `\"…\"` pair is unquoted to it: keep shell metacharacters (`|`, `&`, `<`, `>`, `^`) out of inner strings, and put anything that needs them in a script. A condition is evaluated on failed runs too, so a condition that inspects `output` should also require `exitCode == 0` — otherwise the command's own error text (tool missing, not authenticated, offline) reads as the alert.

## afx attention

The Attention tab: what waits on the owner, in the workspace's decisions file
(`codev/state/pending-decisions.md`, kept by the hub architect `main`). Each item is a
decision, task, information or operational item; `resources/decision-protocol.md` has the format.

```bash
afx attention init              # Create the decisions file; turns on the Attention tab
afx attention lint [file]       # Check items before posting: exit 0 clean, 1 findings, 2 unreadable
afx attention answer <id> <n> --file <path>   # Answer the owner's question <n> on item <id>, from an architect's terminal
afx attention answer <id> <n> '<answer>'      # The same, with the answer in quotes
afx attention show <id>         # An item's questions and answers, open or closed, a closed item's full text and rulings too; a request's, open or done
afx attention show <id> --workspace <name>    # The same, from outside its workspace (a name or a full path); a stopped or removed one's from the kept history
afx attention history [--workspace <name>] [--since <date>] [--json]   # What was decided, closed and ended, in every workspace
afx attention requests          # The owner's requests to main: those main is responding to, those waiting on the owner, then those tracked
afx attention track <id>        # Track a request for the owner, when they ask: set aside until it is answered again
afx attention tracked           # Tracked requests and follow-ups, in every running workspace, with threads
afx attention ice <id>... [--until <date>] --a-human-explicitly-approved-this  # Put open items on ice for the owner, on their word
afx attention unice <id>...     # Bring items back from ice
afx attention follow --title "<title>" --owes "<what, and to whom>" [--due <time>] [--file <first text>]
afx attention answer <followup-id> --file <path>  # Add news from the opening architect, without a question number
afx attention done <followup-id> # End the follow-up from its architect's terminal
```

The owner's question arrives as a message, `QUESTION <id> #<n>: <title>`, with their words quoted
after `> ` and the command that answers it; it goes to the architect the item's id names, else
`main`. The answer shows on the item; the file is not touched. Answering the same question again
replaces the answer: the earlier one stays on the item, struck through and marked superseded
(`(superseded)` in `afx attention show`), and the command says so. Nothing is deleted.
The owner can also send `main` a request from the Attention page, outside the file. It arrives as
`REQUEST <request-id> #<n>` (ids begin `request.`, which no item's id may) and is answered with
the same `afx attention answer`; ask the owner anything back inside the answer. The owner ends it
with Done, and `main`, if it still owed an answer, gets one `DONE <request-id>` line.
Tower keeps each item's full text, rulings and closing line, and every request, and deletes none of it.
`history` lists what is over, newest first (the latest 50; `--since 2026-12-01` for all since then), and
`--json` writes the whole record, open items too. To cite an earlier ruling, print it with `show`. A word
given in chat is kept only by the item's line in `## Ruled`, so such an item is listed as `closed`.
The owner can track a request (Track, beside Done): it leaves their open list until an architect
answers it again, and the Machine Manager gets one `TRACK <request-id>` line, and a `DONE` line when
the owner ends it. A tracked request takes answers as before; each new one brings it back.
The owner can also put an open item on ice (Put on ice, on the card): parked, not answered, out of
every waiting count until they bring it back or its date comes. The item's architect gets one
`ON ICE <id>: parked by the owner, not answered[, until <date>]` line and one `OFF ICE <id>` line when it
returns. An item on ice is not ruled: neither act on it nor withdraw it; closing it takes it off ice,
an edit does not. `afx attention ice` does the same from a terminal, only on the owner's word (refused
without the flag); `show` and `history` say when an item was on ice.

An architect's own promise goes in a **follow-up**, not an item. For the owner's word, open an
item instead. `follow` is architect-only (not a builder, plain shell or Machine Manager) and
prints `followup.` plus eight hex characters; that prefix is reserved and item lint reports it.
Give a title and what you owe, optionally a due time with an offset or `Z` and a file with first
news. The existing Tracking list shows the architect, title, obligation, due/overdue and latest
news, never an item kind or word line or a count in the owner's open list. Owner replies use the
existing thread and go to the opener's inbox. News is appended. Owner Done sends one
`DONE <followup-id>` to the opener; opener Done needs no notice. Tower queues one
`DUE <followup-id>: <title>` at due time, including after restart, but not if already ended.
The Machine Manager is not told about follow-ups. `requests`, `tracked` and `show` read them;
`show` still works after Done and `history` lists ended ones. Local and `--tower` machine Attention
list only active follow-ups, in `workspaces[].followups[]`: id, architect, title, owes, dueAt,
openedAt and latestNewsAt, never the thread. Existing machine request reads are unchanged.

`afx decisions init` and `afx decisions lint` are the same commands, under their old name.

## Other commands

```bash
afx open <file>                 # Open file in annotation viewer (NOT system open)
afx shell                       # Spawn utility shell
afx attach                      # Attach to running builder terminal
afx rename <name>               # Rename current shell session
afx architect                   # Start architect session in current terminal
afx dev [builder-id]            # Run a builder's dev server (see the runnable-worktrees skill)
afx setup [builder-id]          # Re-run worktree.postSpawn for an existing builder
```
