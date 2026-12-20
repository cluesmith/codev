# afx - Agent Farm CLI

The `afx` (agent-farm) command manages multi-agent orchestration for software development. It spawns and manages builders in isolated git worktrees.

## Synopsis

```
afx <command> [options]
```

## Global Options

```
--architect-cmd <command>    Override architect command (`afx architect` only)
--builder-cmd <command>      Override builder command
--shell-cmd <command>        Override shell command
```

To start one builder or architect on another command, use a profile (see [afx profiles](#afx-profiles)).

## Commands

### afx workspace

Workspace commands - start/stop the workspace for this project.

> **Deprecation note:** `afx dash` is a deprecated alias for `afx workspace`. It still works but prints a deprecation warning.

#### afx workspace start

Start the workspace.

```bash
afx workspace start [options]
```

**Options:**
- `--no-browser` - Skip opening browser after start
- `--profile <name>` - Start `main` on this profile, which it then keeps (see [afx profiles](#afx-profiles)). `main` must not be running. `--profile default` puts it back on `shell.architect`
- `--cmd "<command>" --harness <name>` - Start `main` on a one-off command. Needs `--a-human-explicitly-approved-this`
- `--a-human-explicitly-approved-this` - A person named this choice: needed for `--cmd`, and for a profile marked `"choose": "person"`
- `-r, --remote <target>` - Start Agent Farm on remote machine (see below)
- `--allow-insecure-remote` - Bind to 0.0.0.0 for remote access (deprecated)

`shell.architect` in `.codev/config.json` is the command of an architect started for the first time
without a profile. One that has been started keeps its own.

**Description:**

Starts the workspace with:
- Architect terminal (Claude session with architect role)
- Web-based UI for monitoring builders
- Shellper session management

The workspace overview is served by Tower at `http://localhost:4100`.

**Examples:**

```bash
# Start with defaults
afx workspace start

# Start without opening a browser
afx workspace start --no-browser
```

All workspaces share one Tower on port 4100; there are no per-project port blocks.

**Sign-in.** Each architect is checked on the harness it runs (its profile's, or the one its command
or `shell.architectHarness` names), and is not started while that harness reports signed out: the
output says `not signed in` with the sign-in command (`claude auth login`, `codex login`), and Tower
starts it within a minute of the sign-in. While `main` is held, its siblings are held with it. A held start lives in Tower's memory, so after a Tower restart run
`afx workspace start` again. What it was told to start on (`--profile`, `--cmd`) is recorded at once,
so that start runs the same command even if the profile was edited meanwhile; until then the architect
is listed as `held until <harness> is signed in, on profile <name>`. An architect whose command names no harness Codev knows starts as
before, and the output says its sign-in was not checked and which setting names its harness.

**A copy** (imported with `afx workspace import`, not cut over) is labelled as one, with its cron
tasks held. Run in your terminal, the start also makes the trust offer import kept for it.

**Which Tower.** Every command that talks to Tower takes `-p, --port`. Without it, afx uses
`CODEV_TOWER_PORT`, which Tower sets to its own port in every terminal it starts (architects,
builders, shells, the Machine Manager, cron task commands), so an agent always talks to the Tower
that started it; outside a Tower terminal it is unset, and the port is 4100. A `CODEV_TOWER_PORT`
that is not a port is an error, and when no Tower answers on the port it names, the command fails
saying so: afx never tries 4100 in its place.

**Prerequisites:**
- SSH server must be running on the remote machine
- Agent Farm (`afx`) must be installed on the remote machine
- **Passwordless SSH required** - set up with `ssh-copy-id user@host`
- Same version of codev on both machines (warnings shown if mismatched)

**Troubleshooting:**

If the remote can't find `claude` or other commands, ensure they're in your PATH for non-interactive shells. Add to `~/.profile` on the remote:
```bash
export PATH="$HOME/.local/bin:$PATH"
```

**Limitation**: File annotation tabs (`afx open`) use separate ports and won't work through the tunnel. Use terminals for file viewing, or forward additional ports manually.

**Legacy mode** (deprecated):

```bash
# DEPRECATED: Exposes workspace without authentication
afx workspace start --allow-insecure-remote
```

The `--allow-insecure-remote` flag binds to `0.0.0.0` with no authentication. Use `--remote` instead for secure access via SSH.

#### afx workspace stop

Stop all agent farm processes for this project.

```bash
afx workspace stop [-p <port>]
```

**Options:**
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**Description:**

Stops all running agent-farm processes including:
- Terminal sessions (Shellper processes)
- Workspace servers
- All architect terminals (`main` plus any sibling architects registered via `afx workspace add-architect`)

Does NOT clean up worktrees - use `afx cleanup` for that.

---

#### afx workspace add-architect

Register an additional named architect terminal in an active workspace (Spec 755).

```bash
afx workspace add-architect [--name <name>] [--profile <name>]
```

**Options:**

- `--name <name>` - Explicit architect name. Must match `[a-z][a-z0-9-]*` and be at most 64 characters. If omitted, the next available auto-numbered name is assigned (`architect-2`, `architect-3`, ...).
- `--profile <name>` - Start it on this profile, which it then keeps (see [afx profiles](#afx-profiles)). `--profile default` is `shell.architect`
- `--cmd "<command>" --harness <name>` - Start it on a one-off command. Needs `--a-human-explicitly-approved-this`
- `--a-human-explicitly-approved-this` - A person named this choice: needed for `--cmd`, and for a profile marked `"choose": "person"`

**Description:**

Multi-architect support lets the same workspace host more than one architect terminal so that each architect's builders can route their `afx send architect` messages back to that specific architect — instead of every message landing at the lone singleton.

The first architect started in a workspace (by `afx workspace start`) is named `main` by default. Use `afx workspace add-architect` to register additional architects.

**Naming rules:**

- Names match `[a-z][a-z0-9-]*`, max 64 characters.
- Empty `--name` is rejected (use no `--name` to auto-number).
- Reusing an already-registered name in the same workspace is rejected.
- `main` is reserved (Spec 786) — the validator rejects it explicitly. `main` is the workspace's default architect, created by `afx workspace start`.

**Auto-numbering (Spec 755):**

When `--name` is omitted, Tower picks the smallest unused integer ≥ 2 from the existing `architect-<N>` set:

- `{}` → `architect-2`
- `{main}` → `architect-2`
- `{main, architect-2}` → `architect-3`
- `{main, architect-3}` → `architect-2` (fills the gap)
- Custom names (e.g. `sibling`) don't participate in the numbering sequence.

Removing a numbered architect leaves a gap that the next auto-add fills (no renumbering of existing architects).

**Examples:**

```bash
# Auto-numbered second architect (becomes architect-2):
afx workspace add-architect

# Explicit name:
afx workspace add-architect --name sibling

# On a profile: another harness, model or mode
afx workspace add-architect --name review --profile opus
```

**Related**:

- Every architect terminal Tower starts has `CODEV_ARCHITECT_NAME` injected into its environment. `afx spawn` reads this variable to tag each new builder row with the spawning architect's name (`spawnedByArchitect`). Builders running in an architect terminal therefore inherit that architect's identity transparently. Spec 786 Phase 2 also re-injects this variable when shellper auto-restarts an architect's PTY, so identity is preserved across crash recovery.

---

#### afx workspace remove-architect

Remove a previously-added sibling architect from an active workspace (Spec 786 Phase 4).

```bash
afx workspace remove-architect <name>
```

**Arguments:**

- `<name>` - The architect to remove. The default `main` architect cannot be removed.

**Description:**

Removes the named sibling architect from Tower's in-memory map, terminates its PTY cleanly, and deletes its row from `state.db.architect`. Removing an architect with in-flight builders is allowed — those builders' subsequent `afx send architect` calls fall back to `main` via the existing routing chain (Spec 786 OQ-A).

**Examples:**

```bash
# Remove a sibling:
afx workspace remove-architect sibling

# Refuses to remove main:
afx workspace remove-architect main
# ✗ Cannot remove the default 'main' architect.
```

**Available surfaces:**

- CLI (this command)
- Dashboard: click the X on a sibling architect's tab → confirmation modal lists any in-flight builders (informational; remove proceeds regardless per OQ-A).
- VSCode extension: right-click a sibling under the "Architects" tree section → "Remove Architect" → modal confirmation.

---

#### Architect address grammar

`afx send architect[:<name>]` routes messages to the named architect's PTY (Spec 755).

- `architect` (no name) — resolves to the SPAWNING architect when the sender is a builder (`spawnedByArchitect`); falls back to `main` when the spawning architect is gone or the sender isn't a builder. This is the headline value prop of multi-architect support.
- `architect:<name>` — explicit target in the sender's own workspace. Works from any sender, including architect-to-architect messaging (e.g. `main` sending to `architect:sibling`); a builder may name only its spawning architect.
- `<workspace>:architect` — another workspace's front door: `main`, else the first registered, whoever sends.
- `<workspace>:architect:<name>` — a named architect in another workspace on this Tower (Spec 1940). Architects and humans only; a builder is refused and told the front door. See `afx send` for the full list of forms and `afx workspace list` for finding an address.
- Names containing `:` are rejected by the validator (collides with the grammar).

**Example:**

```bash
# Inside main's terminal, send to sibling:
afx send architect:sibling "Please check this"

# Inside a builder spawned by sibling, send back to it:
afx send architect "Status update"
```

---

#### Persistence and recovery

Spec 786 Phase 3 added graceful-restart persistence for sibling architects; Bugfix #826 extended it with workspace scoping via a schema change — `state.db.architect` now has `workspace_path` as part of the composite primary key, so architects registered in workspace A cannot appear in queries scoped to workspace B.

- **`afx workspace stop` → `afx workspace start`**: sibling architects survive. Tower's `stopInstance` marks the workspace as "intentionally stopping" so the cascaded architect exit handlers skip the `setArchitectByName(workspacePath, name, null)` call, preserving rows in `state.db.architect`. On next start, `launchInstance` creates `main` and then re-spawns persisted siblings via `addArchitect` — `getArchitects(resolvedPath)` returns only this workspace's rows (Bugfix #826). Each architect comes back on the profile, command and harness its row records (Spec 2178).
- **Tower crash**: `terminal_sessions` rows + shellper processes survive. Tower's `reconcileTerminalSessions()` reconnects on startup.
- **Permanent exit (max-restart exhaustion, `remove-architect`)**: rows are auto-deleted from `state.db.architect` (Spec 786 OQ-B — keeps state.db an accurate mirror of reality).
- **Dashboard "Stop All"** (or `POST /workspace/<base64>/api/stop` directly): full wipe, including sibling rows. Per-workspace `state.db.architect` rows are removed pre-emptively in the route handler. Use this when you want to start over from scratch. There is no `afx workspace stop-all` CLI today — the full-wipe path is currently API-only via the dashboard.

---

#### afx workspace list

List every workspace on this Tower with its agents, as addresses for `afx send`.

```bash
afx workspace list
afx workspace list --json
```

**Description:**

The way to find an address: do not guess a workspace's name. Tower answers for the caller, who is
identified as `afx send` identifies a sender, so the listing shows what *this* caller may send to.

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

- One block per workspace: its address name and path, then its architects, builders and shells.
  Workspaces that are not running (no open terminal) come last, marked `not running`, with no
  agents listed; an address that names one is refused as not running.
- A line that is only an address and `live` or `no live terminal` is ready to paste into
  `afx send`. A message to an agent with no live terminal is held (`no-live-pty`) until it has one.
- An agent the caller may not address is still listed, with `reach through <address>` beside
  it. For a builder, an architect in another workspace shows that workspace's front door.
- A workspace with no usable address name is shown as `(no address name)`, with the reason and
  the command that fixes it on the next line; its agents are shown in brackets, not as addresses.
- `--json` prints Tower's answer unchanged: `workspaces[]`, each with `path`, `running`,
  `addressName`, and `agents[]` of `kind`, `name`, `address`, `live`, `sendable` and, when the
  caller may not address the agent, `reachThrough`; and `copyOf`, the original's Tower and export
  time for a workspace imported with `afx workspace import` and not cut over, else null.
- A copy is labelled under its header line: `copy of <tower> · not cut over (exported <time>)`.

Needs Tower running, at this version. Against a Tower started before the upgrade it says so:
restart Tower with `afx tower stop && afx tower start`.

---

#### afx workspace name

Give the current workspace an explicit address name, or remove it.

```bash
afx workspace name <name>
afx workspace name --clear
```

**Description:**

A workspace is addressed by its directory name, lower-cased, unless it has an explicit name. An
explicit name is the remedy when two workspaces share a directory name (an address using that
name fails, listing both, until one of them is named) and when a directory name cannot be written
in an address. Tower holds the names; the change applies to the next address resolved.

- A name is letters, digits, `.`, `_` and `-`, starting with a letter or digit. It is stored
  lower-cased.
- `architect`, `arch`, `builder` and `manager` are reserved words in addresses and are refused.
- A name that another workspace already answers to, as its explicit name or its directory name,
  is refused.
- `--clear` removes the explicit name: the workspace is addressed by its directory name again,
  the old name stops resolving at once and is free for another workspace.
- Run from a builder worktree it names the builder's workspace, not the worktree.

```bash
$ afx workspace name cloud
[ok] This workspace is now addressed as 'cloud'.
[info] Another workspace reaches its front door with: afx send cloud:architect "…"
```

Needs Tower running, at this version (see `afx workspace list`).

---

#### afx workspace setup

Clone a repository and launch it as a workspace, in one command (Spec 2041).

```bash
afx workspace setup <repo> [<dir>] [-p <port>]
```

**Description:**

Clones `<repo>`, then launches the clone in Tower, which adopts a repository that has no
`codev/`. The new workspace appears in `afx workspace list` and on the landing page's Workspaces tab.

- `<repo>` must be `https://…`, `ssh://…`, the scp form `user@host:path`, or an absolute local
  path. Anything else is refused before git runs: every remote-helper form (`ext::…`, which
  makes git run a program, and any other `<transport>::…`), any other scheme, and anything
  starting with `-`. The clone runs with no shell, with `--` before the source, with git's
  protocols restricted to those transports and with git's credential prompt off.
- The destination is `<dir>`, else `<machineManager.workspacesDir>/<repository name>` from
  `~/.codev/config.json` (with neither, it refuses and says how to set one). It must not exist
  at all; an empty directory is refused too.
- A failed clone removes the destination and registers nothing. A clone that fails to launch is
  left in place, and the command exits non-zero naming the path and the error; retry with
  `cd <path> && afx workspace start`.

---

#### afx workspace remove

Remove a stopped workspace: its directory, then Tower's records of it (Spec 2041).

```bash
afx workspace remove <workspace>                 # dry run: report only
afx workspace remove <workspace> --yes           # delete
afx workspace remove <workspace> --yes --force   # delete, even with unsaved work
afx workspace remove <workspace> --records-only  # dry run: forget an entry at a protected place
afx workspace remove <workspace> --records-only --yes --a-human-explicitly-approved-this   # a person forgets it
```

**Description:**

`<workspace>` is the workspace's name, as `afx workspace list` prints it (looked up as `afx send`
looks up a workspace), or its directory. Because this command deletes, it never picks between
the two: a name that is also, from the current directory, the path to something that exists and
is not that workspace is refused as ambiguous, as is a name several workspaces answer to; pass
the full path then. Both the dry run and `--yes` print the full path first. Stop the workspace
first (`cd <path> && afx workspace stop`).

Without `--yes` nothing is deleted: it reports what it would delete — the whole tree, its
builder worktrees, and a summary of the files git ignores, which are not counted as work — and
everything that blocks it. With `--yes`, every check runs again (an earlier dry run is never
trusted), the tree is deleted, and then Tower removes its records: the registry entry (the
workspace is no longer listed), architect and builder records, terminal-session rows, file tabs, cron
state and peer grants. Its Attention history is **kept** (Spec 2303): its items, rulings, questions,
answers and requests, with what was still open counted as ended by the removal. Both the dry run and
`--yes` say how many, and the command that reads them,
[`afx attention history --workspace <name>`](#afx-attention-history). A workspace made later at the same
path starts with an empty history. Messages
still held for its agents are dismissed (kept as history, never delivered). Messages its agents sent that have not left yet are cancelled the same way, since no
sender is left to answer: messages waiting for another Tower, and delayed sends not yet due.
The dry run counts it. A message whose relay to another Tower is under way at that moment is
left to its answer and named; `afx inbox dismiss <id>` ends it if it stays held. Tower checks
for itself that the directory is gone and nothing runs before it removes anything. Removing a copy
(imported with `afx workspace import`, not cut over) also deletes the conversation folders its
import created, listed in the report; after cutover they are the workspace's own history, and are
kept and named.

Refused whatever the flags:

- a directory Tower does not know as a workspace (a builder worktree never is: `afx cleanup`
  removes those);
- a workspace that is running: a live terminal, a terminal-session row, or a shellper of Tower's
  working in its tree. Anything a stop left behind is listed;
- a target that is itself a symbolic link;
- a filesystem root, the home directory, the Machine Manager's home or the agent-farm directory, or
  anything inside or holding one of them (an entry Tower recorded at one: `--records-only`, below);
- a directory inside another known workspace, or holding one;
- a tree holding a mount point (an entry on another device): deletion never crosses a
  file-system boundary;
- an entry whose kind cannot be determined: its directory listing and `lstat` disagree (on
  Windows, a reparse point that is not a symlink or junction, such as a mounted volume or a cloud
  placeholder), a link whose target cannot be read, or an entry that cannot be read;
- a path whose existence cannot be checked (a worktree, a submodule's git entry, or the argument
  read as a path): only "no such file" means missing, and any other error is named with its code;
- a workspace holding its repository's git data while a worktree of that repository lies outside
  it: deleting the workspace would leave that checkout without its git data. Each is named;
  remove it first (`git worktree remove`, or `afx workspace remove` if it is a workspace Tower
  knows). Builder worktrees inside the workspace are deleted with it.

Links inside the tree, Windows junctions included, are removed as links: deletion never follows
one, and what it points at is not touched. The dry run lists every link that leads out of the
tree with its target, and those inside it up to twenty, with a count of the rest.

Refused unless `--force` (unsaved work, judged from local state only; nothing is fetched):

- uncommitted changes or untracked (not ignored) files;
- stashes;
- commits on a local branch or a detached HEAD that no remote-tracking ref reaches (with no
  remote, every commit);
- each of these in any worktree of the repository and any initialized submodule;
- a directory that is not the top of a git repository, or any git check that fails.

Symbolic links inside the tree are removed as links, never followed. A deletion that fails
part-way exits non-zero, lists what remains and keeps Tower's records, so the workspace stays
listed; run the command again once the cause is dealt with. Exit code `1` for any refusal.
Needs Tower running: without it, nothing can be said about what runs.

**`--records-only`** (Issue #2362) is for an entry Tower recorded at a protected place (a
filesystem root, the home directory or a directory holding it, the agent-farm directory, the Machine
Manager's home, or anything inside or holding one of them) before it refused to add one. Tower can
neither start such an entry nor delete it, so this makes Tower forget it: the same records the
removal above clears, with its Attention history kept, its held messages dismissed and its unsent
ones cancelled. Nothing on disk is touched: not the directory, nothing under it, no conversation
folder. Without `--yes` it is a dry run that says what it would forget and what blocks it.

It is a person's act, never an agent's on its own initiative: with `--yes` it also needs
`--a-human-explicitly-approved-this`, and without that it refuses before anything is asked of Tower.
`--force` does not apply.

Refused: any workspace that is not at a protected place (pointed at `afx workspace remove`, which
removes it with its directory), one Tower does not know, and one while anything of it runs: the same
check as above, counting only what is of the workspace itself. A live terminal or terminal-session
row recorded under it always counts. In its tree, what belongs to another workspace Tower has
recorded inside it, or to the Machine Manager or a machine shell, is not its own; any other shellper
there counts, and so does a process table Tower cannot read. A workspace inside it is not a refusal,
since nothing is deleted, and keeps every record of its own. Tower checks the place, and what runs,
again for itself before it forgets anything.

---

#### Moving a workspace to another machine

`afx workspace export`, `import` and `cutover` move one workspace, with Tower's records of it and
its agents' Claude Code conversations, to another machine, where its architects and builders resume
their conversations (Spec 2104). The workspace keeps its absolute path: worktrees, conversation
folders and Tower's rows all hold absolute paths, so import puts it at exactly the path it had.

```bash
# On the old machine, while the workspace runs (a stop deletes builder rows)
afx workspace export -o repo.codev-workspace.tar.gz
# Move the file over a channel you trust; then, on the new machine
afx workspace import repo.codev-workspace.tar.gz --dry-run
afx workspace import repo.codev-workspace.tar.gz
cd /same/path/repo && afx workspace start   # the architects resume their conversations
afx spawn 42 --resume                       # a builder resumes its conversation
afx workspace cutover                       # when this copy should be the live one
# Then, on the old machine: afx workspace stop
```

Until cutover the imported workspace is a **copy**: the original may still be running, so each
surface labels it `copy of <tower> · not cut over`, its cron tasks are held, and its stopped
builders refuse messages. Codev never stops or changes the original. Native Windows is not supported
yet: the three commands exit at once saying so, and a Tower on Windows refuses import and cutover
requests.

#### afx workspace export

Write one archive of a workspace for `afx workspace import` on another machine.

```bash
afx workspace export [workspace] [-o <file>] [--include-env] [--exclude <pattern>]... [--no-attention-history]
```

**Options:**
- `-o, --output <file>` - The archive to write (default: `<name>-<YYYYMMDD-HHMMSS>.codev-workspace.tar.gz` in the current directory); never overwritten
- `--include-env` - Carry the workspace's `.env`, `.env.*` and `.envrc` files (left out by default)
- `--exclude <pattern>` - Leave out paths matching a gitignore-style pattern, relative to the workspace (repeatable)
- `--no-attention-history` - Leave out the workspace's Attention history, which stays on this machine

**Description:**

`[workspace]` is a path or a name as `afx workspace list` prints it; without it, the workspace
holding the current directory. The archive is one `.tar.gz` file, mode `0600`, holding:

- **The workspace folder**, `.git` and the builder worktrees under `.builders/` included, and files
  git ignores (such as `codev/state/`). Left out: dependency and build folders when git ignores
  them (`node_modules`, `.venv`, `dist`, `build`, `target` and the like), credential files git does
  not track (`*.pem`, `*.key`, `id_rsa*`, `.netrc`, `.git-credentials`, `.credentials.json`,
  tokens in `.npmrc`, and others), `.env*` files git does not track unless `--include-env`,
  `--exclude` matches, the output file, and sockets, FIFOs and devices. A file git tracks travels
  whatever its name (and is named), so `git status` on the copy reads as it does here. Symbolic
  links travel as links, never followed. Every file and folder left out is named in the output.
- **Tower's rows of the workspace**: its `known_workspaces`, `architect`, `builders` and
  `cron_tasks` rows, without runtime columns (pids, ports, terminals) and without cron output, and its
  [Attention history](#afx-attention-history) when it has one (Spec 2303): every item with its texts
  and rulings, the questions and answers, and the requests, open and ended. A Codev older than the
  history refuses an archive that has it; `--no-attention-history` makes one it takes.
  Nothing else in `global.db` travels: not terminal sessions, peer grants, held messages, the Machine
  Manager, Codev Cloud settings, the local key or the machine id. Since no message travels, a
  question or request that had not reached its architect, or was dismissed, reads on the copy as sent
  and being answered: ask it again there. The owner's Track marks (Spec 2299) do not travel either, so a
  request tracked here is back in the open list on the copy, never hidden (#2334).
- **The agents' Claude Code conversations**, chosen per session: a transcript under
  `~/.claude/projects/` travels when every `cwd` it records is the workspace, one of its worktrees
  or a folder inside the workspace. The output says, for each agent, `carried (N sessions, size)` or
  `not carried: <reason>`. Conversations of Codex and other harnesses are not carried; those agents
  start fresh.
- Whether the source's Claude Code trusted each of those paths (that one flag of `~/.claude.json`,
  no other key), for the trust offer at import.

Export works on a running workspace (a transcript being written is copied up to its last complete
line) and changes nothing on this machine. Export while the workspace runs: `afx workspace stop`
deletes builder rows, so a stopped workspace exports its worktrees but no builders. It reads
`global.db` read-only and needs no Tower running.

The conversations may hold secrets that appeared in a session, and export cannot scrub them: treat
the archive as sensitive, move it over a channel you trust, and delete it once imported.

Refused, writing nothing: a workspace that is, or holds, the home directory, the Tower state
directory, `~/.claude`, `~/.codex`, `~/.config`, `~/.ssh` or (macOS) `~/Library`; a git remote URL
that carries a password or token, or an `Authorization` `http.extraheader` (named, with how to fix
it); a folder that is not the top of a git repository; a workspace or worktree reached through a
symbolic link; a copy that has not been cut over; an Attention history that makes Tower's rows more
than the 64 MiB an archive holds of them (export with `--no-attention-history`); native Windows.

#### afx workspace import

Put a workspace from `afx workspace export` on this machine at the same absolute path, with Tower's
records of it and its agents' conversations.

```bash
afx workspace import <archive> [--dry-run] [-p <port>]
```

**Options:**
- `--dry-run` - Report every refusal and everything it would write; write nothing
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**Description:**

Needs Tower running; it first names the Tower it writes to (the port, where the port came from, and
the state directory that Tower reports). Before writing anything it checks the whole archive (its
format, every checksum, and every entry's path: no absolute path, no `..`, no hard link or device,
nothing written through a link an earlier entry made) and every row. It never overwrites: anything
at the workspace path (even an empty folder), any of Tower's rows for that path, an address name
another workspace uses, or a conversation folder the archive would write is a refusal, each named;
`--dry-run` reports them all at once. A path inside a dot-folder of the home directory, the Tower
state directory or (macOS) `~/Library` is refused, and so is a Windows path.

On success the folder is in place, then the conversations under `~/.claude/projects/`, then Tower's
rows in one transaction: each architect and builder row records where it came from, and a record of
the import is kept. A failure after the first write removes exactly what the import wrote. It prints
what it wrote, what stayed on the source, the source Tower, and the next steps: the harness sign-in
when this machine is signed out, the trust offer, the first-run screens the agents will still show,
`afx workspace start`, the command that resumes each builder, and how cutover works.

**A copy until cutover.** The imported workspace is labelled `copy of <tower> · not cut over (exported
<time>)` in `afx workspace start`, `afx workspace list` (`copyOf` in `--json`), `afx status`, Tower's
API and the dashboard, until `afx workspace cutover`:

- Its cron tasks are held, `@startup` ones included: `afx cron list` shows `held: copy until cutover`.
- `afx workspace start` resumes each architect's carried conversation, and each reads a first message
  from import: it is a copy, the original may still be live, and the scheduled tasks its
  conversation holds (Claude Code: `CronList`) now fire on this machine too, so it should cancel any
  that must not run here.
- Builders are registered and stopped. `afx spawn <issue> --resume` resumes one from its carried
  conversation, first warning that its original may still be running and that two builders on one
  branch will conflict. `afx send` to one that is still stopped is refused (`STOPPED_IMPORTED`), not held.
- `afx workspace remove` of a copy also deletes the conversation folders its import created.

**Trust.** When the source's Claude Code trusted the workspace or a worktree, import offers once, on
a terminal, to re-apply those decisions here. Under each path it lists what trusting that folder
lets run (the MCP servers in `.mcp.json`, the hooks in `.claude/settings.json` and
`.claude/settings.local.json`); the default is No, and no flag answers it. Off a terminal, or when
this machine has no `~/.claude.json` yet, the offer waits for the next `afx workspace start` run in
your terminal, and is made once.

Refused at once on native Windows. Tower refuses an import request that comes through Codev Cloud's
tunnel.

#### afx workspace cutover

Make an imported copy the live workspace on this Tower.

```bash
afx workspace cutover [workspace] [--yes] [-p <port>]
```

**Options:**
- `-y, --yes` - Do not ask; required when not run on a terminal
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**Description:**

`[workspace]` is a path or a name as `afx workspace list` prints it; without it, the workspace
holding the current directory. On a terminal it asks once, defaulting to No. Then the copy label
clears, its cron tasks fire from their next matching minute (Tower checks once a minute), each of its
`@startup` tasks runs once, now, and each of its architects gets a message saying so.

**Codev never touches the original**: cutover sends nothing to the source Tower. It prints the
command to run there (`afx workspace stop`, in the workspace on that machine); until then both sides'
architects are live.

Refused: a workspace that is not a copy, one already cut over included; off a terminal without
`--yes`; native Windows; a request through Codev Cloud's tunnel.

---

### afx spawn

Spawn a new builder.

```bash
afx spawn [number] --protocol <name> [options]
```

**Arguments:**
- `[number]` - Issue number (positional)

**Required:**
- `--protocol <name>` - Protocol to use: spir, aspir, air, bugfix, pir, maintain, experiment. **REQUIRED** for all numbered spawns. Only `--task`, `--shell`, and `--worktree` spawns skip this flag.

**Options:**
- `--task <text>` - Spawn builder with a task description (no `--protocol` needed)
- `--shell` - Spawn a bare Claude session (no `--protocol` needed)
- `--worktree` - Spawn worktree session (no `--protocol` needed)
- `--files <files>` - Context files (comma-separated; requires `--task`)
- `--no-comment` - Skip commenting on the issue
- `--soft` - Use soft mode (AI follows protocol, you verify compliance)
- `--strict` - Use strict mode (porch orchestrates, default)
- `--resume` - Resume an existing builder worktree
- `--force` - Skip safety checks (dirty worktree, collision detection)
- `--branch <name>` - Build on an existing remote branch instead of creating one (requires `--protocol`)
- `--remote <name>` - Remote to fetch the `--branch` from (fork PRs)
- `--no-role` - Skip loading role prompt
- `--profile <name>` - Run the builder on this profile, which it then keeps (see [afx profiles](#afx-profiles)). With `--resume`, choose again. `--profile default` is `shell.builder`. Not with `--shell`
- `--cmd "<command>" --harness <name>` - Run the builder on a one-off command. Needs `--a-human-explicitly-approved-this`. Not with `--shell`
- `--a-human-explicitly-approved-this` - A person named this choice: needed for `--cmd`, and for a profile marked `"choose": "person"`
- `--max-load <n>` - Read the one-minute load average first; at or above N, exit 75 with the load and the limit, creating nothing (no branch, worktree or registry row). Unsupported on native Windows, which reports no load average (exits 1).
- `--wait <seconds>` - With `--max-load`: re-read every 15 seconds for up to this long, then spawn or exit 75

**Preconditions:**

The spawn command requires a **clean git worktree**. Before spawning:

1. Run `git status` to check for uncommitted changes
2. Commit any pending changes — builders branch from HEAD, so uncommitted specs/plans/codev updates are invisible to the builder
3. The command will refuse to spawn if the worktree is dirty (override with `--force`, but the builder won't see your uncommitted files)

**Description:**

Creates a new builder in an isolated git worktree. The builder gets:
- Its own branch (`builder/<project>-<name>`)
- A dedicated terminal in the workspace overview
- The builder role prompt loaded automatically

**Examples:**

```bash
# Spawn builder for SPIR project (issue #42) — --protocol is REQUIRED
afx spawn 42 --protocol spir

# Spawn builder for a bugfix
afx spawn 42 --protocol bugfix

# Spawn with task description (no --protocol needed)
afx spawn --task "Fix login bug in auth module"

# Spawn bare Claude session (no --protocol needed)
afx spawn --shell

# Spawn with context files
afx spawn 42 --protocol spir --files "src/auth.ts,tests/auth.test.ts"

# Run the builder on a profile: another harness, model or mode
afx spawn 42 --protocol air --profile codex

# Resume an existing builder
afx spawn 42 --resume
```

**Common Errors:**

| Error | Cause | Fix |
|-------|-------|-----|
| "Missing required flag: --protocol" | Forgot `--protocol` | Add `--protocol spir` (or bugfix, air, etc.) |
| "Dirty worktree" | Uncommitted changes | Run `git status`, commit changes, retry |
| "Builder already exists" | Worktree collision | Use `--resume` to resume, or `afx cleanup` first |
| "The builder harness claude is signed out on this machine" | The builder's harness reports signed out | Run `claude auth login` (Codex: `codex login`), then spawn again |

**Sign-in.** When Codev identifies the builder's harness (from its profile, its command, or
`shell.builderHarness`) and that harness reports signed out, spawn refuses before it creates
anything, naming the sign-in command: a builder would stop at its sign-in screen. A builder command
that names no harness Codev knows spawns as before, with a note that its sign-in was not checked.

**A builder that came by import** (`afx workspace import`): while its workspace is a copy,
`afx spawn <issue> --resume` first warns that the builder's original may still be running on the
source Tower and that two builders on one branch will conflict, then resumes it from its carried
conversation.

---

### afx profiles

List what this workspace can start a builder or an architect on.

```bash
afx profiles [--json]
```

A **profile** is a command with a name: another harness, another model, or another mode. A person
writes it into config once; after that, one flag starts an agent on it, and the agent keeps it for
life:

```bash
afx spawn 42 --protocol air --profile codex
afx workspace add-architect --name review --profile opus
```

#### Defining profiles

In the `profiles` block of a config file, one entry per name:

```json
{
  "profiles": {
    "codex":     { "command": "codex", "harness": "codex" },
    "opus":      { "command": "claude --model opus", "harness": "claude", "for": ["architect"] },
    "plan-only": { "command": "claude --permission-mode plan", "harness": "claude", "choose": "person" }
  }
}
```

| Key | Meaning |
|-----|---------|
| `command` (required) | The program and its arguments: a string, split at spaces, or an array of words (use the array when a word contains a space). |
| `harness` (required) | What drives the program: `claude`, `codex`, or a name defined in the `harness` block (see the agy example below). It is never guessed from the command. |
| `for` | `["builder"]`, `["architect"]`, or both. Left out, it means both. |
| `choose` | `"anyone"` (the default): an architect may choose it without asking. `"person"`: it starts only with `--a-human-explicitly-approved-this`, given when the person named that choice. |

- **The command is not a shell line.** Nothing in it is expanded, so write full paths (`~` is not
  your home directory here), and a `$` or a backtick is refused. Put anything that needs a shell in
  a wrapper script and name the script as the command.
- **Never put a secret in a command.** It is copied into Codev's database, or into the builder's
  worktree and launch script. When a launch needs a secret, or another account's environment, point
  `command` at a wrapper script kept outside the repository:
  `{ "command": "/opt/agents/claude-work", "harness": "claude" }`.
- **A builder runs with nobody at its terminal**, so its command needs whatever flag you allow its
  harness to work without asking, as your `shell.builder` has.
- **Names** are lowercase letters, digits and hyphens, at most 32. `default` (the workspace's
  `shell.architect` or `shell.builder`) and `one-off` are reserved.
- **Where.** `~/.codev/config.json` for the machine, the project's `.codev/config.json` for the team,
  `.codev/config.local.json` for one engineer. The later file wins: a profile there replaces the
  same-named one whole, and `null` removes it. A malformed profile stops the config from loading,
  and the error names the profile and its file.

#### Choosing one

The same flags work on `afx spawn` (every mode but `--shell`), `afx workspace add-architect`, and
`afx workspace start` (for `main`, which must not be running):

| Flag | What starts |
|------|-------------|
| `--profile <name>` | That profile. `--profile default` is the workspace's `shell.*` command. |
| `--cmd "<command>" --harness <name>` | A one-off command, under the rules for a profile's `command`. Each flag needs the other, and both need the flag below. |
| `--a-human-explicitly-approved-this` | Records that a person named this choice. Needed for `--cmd`, and for a profile marked `"choose": "person"`. An agent passes it only when the person named that choice. |

In VS Code, *Spawn Builder* and *Add Architect* ask which profile to use when the workspace has one
to offer.

#### When a start is refused

A start on a profile or a one-off never falls back to the default. Before anything is created, it is
refused, saying what is missing, when:

- no profile has that name, or it is not `for` this role, or the person's flag is missing;
- the harness is unknown or retired, or cannot run that role;
- Codev could not deliver messages to it: it can to claude, codex and agy. An OpenCode builder is
  therefore still started through `shell.builder`, not a profile;
- the program and the harness belong to different tools (command `codex`, harness `claude`);
- the program is not installed;
- for an architect, the running Tower is older than profiles, as it is right after an upgrade:
  `afx tower stop && afx tower start`.

`afx profiles` reports the same verdict for every profile, before you try one.

#### It stays with the agent

Every start records the agent's profile, command and harness, and every later start of that agent
reads the record instead of config: a crash, a clean exit, a Tower restart,
`afx workspace stop` and `start`, `afx spawn <n> --resume`, `afx workspace recover`. Editing or
removing a profile, or changing `shell.architect` or `shell.builder`, does not change an agent that
has a record. That includes `main`: when its record is no longer the workspace default,
`afx workspace start` says so.

To change what an agent runs:

| Agent | Command |
|-------|---------|
| A builder | `afx spawn <n> --resume --profile <name>` |
| `main` | `afx workspace stop` (it stops every agent of the workspace), then `afx workspace start --profile <name>` |
| Another architect | `afx workspace remove-architect <a>`, then `afx workspace add-architect --name <a> --profile <name>` |

A change of harness starts a new conversation, and the command says so.

A workspace moved with `afx workspace export` and `import` carries the choice of each agent on a
profile or a one-off. An agent on the default starts on the other machine's default.

An agent started before profiles shows no profile in `afx status`. It starts next on the
workspace default, says so in one line, and is recorded from then on. `afx status` warns under an
architect this would move to another program.

The dashboard marks every agent with a record, the default included, with a small icon for its
program, after its tab's or row's name: a prompt `>_` for Claude Code, an open book for Codex, the
twins' sign for Gemini (agy), a hexagon for any other (or a default whose command names no
harness), and a warning sign for a record that cannot be read. Hovering the icon names the
program, the profile and the harness. An agent started before profiles has no icon. The VS Code
sidebar, whose rows hold text, names a profile only when it is not the default.

#### The listing

```
Launch profiles
  default: builder · claude · starts here
    defined in: shell.builder from /srv/app/.codev/config.json
  default: architect · claude · starts here
    defined in: shell.architect from /srv/app/.codev/config.json
  codex: builder, architect · codex · does not start here
    defined in: /srv/app/.codev/config.json
    As a builder: Profile "codex" runs "codex", which is not installed here (not found on PATH). …
  plan-only: builder, architect · claude · starts here, needs the person's word
    defined in: /home/ana/.codev/config.json
```

`--json` is an array of `{ name, for, harness, choose, definedIn, startsHere, why }`. `default` comes
first, once per role; its `harness` is `null` when its command names none. `why` is the reason a
profile does not start here, or a warning about the default, else `null`.

#### Worked example: an architect on agy

Codev has no built-in harness for agy (Google's Antigravity CLI), so the config also says how to
drive it: a `harness.agy` block. Without that block the start is refused. **Every value below is an
example**: the model id, the flags and the wording are yours to choose.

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

- `roleArgs` (required): the arguments, added after the command, that give an architect its role. agy
  has no system-prompt flag, so the role goes in its first prompt. `${ROLE_FILE}` becomes the path of
  the file holding the role, `${ROLE_CONTENT}` its whole text.
- `roleScriptFragment` (required): the same for a builder, as shell text in its launch script. It is
  empty here because the profile is for architects only.

Leave both blocks in config: nothing uses them unless a start names the profile.

```bash
afx workspace add-architect --name design --profile agy
```

Codev cannot resume an agy conversation. Each time this architect restarts it is agy again, with a
new conversation and its role given again. If the `harness.agy` block is removed, a new start is
refused, and a running agy architect does not restart once it exits.

**An agy architect started before profiles** (no profile in `afx status`) is untouched while its
process runs. Once it exits, it does not come back as agy. To keep it on agy, add the profile above,
then remove that architect and add it again with `--profile agy`. That starts a new conversation,
and from then on it survives every restart.

---

### afx codex-view

Let Codex agents show their conversation in the dashboard's conversation view.

```bash
afx codex-view [--off]
```

**Options:**
- `--off` - Stop giving Codex agents Codev's reporter, for this Codex home

**Description:**

A Codex agent's conversation shows in the conversation view only when Codex runs Codev's lifecycle reporter, which tells Tower the agent's session, its record (Codex's rollout file under `$CODEX_HOME/sessions`, else `~/.codex/sessions`) and its turn state. Codex stops at start-up while a hook it has not been told to trust is declared, so Codev gives an agent the reporter only after it has seen Codex run it on this machine. This command asks for that, once.

Run it in a terminal of your own. It asks Codex what it supports (`codex features list`, `codex --help`), then runs Codex in the foreground, in the current folder, with exactly the hooks Codex agents get (and `--no-daemon`) and no prompt, and with Codex's start-up update question off when that Codex takes the key, as for every agent (issue #2417). Codex shows its own review of the hooks: trust Codev's there (or review them in Codex's `/hooks`), then quit Codex. As Codex shuts down it runs the trusted hook that writes Codev's trust mark (`codex-trust-mark.json` in Codev's hooks folder), and the command says either "Codex runs Codev's reporter: Codex agents started from now on show their conversation." or "Codex did not run Codev's reporter, so nothing changes." No model call is made.

From then on each Codex architect or builder Codev starts gets the reporter on Codex's command line (`-c hooks.<Event>=…` and `--no-daemon`). Nothing is written to Codex's home, a repository or a worktree; Codev never passes `--dangerously-bypass-hook-trust`, never writes Codex's trust and never reads Codex's configuration. Agents started before keep their launch: their tab says so. A Codex that cannot run hooks, or a Codev release that changes the hooks, launches agents exactly as before until the command is run again.

The reporter runs whether the conversation view's setting is on or off, so a Codex agent's row on the overview and in `afx status` shows the state Codex reports instead of liveness alone.

`--off` deletes this Codex home's entry from the mark (`$CODEX_HOME`, else `~/.codex`): Codex agents started afterwards launch without the reporter. Codex's own trust of the hooks is left as it is.

**Exit codes:** `0` Codex now runs the reporter, or `--off` finished; `1` it does not (Codex cannot run hooks, could not be started, or quit without running the reporter).

### afx status

Show status of all agents.

```bash
afx status [options]
```

**Options:**
- `--mine` - Only builders spawned by the current architect (`CODEV_ARCHITECT_NAME`)
- `--architect <name>` - Only builders spawned by the named architect
- `--activity` - Also show each builder's session activity and running test/review processes (slower)
- `--json` - Machine-readable output (with `--activity`, includes the activity fields)

**Description:**

Displays the current state of Tower, the registered architects, and every
builder. Each architect's line ends with its profile and harness; each builder
row shows its own, and what the builder is doing now:

- **Build** - what the running Tower was built from: the version, the commit
  (`+ uncommitted changes` when the build had some) and the build time, or
  `commit not recorded`. When the installed build is another one, the line under
  it says `Installed but not live`: a restart of Tower makes it live. With Tower
  down, `Installed build` shows this program's own. In `--json`: `tower.build`,
  `tower.notLive`, and `tower.buildError` when it could not be read
- **Profile** - the profile and harness it was started on (see
  [afx profiles](#afx-profiles)): `default · claude` for the workspace's own
  command, nothing for an agent started before profiles, `unreadable`
  (with the reason under the row) when its record cannot be read
- **Phase** - the porch phase, read from the builder's own worktree
  `status.yaml` (`—` when the worktree has no porch project)
- **Estimate** - the builder's own estimate of how far along its project is,
  `40%`, as it last set it with `porch progress` (Spec 2458); empty when it has
  said none
- **Gate** - the human gate it is waiting at, and for how long. A gate is
  judged by its PR's state (Spec 1229): when the forge says that PR merged or
  closed, the column reads `PR #N merged` / `PR #N closed` instead; when the PR
  could not be read, the gate is shown with `— PR state not checked: <reason>`.
  With Tower running the answer is the overview's; otherwise `afx status`
  reads each waiting gate's PR itself, a few seconds at most per PR
- **Last active** - how long since its terminal last printed anything;
  `stopped` when it has no live session, `unknown` when Tower is not running
- **Held** - held-message count, shown when the workspace has held messages
- **Remote messaging** - the switch, how many of your other Towers are online (from the last peer list; no call to Codev Cloud), and this workspace's messages held for release and waiting for a peer (Spec 1967)
- **Holds** - every held worktree under `.builders/`, with or without a builder row (see `afx hold`). Printed only when one is held; the owner filters never hide it

**Example output (Tower running):**

```
Agent Farm Status
  Tower: running
    Build: 4.0.0 · 0123abcde · built 2026-12-14 20:31Z
    Uptime: 1342s
    Active Workspaces: 1
    Memory: 87MB

  Workspace: my-project
    Status: active
    Terminals: 3

  Architects:
    main (pid=12345 terminal=sess-abc-123)  default · claude

  Builders:
    ID                    Owner           Type      Profile             Phase         Estimate   Gate                  Last active
    ──                    ─────           ────      ───────             ─────         ────────   ────                  ───────────
    builder-spir-42       main            protocol  default · claude    specify       20%        spec-approval (2h)    5m ago
    builder-air-43        main            protocol  codex · codex       complete      100%       —                     stopped
    builder-bugfix-44     main            bugfix    default · claude    implement                —                     just now

  Held messages: none
  Remote messaging: off · peers not listed yet · 0 held for release · 0 waiting for a peer
```

`--activity` adds a section with, per builder: when its agent session
transcript was last written, whether its last reply was an API error, its
last three transcript lines, and the test or review processes (`vitest`,
`pnpm test`, `consult`, …) running under its terminal. Transcript fields are
read from the builder's pinned Claude session; on other harnesses, or when the
file cannot be read, they show `unknown`. The process table read is bounded
to a few seconds and also reports `unknown` when it cannot finish. The
transcript lines are verbatim conversation text (control characters
stripped): check them before pasting `--activity` output into a public issue.

```
  Activity:
    builder-spir-42  session write: 2m ago  ·  API error: no
      > assistant: Running the suite before signalling porch.
      > tool: Bash(pnpm test)
      running: test pnpm test (pid 4242)
```

In `--json`, each builder keeps its existing fields (`status` and `phase` are
the values recorded at spawn) and adds `porchPhase`, `estimate` (the
builder's figure, 0 to 100, or null when it has said none) and `estimateSetAt`
(when it set it, or null), `gate` (`{name, since}` or null), `gatePrNote` (the
PR-state words above, or null), `lastActivityAt`,
`terminalLive`, and `activity` (null without `--activity`). Any field that
could not be read is `null`. Each architect and builder also carries `profile`
and `harness` (both `null` when unrecorded), and `launchUnreadable`: why its
launch record could not be read, else `null`.
The top level also carries `holds` and `holdsError` (see `afx hold`).

---

### afx whoami

Report this terminal's agent identity — workspace, type, and name — from
Tower/global.db's perspective, and its own address.

```bash
afx whoami
afx whoami --json
```

**Description:**

Resolves who the current terminal's agent is. Identity precedence:

1. **Builder worktree** — when CWD is inside `.builders/<id>/`, the canonical
   builder id is verified against `global.db` (the same resolution `afx send`
   uses). An unverifiable worktree identity is an error, never a fallthrough
   to the next signal.
2. **`CODEV_ARCHITECT_NAME`** — the env var Tower injects into architect
   terminals.
3. **Unknown** — exits non-zero with an explanation. There is no implicit
   fallback to `main` (issue #1094: unverified identities misroute messages).

Works without Tower running (reads `global.db` read-only).

In the Machine Manager's terminal, where Tower sets `CODEV_MACHINE_MANAGER=1` (and nowhere else), it
reports type `machine-manager`, name and address `manager`, and no workspace.

**Example output (architect terminal):**

```
workspace: codev
type: architect
name: main
address: codev:architect:main
```

**Example output (builder worktree):**

```
workspace: codev
type: builder
name: builder-spir-984
architect: main
address: codev:builder-spir-984
```

The `architect:` line is the builder's spawning architect; it is omitted when
not recorded (legacy rows).

The `address:` line is always last. It is this terminal's own address as another
workspace on this Tower types it. When there is none it reads
`address: none (<why, with the remedy>)`: the workspace shares its directory name
with another running workspace, its directory name cannot be written in an address,
or `global.db` has not been migrated by a Tower of this version (restart Tower:
`afx tower stop && afx tower start`). Identity and exit code are unaffected.

**JSON output:**

```bash
afx whoami --json
# {"workspace":"codev","type":"builder","name":"builder-spir-984","architect":"main","address":"codev:builder-spir-984"}
```

When there is no address, `address` is absent and `addressUnavailable` holds the reason.

On failure, `--json` prints `{"error":"..."}` to stdout (the human-readable
explanation still goes to stderr) and exits 1.

**Exit codes:** `0` identity resolved; `1` identity unknown or unverifiable.

---

### afx machine

How this machine stands, in one call (Spec 2041).

```bash
afx machine [--json] [-p <port>]
afx machine --tower <tower> [--workspace <name>] [--json]
afx machine --all-towers [--workspace <name>] [--json]
afx machine agents [--tower <tower>] [--workspace <name>] [--json]
afx machine agents --all-towers [--workspace <name>] [--json]
afx machine attention [--tower <tower>] [--workspace <name>] [--json]
afx machine attention --all-towers [--workspace <name>] [--json]
afx machine quota [--tower <tower>] [--json]
afx machine quota --all-towers [--json]
```

`afx machine decisions` is the same command as `afx machine attention`, under its old name.

**Description:**

Prints Tower's machine status (`GET /api/machine`, which `--json` prints as is):

- load averages (1, 5, 15 min) and the CPU count;
- memory: total; available to new work, with how it was measured (macOS: the kernel's
  memory-status level, as `memory_pressure` reports it; Linux and Windows:
  `process.availableMemory()`), or not known with the reason, never the free pages in its place;
  free as the OS reports it, a detail; fleet RSS, and RSS by workspace;
- disk: free and total for each volume that holds a running workspace or the agent-farm
  directory, each volume once, with the running workspaces on it;
- each workspace: running or not, its live agents (for a builder, the architect recorded as its
  spawner: `spawnedByArchitect`, null when none is), and its repository (`origin`, with any
  credential removed), read without a network call;
- a stopped workspace is listed (path, name, stopped) so it can be started, and nothing of it is
  read (#2156): in JSON its `repository`, `repositoryReason`, `decisionsFile`, `openDecisions`,
  `openRequests` and `decisionsReason` are all null, and the text prints no repository or decisions line for it;
- each running workspace's Attention items (Spec 2045; Spec 2209): how many items under `## Open`
  in its decisions file (`dashboard.decisionsFile`, default `codev/state/pending-decisions.md`)
  wait on the owner, that is, have nothing written under their word line, whatever their kind,
  as the dashboard's Attention tab parses it, printed as `attention: N waiting`. It is the same
  count as the Attention tab's, the Tower page's and the VS Code Cockpit's. In JSON:
  `decisionsFile` (whether the file is there), `openDecisions` (the count) and `decisionsReason`
  (why either is null). Requests `main` is still answering are not waiting on the owner: they are
  counted beside it, `attention: N waiting, M responding`, only when there are any (#2295), and
  JSON gives a workspace's open requests as `openRequests: { waiting, responding }`, with a
  decisions file or without one. Items written outside `## Open` are not counted, and the line names
  them rather than saying 0 waiting (`attention: the file has 1 item outside ## Open, not shown here:
  main-1`); JSON gives their ids as `outsideOpen`, which the read between Towers does not carry
  (#2437). A workspace with no decisions file prints an attention line only
  while it has an open request; one whose file cannot be read prints the reason;
- the installed Codev version;
- each harness (claude, codex, opencode, gemini): installed, and signed in, from `codev doctor`'s
  checks; in JSON, `plan` is Claude's plan. Gemini (`agy`) is signed in by the last `agy usage`
  Tower ran, else by the Gemini consult lane's last recorded verdict, with its age; Tower runs no
  agy command to check it. Tower runs the checks off the request path at startup and at most every
  10 minutes, and says when each was last checked;
- the Machine Manager's state.

It reports numbers, not verdicts. A figure that cannot be read is shown with the reason (`null`
and a `reason` in JSON), never as zero.

**Reads, of this Tower or another of yours (Spec 2125; quota, Issue #2452).** Four reads, each a fixed set of fields
filled one by one from Tower's own records:

| Command | What it reads | Capability on the other Tower |
|---|---|---|
| `afx machine --tower <tower>` | The machine report's figures: Codev version, load and CPUs, memory and RSS by workspace, volumes, each workspace with its architects and builders (never shells), harnesses installed and signed in, the Machine Manager's state | `read` |
| `afx machine agents` | Each workspace's architects (name, state) and builders (id, issue, protocol, phase, the builder's own estimate when it has said one, the gate it waits at and since when, its spawner, its PR number). `--json` carries the figure as `estimate`, null when unset; the computed `progress` stays there for older Towers and is not printed. The builders waiting at a gate are listed first, under "Waiting at a gate". Next, under "Needs a person", come the agents at `needs-input`, with what each waits on: a recognised dialog's words, that Tower finds no input box in its terminal, or its kind. These words are written by the reader from identifiers. No screen text crosses, and `--json` adds them as `needsInput.words`. Then, under "Stuck" (shown only when an agent is: a Tower older than this sends none, so no section does not mean nothing is stuck there), the agents Tower lists as stuck, with the cause (one of `screen`, `asks`, `no-input-box`, `messages-held`, worded by the reader) and since when; `--json` carries each as `stuck: { cause, since }`, absent while the agent is not stuck and from a Tower older than this | `read` |
| `afx machine attention` | Each workspace's Attention items, with how many wait on the owner: id, title, the owner's word (empty while waiting), when it was asked, its kind, the recommended word (on a decision or operational item; else null) and its Impact line as plain text (null without one). The recommended word and the Impact line are printed under each item, and `--json` carries `kind`, `recommended` and `impact`; from a Tower older than these, they are absent and nothing is shown for them. Each item also says when Tower first saw it waiting, from its own record, never the item's stamp (`firstSeenAt`; null where it has none). Under each workspace come your recent answers on the Attention page that carry your own words, a word with a note or a note alone, newest first, at most 3 and none older than 7 days (`ownWords`: `id`, `question`, `word` or null, `words`, `answeredAt`); a word alone is not one, nor a question you asked an agent or an agent's answer. Nothing else of an item's body: no Context, links, questions or answers. Both local and peer reads carry active architect follow-ups separately from the waiting count (`workspaces[].followups[]`: `id`, `architect`, `title`, `owes`, `dueAt`, `openedAt`, `latestNewsAt`), never their posts. An older Tower can omit the list. On this Tower, without `--tower`, also the owner's open requests with their questions and answers, tracked ones marked so, the stuck terminals with why, each one's code, and each Decisions file's problems, one line each, such as items written outside `## Open` that are not shown (the read between Towers carries no file problems) | `read-decisions` |
| `afx machine quota` | Each harness's quota shares, as Tower's quota readers last found them: per harness its reader's state (`read`, `reading`, `stale`, `refused`, `changed`, `signed-out`, `unavailable`, `unreadable`, `off`) and `nextTryAt`; per account Tower holds a reading for, current first, its `accountKey`, `current`, `asOf`, and its groups and windows (`label`, `usedPercent`, `resetsAt`). The `accountKey` is 16 hex digits, the start of a SHA-256 of the provider's own account id (Claude's `accountUuid`, Codex's account id): the same on every machine signed in to that account, and naming none; null for Gemini, whose answer names no account. Never an account's address or plan, and never a reader's reason. Machine-wide (no `--workspace`) and always one answer. Asking lets a reading that is due start, within each reader's own spacing and back-off; it never waits on a provider, so asking often gives the same `asOf` back | `read` |

Never read, by any of them: terminal contents, transcripts, message bodies, file contents other
than an item's title, word, recommended word and Impact line, issue and plan titles, and any reason or error text Tower
wrote. Every value is bounded (a path to 1 024 bytes, a name to 256, a question to 1 000 code
points, an Impact line to 500), and a workspace whose path is longer is counted in `unlisted` instead of listed.

- Without `--tower` the reads are this Tower's own, from the same projection it answers a peer
  from: `afx machine agents` prints what another Tower would receive, and so does
  `afx machine attention`, apart from the codes, the owner's requests and the stuck terminals, which no
  other Tower is sent.
  `afx machine --json` is unchanged (the full report); `afx machine --workspace <name>` prints the
  narrowed machine read in the read's shape.
- `--tower <tower>` names one of your Towers as `afx peer show` takes it; this Tower's own name
  reads locally. The read travels as a query through Codev Cloud (`GET /api/peer/read`), is checked
  field by field on arrival, and is printed by the same renderer as the local command, under a line
  naming the Tower and when it was read. An answer with a field out of its bounds is refused whole,
  naming the field and never its value; a field the reader does not know is dropped.
- A read longer than one answer (64 KiB) arrives in pages, which the command follows and joins.
  Each page is one query and counts against the query limits (10 a minute from one Tower). When
  pages arrive more than a minute apart, the line naming the Tower gives each page's time. A page
  refused midway prints what arrived, says the read is incomplete and why, and exits 1;
  `--json` carries `remote.complete: false`. At most 10 pages are followed.
- `--json` prints the read's object, pages joined; a remote one adds
  `remote: { "tower", "readAt", "pages", "complete" }`.
- A read is never held. Offline, unreachable, rate limited, or busy (the other Tower could not
  build it within 4 seconds: "ask again in N seconds") all exit 1 with the reason. A missing
  capability names the command to run there: `On devvm: afx peer grant mbp --read`, or
  `On devvm: afx peer coordinator` when this Tower is the account's coordinator, which says why the
  role may not. A Tower older than
  reads: "its Codev is probably older than remote reads. Upgrade Codev on devvm." A Tower older than
  the quota read: "devvm does not know the quota read: its Codev is older than this Tower's. Upgrade
  Codev on devvm and restart its Tower, then ask again: afx machine quota --tower devvm"
- `--all-towers` (on `afx machine`, `afx machine agents`, `afx machine attention`, and
  `afx machine quota`; not combinable with `--tower`; Issue #2451) reads every Tower on the account
  in one call. It takes the
  account's Towers from the listing `afx peer list` uses (`GET /api/peer/towers`), reads this Tower
  locally and each other online Tower through Codev Cloud a few at a time, and gives every Tower an
  outcome: `read`, `not-connected` (a Tower listed offline on a current listing is reported without
  waiting out a timeout; a stale cached listing still queries it rather than assuming it is offline),
  `refused` (with its reason and the command the refusal names), or `failed` (with why). One Tower's
  refusal or failure never hides another's answer. Text prints one block per Tower, this Tower first,
  then by name; a Tower that was not read says so in one line with its remedy. `--json` prints one
  object, `{ generatedAt, towers: [{ tower, self, outcome, code, reason, remedy, read }] }` (typed
  as `AllTowersReadJson` in `@cluesmith/codev-types`), where `code` is the wire reason code
  (`no-grant`, `remote-off`, `rate-limited`, `tower-offline`, `no-answer`, `busy`, `no-such-agent`,
  `unsupported-version`, …) or local code (`incomplete`, `older-tower`, `tower-down`) — `null` with
  `outcome: "read"` or when no known code applies — `reason` and `remedy` are for a person, and
  `read` is what the single-Tower `--json` gives and is `null` unless `outcome` is `read`. `--workspace <name>` applies to each Tower's read
  (except `quota`, which takes none).
  It asks for nothing a single-Tower read does not: the same grants, the same limits, and the same
  record in `afx peer log`. Exits 0 whenever the listing could be read, whatever the per-Tower
  outcomes; exits 1 only when the listing itself could not (not connected to Codev Cloud, Tower
  down), with `{"error": …}` under `--json`.

The landing page's Machine view reads the same report for the Overview's machine line, and three
machine-scope reads beside it (the Overview draws its blocks from all four): `GET /api/machine/agents`
(every workspace with its architects and builders, as the workspace overview knows them, for the
Workspaces tab's tree), `GET /api/machine/decisions` (each running workspace's decisions file, with
the questions and answers Tower keeps, for the Attention tab's list), and `GET /api/machine/usage` (the machine's load and memory in use over the last
24 hours, for the Overview's Machine charts: Tower samples them every minute from its start and keeps
them in memory only, so a restart starts them again; each harness's quota, for the Overview's
Harnesses block; and each workspace's tokens and the owner's time in it, for the Overview's table).
None calls the forge. The usage read's figures are not in `GET /api/machine`, so `afx machine` does not
print them; `afx machine quota` prints the quota from the same readers (Issue #2452).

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

Tokens are read in the background, every 2 minutes from Tower's start, from the session records
Claude Code and Codex already write (Claude Code's transcripts under `~/.claude` or
`$CLAUDE_CONFIG_DIR`, Codex's rollouts under `~/.codex` or `$CODEX_HOME`): only the files written
in the last 24 hours, and of those only what was written since the last read, in 1 MB slices, at
most 5 seconds a pass (the next pass carries on). A session counts toward the workspace its
directory is in, a builder's worktree included, and otherwise toward "Not in a workspace". Gemini
keeps no records Codev can read, and OpenCode's are not read in this release.

The Overview and quota reads can start a refresh, as can quota watch under the limits above:
Claude's from Claude's usage endpoint with the sign-in Claude Code stores, and Gemini's from
`agy usage --json`, each at most once every 10 minutes; Codex's from its session records on the
machine, at most once a minute. Claude's endpoint and `agy usage` are not documented by their
makers. Tower never refreshes, writes or logs a sign-in, and runs `agy usage` only when agy is
known to be signed in. To turn the Claude and Gemini reads off, set `tower.quotaCalls` to `false`
in `~/.codev/config.json` (the machine config, never a project's or a synced framework's):

```json
{ "tower": { "quotaCalls": false } }
```

From the next read, without a restart, Tower reads no Claude credential, calls no endpoint and runs
no `agy usage`; those rows keep their sign-in and plan, and Codex's quota still shows. Any value but
`true` or `false` is an error naming the key.

**Answering Claude Code's account dialog** (Spec 2320). Off unless you turn it on. After the Claude
login on a machine changes, each running Claude Code may ask "This session belongs to another account"
and wait, in every terminal, for a person. To have Tower take "Continue, and don't ask again" for you,
list the accounts it may continue under in `~/.codev/config.json` (the machine config, never a project's
or a synced framework's):

```json
{
  "tower": {
    "claudeAccountDialog": {
      "choose": "Continue, and don't ask again",
      "accounts": ["robin@example.com"]
    }
  }
}
```

**What the choice does.** Claude Code 2.1.348 asks to confirm it on a second screen, "Continue this
session as …?", which says the conversation's history, the files Claude read included, is shared with
the account logged in, and that sessions started under the first account are not asked about again
while you are logged in as the second. "Go Back" is selected there; Tower takes "Continue". Codev has
not observed more than that: how long the choice holds, and which account the session then uses, are
only a reading of those words.

- `choose` takes those words and no others. Tower never takes "Exit Claude Code", "Change login" or
  "Copy to … and continue". `accounts` holds names as the dialog shows them after "Logged in as"; letter
  case does not matter. Anything else is an error naming the key, and Tower then answers nothing.
- Tower looks at every terminal every 10 seconds and reads the setting each time, so an edit needs no
  restart. It answers only when the account now logged in is listed, the dialog is line for line the one
  Codev knows, its mark is still on "Exit Claude Code", and nobody has used the terminal for 5 seconds. An
  `afx attach` in use keeps Tower away for up to 10 minutes after its last key. Tower moves the mark one
  choice at a time, reads the screen after each key, and presses Enter only when it has just read the mark
  on that choice. On the confirming screen its Enter brings up, Tower does the same: it moves the mark
  up to "Continue", reads it there, and only then presses Enter. It does so only when nothing else has
  been put into the terminal since its own Enter and the screen names the dialog's two accounts, word
  for word; anything else there, or a third screen after it, is left to you. A terminal found at the
  confirming screen, which Tower's own Enter did not bring up, is left to you too, and Tower's log says
  so.
- The list goes by the name the dialog shows. If one address is used both for a subscription and for a
  pay-per-use account, Tower cannot tell them apart: do not list it.
- In a terminal too narrow to show the whole choice on one line (a phone's), Tower makes the terminal
  168 columns wide for about a second, through the confirming screen, and then gives it its own width
  back. Someone watching sees the wide drawing wrapped meanwhile. This works from 41 columns; below that the dialog is left to you.
- Each dialog is answered once, its confirming screen included. One that comes back within 10 minutes is
  left to you, and after an answer that did not close the dialog (one left at the confirming screen
  included) Tower answers no other terminal until you change the setting, or remove it and put it back.
- A short notice on Tower's page says what came of it, and Tower's log has a line for each answer and for
  each dialog left, with the reason. The record of each answer, with the accounts, every key and the
  screens before and after, the confirming screen included, is `~/.agent-farm/logs/account-dialog-<terminal id>.log`, readable by you only
  and deleted with the other logs there.

Agents still cannot answer this dialog: `afx interrupt` and `afx send --interrupt` are refused at it as
before, and messages wait until it is gone.

**Reporting your time to Codev Cloud** (Issue #2113). Off unless you turn it on. Your time on the
Overview covers this Tower's last 24 hours. To keep one figure per workspace across your Towers and
across weeks, Tower can send Codev Cloud its counts: set `tower.reportTime` to `true` in
`~/.codev/config.json`, on each Tower whose time should count:

```json
{ "tower": { "reportTime": true, "reportTimeExclude": ["side-project"] } }
```

What is sent: for each 6-minute block that has closed, each workspace's count of inputs, by the
workspace's address name (its directory name, or the name given with `afx workspace name`), and the
count for input in no workspace. Counts only, never minutes, keystrokes or paths; blocks with no
input stay on this machine. Codev Cloud adds up the counts from all your Towers and works out the
minutes once, by the same rule as the Overview. A workspace named in `tower.reportTimeExclude`, by
its address name or its directory name, is never sent, including a change to a block that was sent
before you listed it. A workspace with no address name (two running workspaces share a directory
name) is held until you give it one. Nothing is sent while the setting is off or while this Tower is
not connected to Codev Cloud (`afx tower connect`). A send that fails is retried: unsent counts are
kept for 30 days, then dropped. A listed workspace's counts are not kept for sending: they are
dropped after 25 hours, as every count is while reporting is off.

Tower reads the setting at each send, without a restart, and sends after each block boundary. When
you turn it on, the first send carries what the record then holds, up to the last 25 hours. When you
take a name off the list, only what the record then holds for it is sent, up to the last 25
hours, never the period it was listed. While reporting is on, the note under Your time on the
Overview and `afx tower status` say so, with when Tower last sent and how many blocks are still
owed, and why it is not sending when it is not: when Codev Cloud says your account's store is full,
for one, they say so and when Tower tries again. Any value of
`tower.reportTime` but `true` or `false`, or a `tower.reportTimeExclude` that is not a list of
names, is an error naming the key.

What this Tower has sent stays in your Codev Cloud account until you delete it there.

---

### afx manager

The Machine Manager: this machine's own agent (Spec 2041).

```bash
afx manager status [--json]
afx manager attach
afx manager start [--new-conversation]
afx manager stop
afx manager restart [--new-conversation]
```

Each takes `-p, --port <port>`.

**Description:**

One Machine Manager per Tower, in no workspace. It sets up and tears down workspaces, watches what
they share (disk, load, memory), keeps Codev and the harnesses fit, and answers for the machine.
It passes work in a workspace's subject (research, analysis, design) to that workspace's main
architect rather than doing it itself. It never approves a gate, and it asks the person before
removing a directory, stopping Tower or upgrading Codev. Its role prompt is
`roles/machine-manager.md` (an override at `~/.codev/roles/machine-manager.md`).

- It runs in `~/.agent-farm/site-manager/`, its own directory, on the command in
  `shell.machineManager` of `~/.codev/config.json`, else `shell.architect`, else the default.
  On every launch Tower writes its role there, which opens with what Codev is, and the
  package's `afx` and `codev` skills (`.claude/skills/`, `.codex/skills/`). A skill missing
  from the package fails the launch with the reason.
- Tower starts it when Tower starts, unless `machineManager.enabled` is `false`; Tower restarts it
  when it exits, and reconnects it, conversation and all, after a Tower restart.
- Tower tells it of every change on the Attention tab of every running workspace (Spec 2296): an
  item filed, edited, ruled or closed, a question asked or answered, a request sent, answered or
  ended, a decisions file that cannot be read, and a workspace looked at for the first time ("12
  open, 3 wait on the person"). Tower compares each running workspace's list every 5 seconds, with
  no page open. The changes go as one inbox message from `af-attention`, headed
  `### [TOWER, changes on the Attention page → manager | <time>] ###`, whose first line begins
  `ATTENTION:`. It names each item with its code (below) and what happened to it, says how many items
  wait on the owner, and quotes the owner's notification rules: `notification-rules.md` in its
  directory, which it writes in the owner's words. A message is written only for a change that
  needs the Machine Manager's judgement (Issue #2448): an item filed that waits on the owner, a
  ruling in the owner's own words, an answer to a request the owner tracks, or a terminal still
  stuck two minutes after Tower found it. The rest ride along, told in the next such message as they
  are by then; each line begins with the word for its kind, `WAITING`, `WORDS`, `ANSWERED` or
  `STUCK`, or `ALSO` for one riding along. While that
  message waits for a clear prompt, Tower replaces it with one that also names what changed since,
  so one waits at a time, and withdraws it if nothing in it wakes the Machine Manager any more;
  messages are at least a minute apart. A change counts as told once its message is delivered;
  none is lost while the Machine Manager is stopped or busy, or while Tower is down.
- `machineManager.attentionChanges: false` in `~/.codev/config.json` turns those messages off, and
  nothing is compared; turned on again, the first comparison tells what differs. They follow the
  Machine Manager's state, not `machineManager.enabled`: one started by hand is told.
- An item's **code** is the first 8 hex digits of a SHA-256 over the workspace's path and the
  item's id: one word to any shell, the same in every message, after a rename and after a restart.
  `afx machine attention` prints it in brackets beside each item and request.
- Before Codev 4.0.1 these settings were `siteManager.*`, `shell.siteManager` and
  `shell.siteManagerHarness`. The old names are not read: Tower refuses to start while
  `~/.codev/config.json` has one, naming it and its new name, and `codev doctor` reports it. A role
  override still named `~/.codev/roles/site-manager.md` is reported and not read.
- Its address is `manager`: `afx send manager "…"` from any agent on the Tower. It writes to
  others with a workspace-qualified address (`<workspace>:architect`). In its terminal,
  `afx whoami` reports type `machine-manager`.

| Command | Does |
|---|---|
| `status` | Its state: `starting`, `running`, `not-ready`, `stopped`, `off` or `failed`, with the reason and since when |
| `attach` | Attaches this terminal to its terminal; `Ctrl-\` detaches and it keeps running |
| `start` | Starts it, for this Tower session, even when the config turns it off |
| `stop` | Stops it until it is started again or Tower next starts |
| `restart` | Stops it and starts it again |

Start, stop and restart are idempotent and never leave two Machine Managers. `not-ready` means its
harness waits at a prompt on its screen (a fresh directory's folder-trust question, a sign-in):
`afx manager attach` and answer it.

A start resumes the conversation in its record, and the record follows the conversation it is in
(a `/clear` moves it; Issue #2252). If another process holds that conversation, the start waits up
to 10 s for it to let go, then fails, naming the process and keeping the conversation: end that
process and start again, or start with `--new-conversation`, which records a new conversation in
its place (the one before stays on disk and is not resumed). A start that cannot read the process
table in that time fails the same way, keeping the conversation, rather than resume it blind.

---

### afx notify

Notify the owner, on the Tower pages they have open (Spec 2296).

```bash
afx notify [--item <code>] [--json] "<text>"
afx notify [--item <code>] [--json] --file <path>
afx notify --status [--json]
```

**Description:**

The Machine Manager runs it when a change it was told of matches a rule the owner gave it, and the
owner may run it from a plain shell. It is refused in an architect's or a builder's terminal: what
the owner must see goes on the Attention page, and the Machine Manager is told of it.

| Option | Does |
|---|---|
| `--item <code>` | The Attention item or request it is about, by its code; pressing the notification opens it. A code no open item has is refused, naming any workspace whose decisions file cannot be read; one two open items share is refused, naming both |
| `--file <path>` | Reads the text from a file, so it never passes through a shell |
| `--status` | The browsers with notifications on, the last notifications and what became of each, and how many more may be sent |
| `--json` | Prints Tower's answer as one JSON object; a refusal as `{ "error", "code", "retryAt" }` |

- **Where it shows.** As the browser's own notification from the machine's landing page, open in
  a tab, in each browser the owner turned on: the landing page's Attention tab, "Turn on
  notifications in this browser". It shows once in each browser, from one of its tabs, also from a
  tab behind others. Pressing it brings that tab forward with the item open on the Attention tab.
  It does not reach a phone, whose browser stops a page it is not showing. A workspace dashboard
  and the Codev IDE show none.
- **When no page is open**, it waits, for up to 24 hours, and shows once when a page opens. A
  browser that cannot notify, or has them off, shows what waited inside the page, at its corner.
- **What it prints.** `Shown on: <browser>, …`, with `(in the page only)` after a browser that
  showed it only inside the page; or that it waits, and when no browser has notifications on,
  where to turn them on. Exit 0 once Tower has recorded it, shown or waiting: a waiting one need
  not be sent again. When Tower took the request and did not answer, it says the notification may
  or may not have been sent, and `--status` lists it if it was.
- **Refusals** exit 1 with the reason: no text and no item, a text over 300 characters once put on
  one line, words given without quotes, an item that is no longer open, and the limit: 10 in any 10
  minutes and 100 in any 24 hours, kept across a Tower restart. The refusal says when the next may
  be sent. A refused notification is not recorded.
- **The record.** Tower keeps each notification for 30 days: who sent it, the item, the words, and
  what each browser did with it (given, shown, failed, pressed, closed). `--status` prints it.
  Tower's log names the sender and the item, never the words.
- **When the Machine Manager is not listening.** With a change untold for 15 minutes, and a rule
  written or the rules unreadable, Tower sends one notification of its own: "The Machine Manager is
  not listening, so you are not being notified of changes. Open this page to see why." Not again
  until a message has been delivered to the Machine Manager.

---

### afx cleanup

Remove a finished builder's worktree and local branch, for every protocol, or keep them and say why.

```bash
afx cleanup -p <id> | -i <issue> | -t <task> [options]
```

**Options:**
- `-p, --project <id>` - Builder ID (plain number, no leading zeros), or a worktree directory under `.builders/` that has no registry row
- `-i, --issue <id>` - The bugfix builder for an issue (number or tracker key)
- `-t, --task <id>` - A task builder (e.g. `task-bEPd`)
- `-f, --force` - Waive the merged-PR requirement only
- `--keep-worktree` - Stop the builder's session and remove its registry row, leaving the worktree and branches as they are
- `--keep-ignored` - No longer needed: the keep list is always copied out. Prints a notice and changes nothing else

`-p`, `-i` and `-t` are mutually exclusive. Run from the main workspace root: cleanup refuses when its own working directory is inside the target worktree.

**The rule (Spec 1448):** cleanup removes the worktree and local branch only when all four parts hold.

1. **The PR is merged.** It is found through the forge by exact head branch. No PR, an open PR, a PR closed without merging, or a PR whose state cannot be read (the forge unreachable or unauthenticated) keeps the worktree.
2. **Nothing would be lost.** These are `codev check worktree`'s own data checks, run by the same code and never skipped (`check.skip` does not apply): no uncommitted work apart from spawn's files, every commit on the remote, no keep-list symlink, no nested repository under a keep-list path, and nothing cleanup would copy that cannot be read. A nested repository (a clone in `tmp/`, say) can hold unpushed work and is never copied: push what is in it, move it out of the worktree or delete it, then run cleanup again. A repository with no `origin` remote cannot show that its commits are saved, so the worktree is kept. An initialized submodule is kept too, since git refuses to remove it without `--force` (remove it by hand after checking).
3. **Nothing uses the worktree.** No process runs from it (its working directory is the worktree or inside it) or names its path on the command line; an `afx dev` server is named as one. The builder's own session and orphaned shellpers in the worktree do not count: cleanup stops those itself. No `cleanup.integrationPaths` entry resolves into it. If the process table cannot be read within 15 seconds, the part fails and the worktree is kept. On Windows the working directory is known only for Codev's own terminals; the command line is checked for every process.
4. **No hold is set.** A hold from `afx hold`, or any other git worktree lock, keeps it.

When any part fails, cleanup prints every reason and exits 1. The session, registry row, worktree, branches, porch state and held messages are left exactly as they were:

```
Kept .builders/air-2071 (builder-air-2071). Nothing was changed.
  - PR not merged: #2079 is OPEN
  - 3 uncommitted files: src/a.ts, src/b.ts, notes.md
  - process 4121 running from it: node dist/server.js
  - hold set by architect:streamdeck at 2026-12-04T18:00:00Z: Elgato sideload target
```

`--force` waives part 1 and nothing else, and skips the PR lookup, so it also works when the forge is unreachable. It never waives lost work, a running process, an integration path or a hold.

**Removal**, when all four hold: cleanup stops the builder's own session, then checks the hold, processes, uncommitted files and branch tip again. Anything that changed keeps the worktree (exit 1; the session is already stopped, nothing else is changed). Then it copies the keep-list files and spawn's regular files to the kept folder, deletes spawn's files, runs `git worktree remove` **without `--force`** (on Windows, the link-safe directory removal), deletes the local branch only at the tip it judged, verifies both are gone, and only then removes the registry row:

```
Removed .builders/air-2071: worktree removed, local branch deleted, remote branch kept; kept 1 keep-list file and 5 spawn files in ~/.agent-farm/kept/my-project/air-2071
```

**The remote branch is never deleted**, for any builder type or flag. Deleting it is left to the forge's own setting (for example GitHub's "automatically delete head branches") or to a person.

**The kept folder** is `~/.agent-farm/kept/<workspace-name>/<worktree-dir>/`, named for the worktree's directory under `.builders/` (`air-2071`), so a registered builder and a worktree later cleaned with no row meet the same folder. It receives the keep list (ignored files matching `cleanup.keepIgnored`, default `codev/projects/**`, `codev/state/**`, `.builder-*`, `tmp/**`, `scratch/**`) and spawn's regular files (`.builder-prompt.txt`, `.builder-role.md`, …), which record what the builder was told. Dependency and build output (`node_modules`, `dist`, `build`, `target`, virtualenvs and the like) is never copied, whatever the list says; nor is any symlink or nested repository. Each copy is checked by SHA-256, and a failed copy stops cleanup with nothing removed. A record beside the folder (`<builder-id>.kept.json`) names the worktree and branch tip it came from, so a re-run copies into its own earlier folder again. A kept folder from anything else is a reason to keep: `kept folder already exists: <path> (not from this worktree)`.

**Selecting the target.** `-p`, `-i` and `-t` look up the registry row first. Failing that, they look for a registered git worktree under `.builders/` whose directory name is the argument, or the one directory matching `<protocol>-<id>[-<slug>]` (more than one match refuses and lists them). A worktree found that way is a **left-behind** worktree: the same rule applies, and there is no row to remove. A directory git does not list as a worktree is refused and never deleted. The branch judged is the one git reports checked out in the worktree, never the row's.

**Resuming.** When the worktree is already gone (removed earlier, or by hand), cleanup prunes, judges any remaining local branch by its tip (part 1, waived by `--force`, and "every commit on the remote"), deletes it if that holds, and then removes the row. A lock git still lists for a missing directory is still a hold.

**`--keep-worktree`** evaluates nothing: it stops the session, dismisses held messages, removes the registry row and cleans porch artifacts. The worktree becomes left-behind and stays reachable with `-p`. Its main use is a held worktree whose builder is finished. `--force` has no effect with it. A `shell` builder (no worktree) is stopped and its row removed, as before.

**Exit codes**, as `codev check` uses them:
- `0` - done: removed and verified, a shell builder, `--keep-worktree`, or a finished resume
- `1` - kept by the rule, each reason printed
- `2` - the command failed: bad arguments, an unresolvable target, a refused working directory, invalid configuration, or a removal step that failed after action began. What remains is printed and the registry row stays, so a re-run resumes

**Configuration** (`.codev/config.json` or `.codev/config.local.json`):

| Key | Meaning |
|-----|---------|
| `cleanup.keepIgnored` | Ignored-file globs to copy out before removal (replaces the default list above) |
| `cleanup.integrationPaths` | Machine paths, absolute or starting with `~/`, that may point into a builder worktree. Each is resolved through every symlink; one that resolves into the worktree (or a dangling link whose target text points into it) keeps it. A path that does not exist is not a reason; any other read error keeps the worktree. An invalid value names the key and the file that set it |

```json
{ "cleanup": { "integrationPaths": ["~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.cluesmith.codev.sdPlugin"] } }
```

**Examples:**

```bash
# Remove a finished builder (kept, with reasons, otherwise)
afx cleanup -p 42

# An abandoned lane: no merged PR needed; uncommitted work, processes and holds still keep it
afx cleanup -p 42 --force

# Deregister a finished builder but keep its worktree (a held one, for instance)
afx cleanup -p 42 --keep-worktree
```

---

### afx hold

Record that a builder worktree is in use, so `afx cleanup` keeps it.

```bash
afx hold <target> --reason "<text>"
```

**Options:**
- `--reason <text>` - Required: why the worktree is in use. 1 to 200 characters, one line, no control characters

**Description:**

Set a hold the moment a worktree becomes load-bearing (a sideload or symlink target, a running service, a bisect), even after its lane is finished. `<target>` resolves exactly as `afx cleanup -p` does, including left-behind worktrees with no registry row; a builder with no worktree is refused. A worktree takes one hold: a second refuses and names the first. To change the reason, unhold and hold again.

A hold is a **git worktree lock**. Its reason is one line of JSON, recording who set it and when:

```json
{"codevHold":1,"by":"architect:streamdeck","at":"2026-12-04T18:00:00Z","reason":"Elgato sideload target"}
```

The record lives in git's own administrative directory, so nothing done inside the worktree (`git clean`, `git stash -u`) removes it, `git worktree list` shows the worktree `locked`, and git itself refuses `git worktree remove --force` on it. A lock set any other way (plain `git worktree lock`) is a **foreign hold**: it keeps the worktree the same way and shows as `locked outside Codev: <reason>`. Git 2.31 or later is needed: older versions do not list locks, and `afx hold` fails rather than set a hold it cannot read back.

Holds belong to architects and the human. The setter is `architect:<name>` (the name `afx whoami` resolves) or `human` when no agent identity resolves. A builder or the Machine Manager is refused.

`afx status` lists every held worktree under `.builders/`, with or without a registry row, and the owner filters never hide it:

```
Holds:
  .builders/pir-1463  by architect:streamdeck  since 2026-12-04 18:00Z  Elgato sideload target
  .builders/air-1709  locked outside Codev: kept for bisect
```

No `Holds:` section means no holds; a list that cannot be read prints `Holds: could not be read: <why>`. `afx status --json` carries `holds: [{ worktree, builderId, by, at, reason, foreign }]` (`null` when unreadable) and `holdsError`.

**Exit codes:** `0` held; `1` refused (already held, or a caller who may not hold); `2` failed (an invalid reason, an unresolvable target, a git failure).

---

### afx unhold

Lift a hold.

```bash
afx unhold <target> [--a-human-explicitly-approved-this]
```

**Options:**
- `--a-human-explicitly-approved-this` - Lift a hold someone else set, or a lock set outside Codev, on a human's explicit decision

**Description:**

Only the hold's setter lifts it (the caller's `architect:<name>` or `human` must equal the hold's `by`). Anyone else, and anyone lifting a foreign hold, is refused with the setter named, unless the flag is given. Builders and the Machine Manager are refused. The target resolves as for `afx hold`; a lock git still lists for a worktree whose directory is gone can be lifted.

**Exit codes:** `0` lifted; `1` refused (nothing to lift, not the setter); `2` failed.

---

### afx send

Send instructions to a running builder.

```bash
afx send [builder] [message] [options]
```

**Arguments:**
- `builder` - The recipient's address. Find one with `afx workspace list`. Can be:
  - A builder ID: `spir-42` (a bare `42` also resolves when exactly one builder ID ends in it)
  - `architect` — from a builder, its spawning architect; from any other sender, the architect named `main` if present, else the first registered architect
  - `architect:<name>` — a named architect in the sender's own workspace (e.g., `architect:ob-refine`). From a builder, only allowed when `<name>` is the builder's spawning architect; anything else is rejected by the spoofing check.
  - `<workspace>:architect` — the **front door** of another workspace on this Tower: its `main` architect, else the first registered (e.g., `marketmaker:architect`). Open to every sender, builders included.
  - `<workspace>:architect:<name>` — a named architect in another workspace (e.g., `codev-cloud:architect:tunnel`). Architects and humans may name any architect on the Tower. A builder is refused, and the error names the workspace's front door to use instead; the one thing a builder may write in this form is its own workspace's name in front of its own spawning architect. An unknown name fails, listing the workspace's architects and its front door; nothing is rerouted.
  - `<workspace>:<builder-id>` — a builder in another workspace (e.g., `codev-public:spir-42`)
  - `afx://<tower>/<address>` — an agent on another of your own Towers, through Codev Cloud (e.g., `afx://devvm/codev:architect:local`; Spec 1967). `<address>` is any of the `<workspace>:` forms above but a shell, and a builder may not name an architect there, only the front door. `<tower>` is that Tower's name in Codev Cloud, as `afx peer list` prints it; `afx://<this Tower's own name>/…` is a local address. An address that names another owner (`afx://<owner>@<tower>/…`) is refused: messaging another owner's Tower is not available in this version.

  - `afx://<tower>/manager` — the Machine Manager on another of your Towers (Issue #2105), under a `manager` grant there. From an architect or the Machine Manager: a builder is refused (`builder-rule`), and asks its architect to send it. The Machine Manager writes to architects (`afx://<tower>/<workspace>:architect[:<name>]`) and Machine Managers on other Towers, never to a builder there (refused with the address, naming that workspace's front door).

  `<workspace>` is the workspace's address name: its directory name, or the name set with `afx workspace name`.

  `<workspace>:architect:<name>` needs a Tower of this version. Against a Tower started before the upgrade the send fails saying so: restart Tower with `afx tower stop && afx tower start`.
- `message` - Message to send

**Options:**
- `--all` - Send to all builders
- `--file <path>` - Include file content in message
- `--interrupt` - Send Ctrl+C first (Esc at a permission prompt or a question). Refused, with nothing sent, when Tower sees no input box on the recipient's screen (see **Interrupting with a message** below)
- `--force` - With `--interrupt`, for an app whose screen Tower cannot read: write without looking. It overrides nothing on Claude Code, codex or agy
- `--raw` - Skip structured message formatting
- `--no-enter` - Do not send Enter after message
- `--delay <seconds>` - Deliver after N seconds instead of immediately (Spec 1307)
- `--message-file <path>` - Read the message body from a file. It never passes through a shell, so quotes, `$` and newlines arrive as written; only the single line ending that terminates the file is dropped. Distinct from `--file`, which appends a file to the message; the two combine, and the 48 KB limit applies to the result.
- `--exit-code` - Exit by outcome (see **Exit codes** below). Without it, exit codes are unchanged.
- `--retry <n>` - Up to N retries in total, only when the request provably never reached Tower (connection refused, Tower not running). Backs off 1s, 2s, 4s, then 8s, and says on stderr what happened.
- `--json` - Print one JSON object on stdout and nothing else there: the outcome, its reason code, the message id and the recipient (with `--all`, one entry per builder). The exit is as without it. See **JSON output** below.

**Delayed delivery (`--delay`):**

Tower holds the message and delivers it after the stated delay, so the sending process is
free to exit in the meantime. That is the point: a session can schedule a message to
*itself* for after something that destroys it — which is what `/arch-save` uses to send
the re-init line after a `/clear`.

- **Authorised at request time, delivered later.** Target resolution and the
  builder-spoofing check run when the command is issued, exactly as for an immediate send.
  A delayed send cannot defer a check past the conditions that would fail it.
- **Bounds:** a whole number of seconds, 1–3600. Rejected at the CLI *and* server
  boundaries, because a bad value silently changes *when* (or whether) the message arrives
  rather than failing loudly.
- **Persisted and durable (Spec 1313).** The message is written to Tower's durable inbox at
  request time with a due time (`not_before`), so a pending delayed send now **survives a Tower
  restart** — the render gate still guarantees it only ever lands on a clean, verified-empty
  prompt when it comes due. This reverses Spec 1307's original drop-on-restart behaviour (the
  gate now provides the protection that behaviour wanted). A pre-due delayed send is listable —
  and cancellable — via `afx inbox` (its row shows a due-time countdown).
- **Ordering:** a delayed message never overtakes one already queued for that session — its
  durable row is created at request time, so it sorts after anything already waiting, and the
  inbox delivers the oldest *eligible* row first. A pre-due delayed message does **not** block
  a later message that is already due (delivery is by eligibility, then oldest-first), and
  concurrent deliveries to one agent do not interleave. Request order across *differing* delays
  is **not** preserved — `--delay 30` followed by `--delay 5` delivers the 5-second one first,
  because that is what `--delay` means.
- **Reporting:** the CLI says "scheduled", not "sent", and returns the message id of the
  persisted row. A message Tower is holding for later has not been delivered yet, and saying
  otherwise costs someone a debugging session.
- **Not combinable with the API's `escape` option** — an ESC bypasses buffering precisely
  so that it interrupts the *current* turn, which a delay contradicts. Refused rather than
  silently dropping one of the two. (`afx send` has no `--escape` flag; use `afx interrupt`.)
- `--interrupt` **is** combinable: its key is deferred *with* the message rather than
  firing immediately.

```bash
# Deliver in 15 seconds; this shell can exit immediately
afx send architect:main --delay 15 --raw 'You are architect main in this workspace. Use your arch-init skill with the name main: read codev/state/main.md and follow it.'
```

**Description:**

Sends text to a builder's terminal. Useful for:
- Providing guidance when builder is blocked
- Interrupting long-running processes
- Sending instructions or context
- Communicating across workspaces (e.g., notifying another project's architect)

**Outcome (Spec 1313 — inbox-first delivery):**

`afx send` reports the real first outcome instead of an unconditional "delivered":

- **delivered** — the message was written to the recipient's prompt after a clean render-gate pass (an empty, render-verified prompt).
- **held** — the prompt was not clear, so the message is persisted in Tower's durable inbox and **delivers automatically** the moment the recipient's prompt is clean (after a submit, on output quiescence, or a poll backstop). The response carries a **why-held reason** and a message id:
  - `busy` — the prompt is occupied. `afx inbox` qualifies it with the gate's own detail:
    `busy:user-text` (a draft, or a menu open on the prompt), `busy:tower-frame` (the line
    starts with a message Tower itself delivered to that agent, left there unsubmitted or put back
    by the app: no person typed it, it does not clear by itself, and Tower sends no key there; a
    person submits or clears it), `busy:recent-input` (the
    terminal received input within the last fraction of a second — a keystroke, a click, or an
    ungated `--interrupt`/`--escape` write — so the composer may be changing under the gate; it
    clears by itself a moment after the input stops), `busy:composer-redraw` (the composer is
    empty but its rendered region moved a moment ago — a turn-end redraw, a rotating
    placeholder, a resize; also self-clearing, about a quarter second after it stops moving), or
    `busy:no-region-end` / `busy:no-composer-marker` (the classifier could not verify the
    composer at all — the one hold class that does NOT clear on its own). When one lasts, every
    place that shows the hold says that Tower has found no input box in that terminal for a while,
    and to look at it before pressing any key there. It may be a panel or dialog open in the app (a
    task list, a model picker, a help overlay): read what it asks and answer or close it as it says,
    and delivery resumes by itself. On some dialogs one key ends the session, so Tower names a
    dialog's keys only when it has recognised the dialog. It may also be an app whose look has
    changed, or one that has exited. Tower cannot tell these apart, and sends no key;
  - `no-profile` — the target app has no render-gate classifier profile (only `claude`, `codex`, and `agy` are modeled),
    or Tower cannot tell which app it is: an agent started through a wrapper script is identified by the
    harness its config names (`shell.architectHarness`, `shell.builderHarness`, `shell.machineManagerHarness`).
    Messages already held this way deliver once the setting is added, with no restart; `codev doctor`
    reports a configured command it cannot identify;
  - `no-live-pty` — the recipient agent has no live terminal right now (it delivers when the agent respawns — rows address agents, not PTYs).
- **refused (`STOPPED_IMPORTED`)** — the recipient is a builder that came by `afx workspace import` into a workspace that is still a copy, and it has no live terminal. Its original may still be running on the source Tower, so the send exits 1 instead of holding, naming where the builder came from and the command that resumes it here (`afx spawn <issue> --resume`). After `afx workspace cutover`, and for builders that did not come by import, messages are held as above.

**A recipient that is simply TALKING does not hold messages** (Issue #1664). claude and codex accept
input during a turn and queue it for the next one, so a message written onto their empty composer
mid-turn is safe and lands as one message when the turn ends — the gate waits only on the
*composer*, never on the spinner or the streaming transcript above it. Before that, messages queued
behind whole turns: measured over 24 h, 227 deliveries waited more than 2 s, averaging 54 s and
peaking at 561 s.

A held message is **never force-injected** onto a busy line: a message body is only ever written to a verified-empty prompt, so it cannot fuse with a draft the gate can see, and held rows survive Tower restart/shutdown (no shutdown force-flush). Two signals make a draft visible (Issue #1473) — the composer classifier reads it off the rendered screen, and every write that reaches the PTY **through Tower** (browser and VS Code keystrokes, the terminal input API, an ungated `--interrupt`/`--escape`) is observed there — whatever survives the terminal-reply filter bumps an input counter the gate folds into its change token, so even a keystroke the app has not echoed yet holds the message, while a chunk that is nothing but a DA/DSR/CPR answer moves nothing. **`afx attach` is the one exception:** it pipes your keystrokes straight to the shellper socket, never through Tower's `PtySession.write()`, so they move no counter — a draft typed under `afx attach` is seen only once the app has echoed it and the classifier can read it off the screen. See held messages with `afx inbox`, read one (including its body) with `afx inbox show <id>`, and clear one with `afx inbox dismiss <id>`. `--interrupt` is the explicit, deliberate bypass: it interrupts the agent and writes without waiting for an empty prompt, but only onto an input box (**Interrupting with a message**, below).

**Interrupting with a message (`--interrupt`, Issue #2300):** a key that stops the agent, then the message and
its Enter. They do not wait for an idle prompt, but Tower looks at the recipient's screen before the key and
again before the message, so neither goes into an open panel or dialog.

| What Tower sees | What is sent |
|---|---|
| An input box, idle, holding a draft or in the middle of a turn | Ctrl+C, then the message |
| A permission prompt or a question that Claude Code has reported to Tower | Esc, which declines it (one Ctrl+C does not), then the message once the input box is back and empty |
| An open panel or menu, or another screen with no input box | Nothing. The command fails (`NO_INPUT_BOX`) and says so |
| A dialog or first-run screen only a person answers | Nothing. The command fails (`DIALOG_SHOWING`) and says what the screen is |
| An app Tower has no render-gate profile for (not Claude Code, codex or agy) | Nothing, unless you add `--force`: then Ctrl+C and the message, to whatever is on that screen, a dialog included |

When the key has gone and no input box shows within a second (a dialog appeared, or someone typed), or the box
still holds text after the key (after Claude Code's Esc, or after the Ctrl+C on codex or agy, whose box Tower reads
after it; codex's Ctrl+C can leave text on its line: Issue #2427), the message is **held** in the inbox like any other, goes by the ordinary gate once the box is back and
empty, and the command says which key went and why the message did not (with `--json`, on stderr). Its Enter would
otherwise submit that text with it. `--force` does not change this: it writes without looking only to an app Tower
has no profile for.
With `--delay` the same key is sent when the message is due, or none where the table says nothing is sent, and the
message waits for the gate.

**How a body is typed (Issue #1567):** a frame under 4 lines and at most 256 bytes is one write plus
Enter, as always, except to codex, which takes every frame as a paste (Issue #2427: codex turns an
Enter that comes within 120 ms of fast plain typing into a newline, so a short frame stayed on its
input line, unsubmitted). That includes a `--raw` slash command; a `--raw` frame that holds a control
byte, such as an Esc, is still typed as keys, since a paste would make it text. Anything longer is written as **one explicit bracketed paste** (`ESC[200~ … ESC[201~`,
in ≤512-byte pieces 5 ms apart) with the Enter as a separate write after a short settle. This is the fix
for the delivery-side head loss where a >1 KB single write was split by the PTY input queue and the
recipient's paste heuristic discarded the first chunk (only the tail arrived, with `delivered` at the
sender). While it sits in the composer, claude shows the paste as `[Pasted text #N +M lines]` and codex
as `[Pasted Content N chars]`; the echo verification behind the `(unverified — …)` suffix accepts a new
placard as well as the header, so a correct long delivery is reported verified. After the Enter,
Tower also checks that the message LEFT the input line (Issue #2427): one still there is reported
`(unverified — not seen to leave its input line after Enter)`, cause `not-submitted`, and is never
sent again. agy keeps the older line-by-line shape (also chunked) because its paste handling has not
been measured.

**To another of your Towers (Spec 1967):** remote messaging must be on at both Towers
(`afx peer on`), and the receiving Tower must grant this one for the recipient (`afx peer grant`).
The sending Tower makes one relay call at a time for each peer, so its messages to one recipient
arrive in the order they were sent. The reply is one of:

- **delivered** — as above, on the other Tower.
- **held on `<tower>`** — accepted there and held, as above (`busy`, `no-profile`, `no-live-pty`), or `held-for-release` when its grant there holds messages for a human. `no-live-pty` covers a recipient whose workspace is not running there, as after a reboot: a `<tower> says:` line says so, and the message is delivered when that agent is running again. A Machine Manager there that is starting, stopped or not signed in holds it the same way, and the line says why.
- **held on this Tower** — that Tower is offline (`tower-offline`), Codev Cloud is unreachable, or the cloud is limiting calls. The message waits here, is sent once it can be, in order, and is accepted there exactly once, within 30 days of sending; after that it is shown as expired. `afx inbox` lists it under Waiting for a peer, and `afx inbox dismiss <id>` stops it. It is never typed into a terminal here and never escalates. Do not resend it. If that Tower then refuses it, or it expires, the agent that sent it gets a message saying so, from `af-mailbox`: which message, why, and that it was not delivered (its workspace's front door does, if that agent is gone).
- **refused** — with the reason, exiting 1, and nothing is left on the other Tower: remote messaging off on this Tower (nothing leaves the machine) or off there, no grant there (naming the command to run there), no such agent on record there (for its Machine Manager: it runs none, or it is off there), a Tower too old to carry the Machine Manager's address (`peer-too-old`, refused by `peer`: update Codev there; nothing was delivered, and nothing is rerouted), a Tower not on your account, a shell, a body over 48 KB, 50 messages already waiting here for that Tower, a Tower that does not speak the protocol, or a cloud with no relay.

`--raw`, `--interrupt`, `--no-enter` and `--delay` are refused for a recipient on another Tower.
Control characters in a remote body never reach a terminal: the receiving Tower normalises the
body before it stores it.

**Exit codes (`--exit-code`, Issue #1950):** opt-in, in the manner of `git diff --exit-code`.

| Exit | Outcome |
|------|---------|
| 0 | delivered, or scheduled by `--delay` |
| 1 | failed or refused |
| 3 | held |
| 4 | delivered but unverified — the header was not seen on the terminal, input raced the write, the write was not serialized, or the message was not seen to leave the input line after its Enter. Recorded as delivered and never re-sent. |

With `--all`, the exit is the worst outcome across recipients (failed, then unverified, then held), and 1 when there are no builders to reach. **Without the flag a held message exits 0**, exactly as before: callers chain `afx send … && …`, and a held message is persisted and will deliver — read as a failure, it gets sent again and arrives twice. For the same reason `--retry` never resends after `held`, a refusal, or a timeout on a request that was sent: the inbox may already hold it.

**Examples:**

```bash
# Send message to builder in current workspace
afx send spir-42 "Focus on the auth module first"

# Send to architect in current workspace
afx send architect "PR #42 has been merged"

# Inter-architect messaging (Spec 755 / 823): from main to a sibling architect.
# Sibling architects are added via `afx workspace add-architect --name <name>`
# (e.g., `afx workspace add-architect --name ob-refine`). The `architect:<name>`
# address grammar lets architects message each other directly. Builders are
# constrained to their spawning architect by the spoofing check.
afx send architect:ob-refine "PR-iter-2 feedback ready"

# Send to another workspace's front door (its main architect)
afx send marketmaker:architect "R4 report updated with cost analysis"

# Send to a named architect in another workspace (architects and humans; find
# the address with `afx workspace list`)
afx send codev-cloud:architect:tunnel "The relay endpoint is on staging"

# Send to an architect on another of your Towers, through Codev Cloud (find the
# address with `afx peer show devvm`)
afx send afx://devvm/codev:architect:local "CI is green on the tunnel branch"

# Send to the Machine Manager on another of your Towers (an architect or the
# Machine Manager; needs a `manager` grant on devvm)
afx send afx://devvm/manager "Is there room on devvm for two more builders?"

# Interrupt and send new instructions
afx send spir-42 --interrupt "Stop that. Try a different approach."

# Send to all builders
afx send --all "Time to wrap up, create PRs"

# Include file content
afx send spir-42 --file src/api.ts "Review this implementation"

# Message body from a file — no shell quoting; script-friendly exit codes; ride out a Tower restart
afx send architect --message-file /tmp/report.md --exit-code --retry 3
```

**Messages from another workspace** name their sender by its full address, and the last line of
the frame is the command that answers it. Run it as printed:

```
### [ARCHITECT codev:architect:review MESSAGE → tunnel | <time>] ###
hello
###############################  (reply: afx send codev:architect:review "…")
```

A builder written to by an architect in another workspace is given that workspace's front door,
when the front door reaches that architect, and otherwise
`(reply through your architect: afx send architect "…")`. When the sender's workspace has no usable
address name the line reads `(no reply address; the sender's workspace needs: afx workspace name <name>)`.
A message inside one workspace is framed exactly as before.

**Messages from another of your Towers** are marked remote and name that Tower, and the last line
is the reply command, as above:

```
### [REMOTE, your Tower · afx://mbp/codev:architect:main → local | <time>] ###
CI is green on the tunnel branch
###############################  (reply: afx send afx://mbp/codev:architect:main "…")
```

The receiving Tower writes the header. The Tower in it (`mbp`) comes from Codev Cloud's attested
statement and is verified; the workspace and agent after the slash are what that Tower says, and
are worth what that Tower is worth. A Machine Manager is `manager` in the frame: a message to one is
headed `→ manager`, and one from devvm's reads
`### [REMOTE, your Tower · afx://devvm/manager → local | <time>] ###` and ends
`(reply: afx send afx://devvm/manager "…")`.

**Discovering active agents** (Spec 823):

- `afx workspace list` prints every workspace on this Tower with its agents as addresses, marked for what the caller may send to.
- `afx status` lists all architects alongside builders, with names, terminal IDs, and PIDs where available.
- Each active builder maintains a free-text narrative log at `codev/state/<builder-id>_thread.md` (relative to its worktree, so `.builders/<id>/codev/state/<id>_thread.md` from the main workspace root). **In-flight discovery**: `ls .builders/*/codev/state/*.md` and `cat .builders/<id>/codev/state/<id>_thread.md`. **Post-merge discovery**: after a builder's PR merges, its thread lands in `codev/state/` on `main`, alongside `codev/reviews/` — list with `ls codev/state/` and read with `cat codev/state/<builder-id>_thread.md` from the main checkout.

---

### afx inbox

List, inspect, and dismiss **held** (undelivered) messages — the human-facing visibility surface for Spec 1313's inbox. `afx send` persists a message it can't deliver immediately as a held row that delivers automatically once the recipient's prompt is clear; `afx inbox` lets a human see what is still waiting, read a specific message body, and clear rows — without reading Tower logs.

```bash
afx inbox [options]
afx inbox show <id> [options]
afx inbox release <id> --a-human-explicitly-approved-this [options]
afx inbox dismiss <id> [options]
```

**`afx inbox`** — list every currently-held message in the workspace. Metadata only — message bodies are never shown in the list (or in logs); use `afx inbox show <id>` to read one. With `--json`, the same list as one JSON object (see **JSON output** below):

| Column | Meaning |
|---|---|
| `ID` | Message id (pass to `show` / `dismiss`) |
| `AGE` | How long the message has been held (`5s`, `3m`, `2h`, `1d`) |
| `REASON` | Why-held: `busy`, `no-profile`, or `no-live-pty`; a trailing `!` marks a row past the escalation age |
| `FROM → TO` | Sender → recipient agent. An architect sender carries its name (`architect:main`); the column is sized to its content, so long ids are never truncated |
| `WORKSPACE` | Owning workspace |

The list has three groups, each with its count (Spec 1967): **Waiting for a local agent**, the
table above; **Held for release**, messages from another Tower that a grant holds for a human (`ID`,
`AGE`, `FROM → TO`, the sender by full address and its owner), with the two commands that end the
hold; and **Waiting for a peer**, messages this workspace sent to another Tower that wait on this
Tower (`ID`, `AGE`, `REASON`, `FROM → TO`, `NEXT TRY`), with why none leaves when the queue is
paused. In the Machine Manager's terminal the list is the Machine Manager's own, which belongs to no
workspace: its held messages, and its messages waiting for a peer (`GET /api/peer/outbox?scope=machine`,
Issue #2105). No workspace's list or count includes them.

**Options:**
- `-w, --workspace <path>` - Workspace to list (default: current workspace — `afx inbox` is workspace-scoped, not Tower-wide)
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**`afx inbox show <id>`** — display a single message by id, **including its body**. This is the one CLI surface that surfaces a body: the redaction rule keeps bodies out of logs, diagnostics, and telemetry — not out of this local operator view, which travels over the same local Tower connection the message already uses. `show` works on a row of **any** status (held / delivered / superseded / dismissed), so a resolved row stays inspectable by id for audit until it is pruned. Prints the metadata (status, why-held reason, from → to, workspace, timestamps) followed by the raw body. For a message from another Tower it also names the sender's full address (`afx://<tower>/…`) and its owner, and for a message held for release the command that releases it; for a message waiting for a peer, its attempts, when it expires, and why it is paused or when it is tried next; and for a message a peer accepted and held, why it held it.

**Options:**
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**`afx inbox release <id> --a-human-explicitly-approved-this`** — release a message from another Tower that is held for release: it is then delivered through the render gate, as a local message is. A human's decision, like `afx peer grant`: agents do not run it on their own initiative. A release stands: turning the switch off or removing the grant later does not take it back; `afx inbox dismiss` does.

**Options:**
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**`afx inbox dismiss <id>`** — mark a held message dismissed. A soft, auditable transition (the row is marked `dismissed`, not deleted) that **never delivers** the message. Any workspace operator may dismiss any held row (same local-human trust level as `afx send`). It also dismisses messages held for release, and messages waiting for a peer, which are then never sent.

**Options:**
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**Examples:**

```bash
# List held messages in the current workspace
afx inbox

# List held messages for a different workspace
afx inbox --workspace /path/to/other/workspace

# Show one message including its body (works for any status, held or resolved)
afx inbox show 5f3c9a2b-1e4d-4c7a-9f21-8b6d0e2a1c33

# Dismiss a held message by id (never delivers it)
afx inbox dismiss 5f3c9a2b-1e4d-4c7a-9f21-8b6d0e2a1c33
```

Dismissal is CLI-only, as release is; the dashboard and VSCode held-count indicators surface the count but are read-only (Spec 1313 decision 8). The dashboard's indicator shows the three groups' counts apart.

---

### afx peer

Messaging between your own Towers through Codev Cloud (Spec 1967), and reading them (Spec 2125).
Both Towers are registered with `afx tower connect`. Each Tower has one switch, remote messaging,
that covers sending and receiving, and reads. A switch nobody has touched reads on; turning it off
(`afx peer off`) is recorded, and off always wins: while it is off the Tower makes no relay call and
accepts none. A Tower accepts a message
only from a peer its owner has granted, for the recipients the grant names, and answers a read
only under a grant with that read's capability.

```bash
afx peer list
afx peer show <tower>
afx peer on --a-human-explicitly-approved-this
afx peer off
afx peer grants [tower]
afx peer grant (<tower> | --coordinator) [addresses... | --workspace <name> | --architects | --all] [--read] [--read-decisions] [--deliver | --hold] --a-human-explicitly-approved-this
afx peer revoke (<tower> | --coordinator) [addresses... | --workspace <name> | --architects | --all] [--read] [--read-decisions]
afx peer coordinator
afx peer coordinator allow [--a-human-explicitly-approved-this]
afx peer coordinator deny
afx peer log [--peer <tower>] [-n <count>]
afx peer limits
```

Every one takes `-p, --port <port>` (default: `CODEV_TOWER_PORT`, else 4100). A refusal is printed and exits 1. `afx peer list` and `afx peer show` also take `--json` (see **JSON output** below).

**Human only.** `afx peer on` and `afx peer grant` widen who may write into an agent's prompt or
read this Tower, so each requires `--a-human-explicitly-approved-this` (the flag `porch approve`
takes), and agents do not run them on their own initiative; the same holds for `afx inbox
release` and `afx peer coordinator allow`. As with `afx peer grant`, that is a convention, not a
barrier: a process holding the Tower's local key can do what the owner can. Through Codev Cloud's
browser proxy all of these are refused: they are done at the Tower's own machine. `afx peer off`,
`afx peer revoke` and `afx peer coordinator deny` only narrow access and need nothing; they are
accepted through the proxy too.

Connecting a Tower to Codev Cloud lets the account's coordinator message every architect and the
Machine Manager on it and read it. Anyone may turn that off for one machine with
`afx peer coordinator deny`. Turning it back on (`afx peer coordinator allow`) is a person's
decision: don't run it on your own initiative.

| Command | What it does |
|---|---|
| `afx peer list` | The switch, then each of your other Towers: online or not (a hint, not a promise), and what it may message here. The account's coordinator has a second line: what it may do here as coordinator, and why. It works while the switch is off, so you can see what turning it on involves. A mark on a peer says it is not verifying this Tower's messages, that a clock is out of range, or that Codev Cloud fails its messages; a note says why a list is not a fresh one. |
| `afx peer show <tower>` | Asks that Tower what runs there that this Tower may message, answered from its grants: one address a line, ready to paste into `afx send`, marked `live` or `not live`. Only workspaces running there are listed. An agent of a running workspace with no live terminal is `not live`. A message for an agent that is `not live`, or for one on record in a stopped workspace, is held there until it runs. Its Machine Manager, `afx://<tower>/manager`, comes last when this Tower may write to it, and counts as something it may message; a Tower too old to carry its address is said to be. An offline Tower, or one with its switch off, is refused; a query is never held. |
| `afx peer on` | Turns remote messaging back on after it was turned off, and tells Codev Cloud. On a switch that already reads on it changes nothing. |
| `afx peer off` | Turns it off: this Tower sends nothing to other Towers and accepts nothing. Messages from other Towers held here move to held for release; messages waiting here for a peer stay, and are not sent while the switch is off. It is recorded, so it holds across restarts, upgrades and a new registration, and it refuses the account's coordinator like every other Tower. |
| `afx peer grants [tower]` | First, when this Tower is connected and is not itself the coordinator, the sentence saying what the account's coordinator may do here and why. Then this Tower's grants, or one Tower's: each with its subject, its capability, and for messages its recipients (`manager (the Machine Manager)` for a `manager` grant) and mode. The coordinator's read "the account's coordinator, now mbp"; one made under an earlier registration shows as matching nothing, saying why. What connecting gives the coordinator is not stored, so it is not listed: the sentence says it. |
| `afx peer grant <tower> ...` | Lets that Tower message recipients here: addresses such as `codev:architect:local` (one architect) or `codev:architect` (the workspace's front door, whichever architect that is when a message arrives), `--workspace <name>` (every architect of that workspace), `--architects` (every architect of every workspace on this Tower, now and later), `--all` (every architect and builder on this Tower), or `manager` (this Tower's Machine Manager, Issue #2105). `manager` is a bare word among the addresses (`afx peer grant devvm manager codev:architect` makes two grants), and no other grant covers the Machine Manager, `--all` and a grant made before this version included. A shell is never a recipient. `--deliver`, the default, delivers through the render gate as a local message is; `--hold` holds each message for `afx inbox release`. Where grants of both modes cover one recipient, hold wins. `--read` lets it read this Tower's machine, agents and quota shares, `--read-decisions` its decisions, which include your recent answers on the Attention page in your own words; a grant needs at least one of recipients, `--read` or `--read-decisions`. |
| `afx peer grant --coordinator ...` | The same, for the account's coordinator: whichever Tower Codev Cloud names as coordinator when a request arrives, not a Tower by name. Bound to the registration this Tower holds, and refused without one. While the role has what connecting gives it, that is stored first, so granting more never takes it away. It is a person's choice: it clears a no, and from then on the role may do exactly what is stored. |
| `afx peer revoke <tower> ...` | Removes the grants named (`manager` removes the Machine Manager's alone), or every grant for that Tower (or `--coordinator`) when none are, the Machine Manager's included; with `--read` or `--read-decisions`, those capabilities only. Further messages and reads are refused at once, and messages from it accepted but not yet delivered move to held for release. A message a human has already released stays released. For `--coordinator`, while the role has what connecting gives it, that is stored first and the named grants removed from it, so the narrowing holds; a revoke that names nothing, or leaves nothing, records a no. With a no recorded it changes nothing and is refused, so a revoke never clears a no. |
| `afx peer coordinator` | The account's coordinator as this Tower last learned it (or that the account has none yet), what it may do here and why, the command that turns it off (after a no, the one that undoes it), and a note when the switch reads off. It makes no call to Codev Cloud. |
| `afx peer coordinator allow` | Turns the role back on after a no: records a yes under the registration Tower holds, which clears the no, and stores whatever of what connecting gives is missing among the role's grants; it removes nothing. It does not turn the switch on: off always wins, and `afx peer on` is its own act. A person's: at a terminal it asks to confirm (only `y` or `yes` is a yes); off a terminal it needs `--a-human-explicitly-approved-this`. Refused through Codev Cloud's proxy. |
| `afx peer coordinator deny` | Turns the role off for this machine: records a no under the registration Tower holds, removes every stored role grant, and withdraws held messages they admitted. No confirmation and no flag: anyone may run it, agents included. The no is to the role, not to one Tower: it holds when the role moves or is taken away and given again, and across restarts, upgrades and `--reauth`. |
| `afx peer log` | The record of every cross-Tower attempt and read, in and out, with its outcome; never a body, a statement or a secret. A read's row gives its name (`addresses`, `machine`, `agents`, `decisions`), outcome, the answer's size, and on the receiving side whether a Tower grant or the coordinator role admitted it. When this Tower is connected and is not itself the coordinator, the sentence saying what the account's coordinator may do here comes first. A change of coordinator is a line of its own ("the account's coordinator is now devvm, was mbp"). `--peer <tower>` for one Tower; `-n` rows, newest first (default 50). |
| `afx peer limits` | The limits this Tower enforces (set in `~/.codev/config.json`, see **Remote messaging limits**) and Codev Cloud's, as its peer list last reported them. |

**Two of your Towers, from nothing to a reply.** `mbp` and `devvm` are both connected, and each
has a workspace `codev`:

```bash
# The switch reads on unless a person turned it off; then a human on that Tower:
afx peer on --a-human-explicitly-approved-this
# On devvm: let mbp message codev:architect:local there
afx peer grant mbp codev:architect:local --a-human-explicitly-approved-this
# On mbp: let the reply from devvm reach codev:architect:main
afx peer grant devvm codev:architect:main --a-human-explicitly-approved-this
# On mbp, as architect main
afx peer show devvm
#   afx://devvm/codev:architect:local  live
afx send afx://devvm/codev:architect:local "CI is green on the tunnel branch"
#   [ok] Message delivered to afx://devvm/codev:architect:local (32 bytes)
```

On devvm, `local` receives the frame shown under `afx send` and replies with the command on its
last line.

**The account's coordinator (Specs 2125, 2402).** Codev Cloud may name one Tower of the account its
coordinator. It decides which Tower holds the role; the role changes only in the owner's signed-in
session, and no Tower key or token can set it.
Its statement for each request says whether the sending Tower holds the role at that moment, and
the role's access applies to that Tower only then: it follows the role when it moves to another
Tower, or to a replaced machine with a new Tower id. It is never applied to another owner's Tower,
and never to a builder or a shell.

Connecting a Tower to Codev Cloud is the yes: the account's coordinator may then message every
architect and the Machine Manager here (delivered, still through the mailbox and the render gate)
and read this Tower and its Attention items. Nobody is asked and nothing is stored, so nothing is written at connect, at
upgrade or when the role moves, and a coordinator named after the Tower connected has it at once.
One rule, read by every admission and every display, decides what the role may do here, under the
registration this Tower holds:

| Case, first that applies | What the role may do here | Why, as displays say it |
|---|---|---|
| No registration | nothing | (not connected: no sentence) |
| A no is recorded | nothing | `turned off at this machine on <time>` |
| A person's choice is recorded (`allow` or a grant), or any role grant is stored | exactly what is stored; nothing stored means nothing, never widened | `as set at this machine on <time>` |
| Otherwise | message every architect and the Machine Manager here, and both reads | `by connecting to Codev Cloud` |

A switch a person turned off refuses the coordinator like every other Tower. A no and a choice are
bound to the registration (the Codev Cloud server and this Tower's id), so they hold across
restarts, upgrades and `--reauth`; a Tower that registers again (another account, or a new Tower
id) is a new connect and starts from yes. A Tower connected before this version has the same once
it runs it, unless a person said no there or turned remote messaging off; `afx tower status` and
the Peers panel say so.

**The Machine Manager (Issue #2105).** The role's sentence names the Machine Manager after the rest
of whom the role may message: `every architect and the Machine Manager here` for what connecting
gives, `everything here and the Machine Manager here` beside `--all`, `codev:architect:local and the
Machine Manager here` beside one architect, and `every architect here and the Machine Manager here
(held for release)` when only the Machine Manager's grant holds. Where a person's stored choice lets
the role message every architect here (`allow`, `--architects` or `--all`), the upgrade to this
version stores one role grant more, `manager`, in the same mode and dated as that choice (global.db
37 → 38), so nobody is asked again and the sentence keeps its date. Anything narrower is unchanged,
and a no stays a no. `afx peer revoke --coordinator manager` removes it alone.

**Going back a version.** The Codev before this one cannot read a `manager` grant (checked against
that build): while one is stored, `afx peer grants`, `afx peer list`, `afx peer coordinator` and
`afx peer off` answer `INTERNAL_ERROR` (`off` still turns the switch off), `afx tower status` warns
under Remote Messaging, and the Peers panel's request fails. Messages from other Towers go
unanswered, and their senders hold them and try again; remote mail already waiting stays held. Tower
runs otherwise, and nothing is lost. To recover, go forward again: every grant reads back as it
was. Or, before going back, remove the Machine Manager's grants with `afx peer revoke --coordinator
manager` and `afx peer revoke <tower> manager`; the upgrade runs once, so coming forward later does
not put them back (`afx peer grant --coordinator manager` does).

Whoever can sign in to your Codev Cloud account, or runs the service, chooses the account's
coordinator, and so reaches every architect and Machine Manager on every connected Tower. The
signed-in session can already open each connected Tower's page.

```bash
afx peer coordinator              # On devvm: who it is, what it may do here and why
# On mbp, the account's coordinator, with no command on devvm:
afx send afx://devvm/codev:architect "the nightly run is green"
afx machine agents --tower devvm
# On devvm, to turn it off for this machine (a person undoes it with afx peer coordinator allow):
afx peer coordinator deny
```

**The dashboard.** Tower's landing page has a read-only Peers section, on its Machine tab: the switch, your other Towers,
what each may message and read here (the account's coordinator marked, with what it may do as
coordinator), and the marks and notes `afx peer list` prints. It shows the sentence saying what the
account's coordinator may do here and why, and one control, **Turn off for this machine**, while
this Tower is connected, is not itself the coordinator and the role is not denied. Pressing it asks
once on the panel, then records the no (as `afx peer coordinator deny` does); it works through Codev
Cloud's address too, since it only takes access away. Nothing in the page turns the coordinator
back on. Through Codev Cloud it says that turning remote messaging on and granting a peer are done
at the Tower's own machine. The section appears once the Tower is connected to Codev Cloud. The held-messages indicator shows each count that is not zero: held, held for release (which
puts it in its attention state) and waiting for a peer.

---

### JSON output (`--json`)

`afx send`, `afx peer list`, `afx peer show` and `afx inbox` take `--json` (Issue #2263), for a
program that needs to know what became of a message, or whether a Tower's architects can be
reached, without reading lines written for people. Each prints exactly one JSON object on stdout,
on one line, and nothing else there; notices go to stderr. Without `--json` nothing they print
changes.

- **A contract.** The field names and reason codes are typed in `@cluesmith/codev-types`
  (`afx-json.ts`, which lists every reason code once) and pinned by a test that fails when one is
  renamed or removed.
- **Unknown stays unknown.** A value Tower cannot determine is `null` or `"unknown"`, never a guess.
  A field an older Tower leaves out is `null`.
- **No half answers.** A command that cannot answer (Tower not running, a Tower older than the
  command that lacks a route it needs, a refusal that comes without its code) prints
  `{"error": "…"}` and exits 1. Times are epoch milliseconds.

**`afx send --json`** prints `{to, resolvedTo, outcome, reason, detail, messageId, remote}`; with
`--all`, `{"results": [ … ]}`, one per builder in the order sent. `to` is the recipient as
addressed and `resolvedTo` as Tower resolved it. The exit code keeps its meaning with and without
`--exit-code`: one failed send exits 1, `--all` exits 0 without `--exit-code`.

| `outcome` | Meaning | `reason` |
|---|---|---|
| `delivered` | Written to the recipient and seen there | `null` |
| `scheduled` | Stored for delivery after `--delay` | `null` |
| `held` | Stored; delivered when it can be. Never resend it | The hold: `busy` (`detail` is the render gate's code: `user-text`, `tower-frame`, `recent-input`, `composer-redraw`, `no-region-end`, `no-composer-marker`, a first-run screen, `dialog:account`, `dialog`), `no-live-pty`, `no-profile`, `held-for-release`. To another Tower, held here: `queued`, `tower-offline`, `no-answer`, `rate-limited`, …; held on a fault: `REMOTE_HELD_ON_FAULT` (exits 1, as without `--json`) |
| `unverified` | Written, not confirmed clean. Recorded as delivered; never resend it | `no-echo`, `input-raced`, `submit-wait-ceiling-expired`, `not-submitted` |
| `refused` | Tower would not take it | Tower's code: `NOT_FOUND`, `REFUSED`, `MALFORMED_ADDRESS`, `AMBIGUOUS`, `INVALID_PARAMS`, `LOCAL_ADDRESS_ONLY`, `MESSAGE_TOO_LARGE`, `REQUEST_TOO_LARGE`, `TERMINAL_NOT_WRITABLE`, `DIALOG_SHOWING`, `NO_INPUT_BOX`, `STOPPED_IMPORTED`. To another Tower, the refusal's reason (`remote-off`, `no-grant`, `no-such-agent`, `unknown-tower`, `builder-rule`, `peer-too-old`, …), with `remote.refusedBy` |
| `unknown` | No answer this command could read (a timeout, a refused connection, an error with no code). Whether it is stored is not known: look in `afx inbox` before sending again | `null` |

`remote` is `null` for a recipient on this Tower. For one on another Tower it is what is known of
the far end: `tower` (its current name), `heldWhere` (`recipient` or `this-tower`), `ahead`,
`duplicate`, `refusedBy` (`this-tower`, `cloud` or `peer`) and `retryAfterSec`, each `null` when
not known. The receiving Tower's own words are never in it: only codes.

```
$ afx send afx://studio/codev:architect:local "CI is green" --json
{"to":"afx://studio/codev:architect:local","resolvedTo":"afx://studio/codev:architect:local","outcome":"held","reason":"tower-offline","detail":null,"messageId":"01JHX…","remote":{"tower":"studio","heldWhere":"this-tower","ahead":0,"duplicate":null,"refusedBy":null,"retryAfterSec":null}}
```

**`afx peer list --json`** prints what the list says, as fields: Tower's peer list
(`remoteMessaging`, this Tower's switch; `towerName`; `tunnel`; `relay`; `listing`;
`clockSkewSince`; `coordinator`, what the account's coordinator may do here, with `access`, `may`
and the `sentence` the displays print, or `null` from an older Tower) and `towers`, each with `towerId`, `name`, `online`,
`protocols`, `remoteMessaging` (its own switch, as listed), `mayMessage` and `mayRead` (its grants
here, each with `scope`, `mode` and `recipient`), `coordinator`, `asCoordinator`, `marks`, and
`architects`. `architects` is `{reach, reason, by}`: whether this Tower can reach that Tower's
architects. From the list alone it is `no` when this Tower's own state refuses every send
(`remote-off`, `not-connected`, `not-registered`, `no-relay`, by `this-tower`) or that Tower's
switch is listed off (`remote-off`, by `peer`), and `unknown` otherwise: that Tower's grants are
known only by asking it, with `afx peer show`. It is never `yes`.

```
$ afx peer list --json
{"remoteMessaging":"on","towerName":"laptop","tunnel":"up","relay":{"state":"available","why":null},"listing":{"fresh":true,"refreshedAt":1765540800000,"problem":null,"retryAfterSec":null},"towers":[{"towerId":"01JS…","name":"studio","online":true,"protocols":[1],"remoteMessaging":"on","mayMessage":[{"subject":"tower","capability":"mail","scope":"architect","mode":"deliver","recipient":"codev:architect:local",…}],"mayRead":[],"coordinator":false,"asCoordinator":null,"marks":[],"architects":{"reach":"unknown","reason":null,"by":null}}],"clockSkewSince":null,"coordinator":{"coordinator":{"state":"named","towerId":"01JT…","name":"mbp"},…,"access":{"why":"connecting","since":null},…,"sentence":"The account's coordinator (now mbp) may message every architect and the Machine Manager here and read this Tower: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny"}}
```

**`afx peer show <tower> --json`** prints `{asked, towerId, tower, answered, addresses, truncated,
reads, architects, manager, retryAfterSec}`; each address is `{address, live, architect}`.
`architects` is `yes` when an address names an architect, `no` (`no-grant`, by `peer`) when none
does in a whole list, and `unknown` when none does in a list that Tower trimmed. `manager` (Issue
#2105), of the same `{reach, reason, by}` shape, is that Tower's Machine Manager: `yes` (its
address, `afx://<tower>/manager`, is then the last of `addresses`, with `architect: false`); `no`
with `no-grant` or `no-such-agent` (it runs none, or it is off), by `peer`; `no` with
`peer-too-old`, by `peer`, for an answer without it, from a Tower too old to carry the address;
`null` from a Tower older than the field. A refusal is an answer about reach too: `answered` is
`false`, the answer's fields are `null`, and `architects` and `manager` are `no` with the
refusal's reason and who refused, or `unknown` with them when the refusal may pass (`tower-offline`,
`no-answer`, `cloud-error`, `tower-error`, `cloud-unreachable`, `rate-limited`, `busy`,
`not-verified`, `clock-skew`, …). A refusal exits 1, as without `--json`. The answer is the Tower's: a builder
is still refused by the builder rule.

```
$ afx peer show studio --json
{"asked":"studio","towerId":"01JS…","tower":"studio","answered":true,"addresses":[{"address":"afx://studio/codev:architect:local","live":true,"architect":true},{"address":"afx://studio/codev:spir-42","live":false,"architect":false},{"address":"afx://studio/manager","live":true,"architect":false}],"truncated":false,"reads":["machine","agents"],"architects":{"reach":"yes","reason":null,"by":null},"manager":{"reach":"yes","reason":null,"by":null},"retryAfterSec":null}
```

**`afx inbox --json`** prints the three groups `afx inbox` prints: `waitingForLocalAgent` and
`heldForRelease`, each message `{id, to, from, workspacePath, reason, detail, escalated, since,
notBefore}`; `waitingForPeer`, each `{id, to, from, tower, state, reason, since, expiresAt,
nextAttemptAt, inFlight, attempts}`; `peerPaused`, why no message for another Tower leaves now
(`null` when the queues run); and `workspace` (`null` for the Machine Manager's own mail). `since`
is when the message was sent. Never a message's text: that stays behind `afx inbox show <id>`.

```
$ afx inbox --json
{"workspace":"/path/to/codev","waitingForLocalAgent":[{"id":"01JHX…","to":"builder-spir-42","from":"architect:main","workspacePath":"/path/to/codev","reason":"busy","detail":"user-text","escalated":false,"since":1765540800000,"notBefore":null}],"heldForRelease":[],"waitingForPeer":[],"peerPaused":null}
```

### afx attention init

Turn on the dashboard's Attention tab (Issue #1840).

```bash
afx attention init [--path <file>]
```

**Options:**
- `--path <file>` - File to create, relative to the workspace root (default: `dashboard.decisionsFile`, else `codev/state/pending-decisions.md`)

Creates the decisions file from its template and prints the sentence to tell the main architect. It never replaces an existing file, and refuses a path outside the workspace. See [Attention tab](#attention-tab). `afx decisions init` is the same command, under its old name.

It also writes the starter word list for [`afx attention lint`](#afx-attention-lint), `codev/resources/decision-words.md`, whenever none exists, including in a workspace whose decisions file is already there (init still refuses that file). An existing list is never replaced.

---

### afx attention lint

Check Attention items before the hub posts them (Issue #2071). `afx decisions lint` is the same command, under its old name.

```bash
afx attention lint [<file>]
afx attention lint item.md && <post>   # posts only a clean item
```

`<file>` holds one or more items (`###` headings), such as an item an architect wrote before sending it to the hub. Without it, the open items of the workspace's decisions file are checked (the file `afx attention init` creates and the tab reads). A `<file>` with a `## Open` heading is read as a decisions file too. Read-only: it prints one line per finding, `<file>:<line>: <what is wrong>; <what to write instead>`, then `<file>: N to fix`, and exits 0 when N is 0, 1 when N is above 0, and 2 when the file (or the config, or the word list) cannot be read.

It checks:

- **What the tab reads,** through the tab's own parser: every problem the parser reports; in a decisions file, an item heading (`### <id> · …`) outside `## Open` and `## Ruled`, which the tab does not show (one in a code block is not a heading); a heading with an id, a stamp and a question; exactly one `**Your word:**` line, each option described (on the word line or under `**Options:**`). In an item file the word line is the item's last non-blank line; in the decisions file, text under it is the owner's ruling and is not a finding.
- **The kind** (Spec 2209): a `**Kind:**` line counts only as the first line under the heading, and one anywhere else is reported; a kind that is not `decision`, `task`, `information` or `operational` is reported, since the tab gives that item no word.
- **The words, by kind:** a decision has at least two options; a task's words are exactly `done` then `cannot`; an information item's is exactly `seen`; an operational item has one or more.
- **The item's shape:** the first bullet's label is `Impact`; a `Recommendation` bullet names exactly one option in backticks, the first on the word line, on a decision, and on an operational item with two or more options (a task and an information item need none); three or more options on a decision or an operational item need a markdown table; no text between an option's backticked word and its ` = ` (the tab would not read the description).
- **Words,** from `codev/resources/decision-words.md`: a table `| Do not write | Write instead |`. An entry is a word or phrase, matched on word boundaries whatever its case, or a regular expression written `/…/`, also matched whatever its case. Nothing inside code spans, code blocks, link targets, URLs or the owner's own `**You asked` lines is matched. The list is the project's own and grows when the owner flags a word. Without it, one line says the words check did not run, and it is not counted.
- **Links:** a relative or `/`-rooted path, in a link or an image, must exist inside the workspace (symlinks followed); it is read as the tab reads it, relative to the decisions file's folder or from the workspace root. A forge link to a file (`/blob/` or `/tree/`) must name a commit, not a branch. No network requests are made in this version: a link is never fetched.

---

### afx attention answer

Answer the owner's question on an Attention item (Spec 2209), or on a request to `main` (Spec 2269). Run it from an architect's terminal.

```bash
afx attention answer <id> <number> [<answer>] [--file <path>]
afx attention answer web-4 1 --file answer.md
afx attention answer web-4 1 'No. A refresh that fails still signs the user out and says why.'
```

The owner's question reaches the architect the item's id names as a message, `QUESTION <id> #<n>: <title>` with the owner's words quoted after `> `, ending with this command. Give the answer once: in quotes after the question's number, or in a file with `--file`. Tower records it, and the owner sees it under the question at the tab's next read; the decisions file is not touched. Answering the same question again replaces the answer, whoever gave it: the earlier one stays on the item where it was, dimmed, struck through and marked Superseded, and the command says that this answer replaces it. Nothing is deleted, and an answer to another question replaces nothing. The same words from the same architect are recorded once, so to give again an answer a later one replaced, change its words. Refused, saying why: from any terminal but an architect's, a question number the item does not have, an empty answer or one over 10,000 characters, an item that has left `## Open`, and a workspace that is not running. A Tower older than questions says so.

A request's id, such as `request.3f9a2c1b`, is answered the same way. The owner's words on a request arrive as `REQUEST <request-id> #<n>`, quoted after `> ` and ending with this command; the answer shows in the request's thread on the Attention page, and the command says so. To ask the owner something back, ask it in the answer, since a later answer to the same question replaces it. Refused, too, once the owner has ended the request with Done.

---

### afx attention show

Print an item's questions and answers (Spec 2209), or a request's (Spec 2269). Of an item that has closed, print all that Tower kept of it (Spec 2303).

```bash
afx attention show <id> [--workspace <workspace>]
afx attention show request.3f9a2c1b --workspace codev
afx attention show web-2 --workspace shop   # a stopped or removed workspace: from the kept history
```

Prints the item's id and whether it is open, then each question in order, with who it went to, when, and whether it has no answer yet, is not yet delivered (with the inbox's reason) or was dismissed, and each answer under its question, `(superseded)` after the time of one a later answer replaces. Questions the hub pasted into the item's text come first. A request's id prints the request's thread, with `(open)` or, once the owner has ended it, `(done)` after the id. Run it from the workspace, or from anywhere with `--workspace` (Spec 2299): the workspace's name as `afx workspace list` prints it, or its full path.

A **closed item** is printed as the owner saw it: its title and kind, when it was first seen and when it left `## Open`, each ruling with its time and whether it was made on the Attention page or in the file, its full text, its line in `## Ruled`, then its questions and answers. Text under the word line that has none of the item's words in it is headed Comment. If the id was used more than once, each closed item is printed, newest first. An item that closed before Tower kept a history has only its questions and answers.

`--workspace` naming a workspace that is not running, or one that was removed, reads the history alone (Spec 2303): each item of that id, an open one too, or the request's thread. It takes the name or path that [`afx attention history`](#afx-attention-history) takes; one Tower knows neither running nor in its history is refused in Tower's words.

---

### afx attention requests

List the owner's requests to the workspace's `main` architect (Spec 2269), open and tracked.

```bash
afx attention requests
```

Prints each open request: its id, whether `main` is responding (with the number of the question owed; or that the question has not reached `main`, and why) or it is answered and waits on the owner, or `main` did not get it (its message was dismissed), when it started, and the first line of the owner's latest words. Those `main` is responding to come first, then those waiting on the owner, the ones `main` did not get among them, each oldest first. With none, it prints `No open requests.` Those the owner has tracked and set aside follow under `Tracking`, in the same form, with when they were tracked (Spec 2299). Read-only, from any terminal in the workspace. [`afx attention answer`](#afx-attention-answer) answers one, and [`afx attention show`](#afx-attention-show) prints its thread. A request the owner ended is not listed.

---

### afx attention track

Track a request for the owner, as the Track button on the Attention page does (Spec 2299).

```bash
afx attention track <request-id>
```

Sets the request aside: it leaves the owner's open list, and every count of what waits on them or is being answered, for the Tracking list, until an architect answers it again. The press covers every answer recorded so far. The Machine Manager is sent one line, `TRACK <request-id> in <workspace>, "<title>": …`, through its inbox, and it is held there when the Machine Manager is off or busy. Run it from any terminal in the request's workspace, when the owner asks for it. On a request already set aside it changes and sends nothing. Refused, saying why: an id that is not a request's, a request there is no record of, one the owner has ended, and a workspace that is not running. Tracking ends with Done and in no other way. A Tower older than tracking says so.

---

### afx attention tracked

List every request the owner tracks, in every running workspace, with its thread (Spec 2299).

```bash
afx attention tracked
```

Prints, under each workspace's address name (its path when it has none), each tracked request the owner has not ended, oldest first by when it was started: its id, its title, when it was last tracked, whether it is set aside or was answered since and is back on the owner's open list, and its questions and answers as [`afx attention show`](#afx-attention-show) prints them. It also prints active follow-ups and their posts. With neither, it prints `No tracked requests or follow-ups.` Read-only, from any terminal and any directory, the Machine Manager's included: it reads Tower each time, so it is the list to trust over any copy. Stopped workspaces are not read, and its last line says so. It covers this Tower only.

---

### afx attention ice and unice

Put open items on ice for the owner, and bring them back, as Put on ice and Bring back on the Attention page do (Spec 2496).

```bash
afx attention ice <id>... [--until <date>] --a-human-explicitly-approved-this
afx attention unice <id>...
```

`ice` parks each item without answering it: it leaves every count of what waits on the owner (the tab's badge, the Tower page, `afx machine`, the machine and peer Attention reads, the Machine Manager's `WAITING` wake) for the On ice list under the open list, until the owner brings it back or, with `--until`, its date comes. `--until` takes a day (`2026-12-22`, 00:00 here) or a time with its zone, in the future. Putting an item on ice is the owner's decision: the command is refused without `--a-human-explicitly-approved-this`, so run it only on their word. All or none: when Tower refuses one item, nothing is put on ice. An item already on ice is left as it is, and said so; to change its date, `unice` it and put it on ice again. `unice` returns each item to the owner's open list; an item not on ice is left as it is. Run both in the item's workspace. Each item's architect is told once each way, `ON ICE <id>: parked by the owner, not answered[, until <date>]` and `OFF ICE <id>: …`. Tower keeps the ice beside the item's record, not in the decisions file: an edit of the item keeps it on ice, closing it ends it. [`afx attention show`](#afx-attention-show) and `afx attention history` say when an item was on ice. A Tower older than ice says so.

---

### afx attention follow and done

Open and end a tracked follow-up of your own (Spec 2462).

```bash
afx attention follow --title "<title>" --owes "<what, and to whom>" [--due <time>] [--file <first text>]
afx attention answer <followup-id> --file <file>
afx attention done <followup-id>
```

`follow` prints the new id, `followup.` and eight lowercase hex characters. Only a registered
workspace architect can open one; builder, plain shell and Machine Manager terminals are refused.
Items cannot use this prefix (lint reports it). The title and obligation are required.
`--due` is a date and time with a zone, e.g. `2026-12-18T17:00:00Z`; `--file` optionally supplies
the first news. End and reopen to revise the commitment.

The existing Attention Tracking list shows the architect's name, “follows up,” the title, what is
owed, the due time (marked overdue when past), and latest news. The thread takes owner replies
through the same inbox path as a request, to the opener. Post news with `answer` using only the id
and file, not a question number; later news is added, not substituted. A follow-up has no word
line or kind, never enters the owner's open list or counts, and is not a way to ask the owner for
a word: use an item for that. The Machine Manager is not told about a follow-up.

`done` is for the opener; the owner's Done on the page also ends it and queues one
`DONE <followup-id>` line to the opener. When due, Tower queues one `DUE <followup-id>: <title>`
line through the inbox, including after a restart. No reminder is queued for a follow-up that has
already ended. For a stopped workspace or unregistered opener, enqueue waits until both return.

`afx attention requests` and `afx attention tracked` list active follow-ups, `afx attention show`
prints their threads (including after Done), and `afx attention history` lists ended ones.
`afx machine attention`, local or with `--tower`, lists active follow-ups under
`workspaces[].followups[]` with only `id`, `architect`, `title`, `owes`, `dueAt`, `openedAt` and
`latestNewsAt`, never any posts. The request reads do not change.

---

### afx attention history

List what was decided, closed and ended on the Attention page, in every workspace of this machine (Spec 2303).

```bash
afx attention history [--workspace <name>] [--since <date>] [--json]
afx attention history --since 2026-12-01
afx attention history --json > attention-history.json
```

**Options:**
- `--workspace <name>` - Only this workspace: a name as `afx workspace list` prints it, or a full path. A removed workspace is found by the name or path it had
- `--since <date>` - Everything since a day (`2026-12-01`, from its start in this terminal's time zone) or a time with its zone (`2026-12-01T09:00:00Z`)
- `--json` - Write the history as one JSON file to standard output

**Description:**

Prints one line for each entry, newest first: when, workspace, id, how it ended, title. How it ended is the owner's word, or the first line of a comment that has none of the item's words; `closed` for an item that left `## Open` with no word that Tower saw, such as one ruled in chat; `ended` for a request the owner ended with Done; `workspace removed` for what was still open when its workspace was removed. What is still on the Attention page is not listed. Without `--since` it prints the latest 50, and says when there are more. It reads Tower's database alone, so a stopped workspace's entries are listed too, and a removed one's, marked `(removed)`. A name Tower does not know is refused, and so is one that two of its workspaces share. [`afx attention show`](#afx-attention-show) prints one entry whole.

`--json` is the complete record, what is still open included: each entry with every text it had, its rulings, its closing line, and its questions and answers. `--workspace` and `--since` narrow it.

**What is kept.** Tower stores an item's text, rulings and closing line when a page or a command reads the decisions file and the file has stayed the same for a second, and a ruling made on the page at once. It deletes nothing. Not kept: an item filed and closed while nothing was reading, the text of items closed before this version, and pictures (their names and paths are). The history stays on this machine: it is not read through Codev Cloud, and nothing of it is written to Tower's log.

---

### afx interrupt

Interrupt a builder mid-turn by sending an ESC keystroke to its PTY.

```bash
afx interrupt <builder> [options]
```

**Arguments:**
- `builder` - Target builder. Same addressing as `afx send`.

**Options:**
- `--no-enter` - Send ESC alone, without the trailing Enter
- `--force` - Send the ESC even when the builder shows a dialog only a person answers

**Description:**

This is the only recovery that reaches a builder **mid-turn**. When a builder chains foreground waits
inside a single turn, every `afx send` — including your order to stop — queues unread until that turn
ends. ESC interrupts the running tool and ends the turn, after which the queued messages process. The
trailing Enter (default) is what lets them through.

**The Enter is sent only to an input box** (Issue #2290). After the ESC, Tower looks at the builder's
screen for up to a second and writes the Enter only when it reads the app's input box there. With a
panel open (Claude Code's `/config`, where one ESC only leaves the search field), an Enter would act on
the panel, so none is sent, with `--force` too, and the command says so. An app whose screen Tower
cannot read (one with no render-gate profile) gets the ESC alone.

Distinct from `afx send --interrupt`, which sends Ctrl+C.

**At a dialog, Tower refuses the keys** (Issue #2146). When the builder's screen shows a Claude Code
dialog that waits for a person's choice, such as "This session belongs to another account" (where
Enter takes the preselected *Exit Claude Code* and Esc exits too, so either key ends the session), or
a first-run screen, Tower writes no ESC: the command says what the screen is and to open the
builder's terminal and let the person choose. `afx refresh --interrupt-first` is refused the same way;
`--force` sends the ESC anyway. `afx send --interrupt` is refused there too, with `--force` as well: its
message would end in an Enter (see **Interrupting with a message**). Tower reads the screen again
inside the terminal's write lock, right before the keys, so a dialog drawn while they waited stops
them too; a screen that keeps changing too fast to read is refused, saying so. A delayed
`afx send --interrupt` never sends its ^C into such a screen; its message waits for the person's choice.
The person can make the choice for the account dialog beforehand: see `tower.claudeAccountDialog` under
"Answering Claude Code's account dialog" above.

**Examples:**

```bash
# Builder is wedged on a foreground wait and not reading messages
afx interrupt 0042

# Then the queued instruction lands
afx send spir-42 "That producer died — stop waiting and report."
```

---

### afx refresh

Refresh a builder's context: have it save its working state, clear the conversation, then re-orient it.

```bash
afx refresh <builder> [options]
```

**Arguments:**
- `builder` - Target builder. Same addressing as `afx send`.

**Options:**
- `--note <text>` - Extra context appended to the re-orientation
- `--file <path>` - Append file content to the re-orientation (48KB max, read from *your* filesystem)
- `--dry-run` - Print the save request and both re-orientation payloads; write nothing to the builder
- `--interrupt-first` - Send ESC before the save request, for a builder already wedged mid-turn
- `--force` - Send its ESCs even when the builder shows a dialog only a person answers (see `afx interrupt`)
- `--mode <strict|soft>` - Override the builder mode if it cannot be detected
- `--timeout <seconds>` - How long to wait for the save-state receipt (default 300)
- `--min-bytes <n>` - Minimum state-file size to accept as substantive (default 1000)
- `--quiet-window <ms>` - Terminal silence that counts as turn-ended (default 1500)

**Deprecated alias:** `afx reset` still runs this command and prints a one-line notice to stderr.
It will be removed in a future release — use `afx refresh`.

**Description:**

Long-running builders exhaust their context window. `afx spawn --resume` reattaches the *same*
conversation, so a deep session resumes deep — it does not give the builder a fresh window. `afx refresh`
does, without losing what the builder knows.

The sequence:

1. Assemble the re-orientation and write it to `.builder-reorient.md` in the worktree.
2. Ask the builder to write its complete working state to `.builder-state.md`, stamped with a one-time
   nonce.
3. Wait for that file and **verify** it: correct nonce (not a stale file from an earlier refresh),
   substantive size, and stable across two observations (not still being written).
4. Wait for the terminal to fall silent, so the clear is not typed mid-turn. If it does not settle, send
   **one** ESC and wait again.
5. Send `/clear`.
6. Deliver the re-orientation: role, protocol, mode, project, worktree, branch, the porch re-entry
   instruction, and a pointer to the state file.

**Every gate fails safe.** If the state file never arrives, carries the wrong nonce, is a stub, is still
growing, or the builder will not go quiet — the command **aborts without clearing** and exits non-zero,
naming the gate that failed. A builder whose context was not cleared has lost nothing.

Both worktree artifacts use the `.builder-` prefix, so `afx cleanup` still classifies the worktree as
clean, and both are untracked so `porch done`'s staged-file sweep cannot pick them up.

Requires a harness with in-session context reset (Claude Code). Other harnesses abort loudly rather than
substituting a different mechanism — use the boundary-recycle pattern instead (let the builder finish,
then `afx spawn <id> --resume`).

**Examples:**

```bash
# See exactly what would be sent, without touching the builder
afx refresh 0042 --dry-run

# Standard refresh
afx refresh 0042

# Add context that post-dates the builder's saved state
afx refresh 0042 --note "PR #90 merged while you were mid-phase. Rebase before continuing."

# The builder is wedged mid-turn and not reading messages
afx refresh 0042 --interrupt-first

# A builder that legitimately needs longer to write its state
afx refresh 0042 --timeout 600
```

---

### afx open

Open file annotation viewer.

```bash
afx open <file>
```

**Arguments:**
- `file` - Path to file to open

**Description:**

Opens a web-based viewer for annotating files with review comments. Comments use the `// REVIEW:` format and are stored directly in the source file.

**Example:**

```bash
afx open src/auth/login.ts
```

---

### afx shell

Spawn a utility shell terminal.

```bash
afx shell [options]
```

**Options:**
- `-n, --name <name>` - Name for the shell terminal

**Description:**

Opens a general-purpose shell terminal in the workspace overview. Useful for:
- Running tests
- Git operations
- Manual debugging

**Examples:**

```bash
# Open utility shell
afx shell

# Open with custom name
afx shell -n "test-runner"
```

---

### afx rename

Rename the current shell session (Spec 468).

```bash
afx rename <name>
```

**Arguments:**
- `name` - New display name for the shell tab (1-100 characters)

**Description:**

Renames the current utility shell session. Must be run from inside a shell created by `afx shell`. The new name appears in the dashboard tab and persists across Tower restarts.

- Only utility shell sessions can be renamed (not architect or builder terminals)
- Duplicate names are auto-deduplicated with a `-N` suffix
- Control characters are stripped from the name

**Examples:**

```bash
# Rename current shell
afx rename "monitoring"

# Name will be deduped if it conflicts
afx rename "testing"   # → "testing-1" if "testing" already exists
```

---

### afx tower

Manage the cross-project tower dashboard. Tower shows all agent-farm instances across projects and provides cloud connectivity via codevos.ai.

#### afx tower start

Start the tower dashboard.

```bash
afx tower start [options]
```

**Options:**
- `-p, --port <port>` - Port to run on (default: `CODEV_TOWER_PORT`, else 4100)

**Environment Variables:**
- `BRIDGE_MODE=1` — Enable non-localhost binding (required). Without this flag, Tower only binds to `127.0.0.1`.
- `BRIDGE_TOWER_HOST` — Bind address when bridge mode is enabled (default: `127.0.0.1`). Only consulted when `BRIDGE_MODE=1`. Set to `0.0.0.0` for all network interfaces. Accepts IP literals only (no hostnames). Note: `BRIDGE_TOWER_HOST` has no effect unless `BRIDGE_MODE=1`.
- `CODEV_TOWER_ALLOWED_ORIGINS` — Comma-separated list of extra origins (e.g. `https://tunnel.example.com`) that Tower's request-authentication layer accepts for **both** the `Host` guard and CORS. Loopback (`localhost`/`127.0.0.1`/`::1`) is always allowed, and under `BRIDGE_MODE` any IP-literal `Host` is accepted (a LAN client reaches Tower by IP). Set this only when clients reach Tower by a **hostname** (a tunnel/proxy domain, a custom `.local` name); otherwise those requests are rejected with `401` and a `disallowed Host` log line. DNS names not on this list stay rejected even under `BRIDGE_MODE` (the DNS-rebinding guard).
- `CODEV_TOWER_KEY` — Explicit shared key (the Tower's 64-hex `local-key` value) for a client that does **not** share Tower's `~/.agent-farm/local-key` file — a host CLI/SDK reaching a Tower inside a container, or across a `BRIDGE_MODE` bind. Set the **same** value on Tower and every client (`export CODEV_TOWER_KEY=<key>`, Docker `-e CODEV_TOWER_KEY=…`, a systemd unit, a compose file). When set it is authoritative on that side (Tower expects it; clients present it); unset, the on-disk `local-key` file is used. This is the migration path for bridge clients — see the breaking-change note below.

**Authentication & `BRIDGE_MODE` (advisory GHSA-xvjp-7748-v88v):** Tower's local API enforces request authentication with a shared key (`~/.agent-farm/local-key`, or the `CODEV_TOWER_KEY` override). Under `BRIDGE_MODE` the key is **mandatory** — Tower refuses to start on a network-reachable bind if it cannot obtain one, and an unkeyed request is rejected with `401`. This fully protects the default **loopback** deployment: a page on another origin cannot read the key (same-origin policy), so it cannot drive the API. **On a non-localhost bind, though, the key is not by itself an access control against on-network peers** — the dashboard shell is served to any peer the `Host` guard admits and carries the key so that same-origin client can call the API, so a peer able to load the dashboard can obtain the key. Treat the **network as the security boundary** for a bridged Tower: run it only on a trusted network / inside container isolation, and **front it with TLS** (a non-localhost bind serves plain HTTP, so the key otherwise travels in cleartext). `CODEV_TOWER_ALLOWED_ORIGINS` narrows CORS/`Host` as defense-in-depth, not a substitute for network controls.

> **Breaking change (bridge/containerized deployments):** now that request authentication is enforced, a client reaching a bridged Tower must present the key. Clients that **share** Tower's `~/.agent-farm/local-key` file (same host, or a bind-mounted `~/.agent-farm`) keep working unchanged. A client that does **not** share the file — a host `afx`/SDK talking to a Tower in a container, or a client on another machine — will get `401` until you set `CODEV_TOWER_KEY` to the Tower's key on that client (and on Tower). Same-host/loopback use is unaffected.

#### afx tower stop

Stop the tower dashboard.

```bash
afx tower stop [options]
```

**Options:**
- `-p, --port <port>` - Port to stop (default: `CODEV_TOWER_PORT`, else 4100)

#### afx tower register

Register this tower with codevos.ai for remote access.

```bash
afx tower register [options]
```

**Options:**
- `--retry` - Try the cloud connection again now with this Tower's registration, keeping its waits: no new registration and no question. Says plainly when the Tower is not registered, and how the try ended. For a Tower that another Tower displaced, or that the service refused as rate limited or whose link flapped, once the cause is gone (the Tower page's **Try now** does the same)
- `--reauth` - Re-authenticate without changing tower name
- `--claim` - Take the name back from a disconnected tower you own, instead of registering as `<name>-2`
- `--headless` - Sign in with a code entered on any device (Issue #2108). The default when no browser can be opened here: an SSH session (`SSH_CONNECTION` or `SSH_TTY` set), or Linux with neither `DISPLAY` nor `WAYLAND_DISPLAY`
- `--no-headless` - Use the browser flow even when no browser seems available
- `--name <name>` - Tower name to register (1 to 64 characters), instead of being asked; not with `--reauth`, which keeps the saved name
- `--deny-coordinator` - Turn the account's coordinator off for this machine as it connects (Spec 2402), under the registration just written. Needs Tower running here: refused before sign-in when it is not
- `-p, --port <port>` - Tower port to signal after registration (default: `CODEV_TOWER_PORT`, else 4100)

**Description:**

Opens a browser to codevos.ai for authentication, then exchanges the token for an API key. If the browser callback times out, falls back to manual token paste. Writes credentials to `~/.agent-farm/cloud-config.json` and signals the running tower daemon to connect.

The cloud owns the tower's routing name (its slug, as in `/t/<slug>/`). When the requested name is taken it registers the tower as `<name>-2` and Tower stores and advertises that slug; the success message says so. With `--claim`, a name held by another of your towers that is not connected is taken over instead. A rename made in the cloud UI reaches Tower the next time the tunnel reconnects.

**Headless machines (`--headless`):** the CLI prints a link and a code (`Open <link> on any device and enter the code: BCDF-GHJK`), the person enters the code on Codev Cloud from any device and approves, and the CLI polls until then and registers as usual. If the cloud does not offer device sign-in yet, `--headless` stops and says so; when headless was only chosen because no browser could be opened, the CLI says so and runs the browser flow with its paste prompt shown at once: open the link on any device and paste the token from the address bar of the page it ends on.

**The account's coordinator (Specs 2125, 2402).** Connecting is the yes: connect asks nothing
about the coordinator, at a terminal or off one, and exits 0 once the connection is made. After the
key is written and Tower is signalled, it reads the peer listing with the new key and asks the
running Tower what the account's coordinator may do here, then prints one line:

```
The account's coordinator (mbp) may message every architect and the Machine Manager here and read this Tower. To turn it off for this machine: afx peer coordinator deny
```

With no coordinator named yet, the line begins `Your account has no coordinator yet. One named
later`. When this Tower is the coordinator it says `This Tower is your account's coordinator.`
When the running Tower cannot say (it is not running, is older than this command, or has not taken
up the new registration), the line says so and names `afx peer coordinator` and the turn-off
command. After a no recorded under this registration (`--reauth` keeps it), the line says the role
is turned off and names `afx peer coordinator allow`; when the switch reads off, it says that too.

`--deny-coordinator` turns the coordinator off under the registration just written, after Tower
takes it up. When the no could not be recorded, connect says the coordinator was not turned off,
names `afx peer coordinator deny`, and exits 1; the connection stands.

Whoever can sign in to your Codev Cloud account, or runs the service, chooses the account's
coordinator, and so reaches every architect and Machine Manager on every connected Tower. The
signed-in session can already open each connected Tower's page.

**Examples:**

```bash
# Register tower
afx tower register

# Re-authenticate existing registration
afx tower register --reauth

# Try the connection again now, after stopping a second Tower that shared the registration
afx tower connect --retry

# Re-register a machine and take its old name back from a stale, disconnected row
afx tower connect --claim

# Connect a headless machine: enter the printed code on any device
afx tower connect --headless --name lab-box

# Register and signal tower on custom port
afx tower register -p 4300
```

#### afx tower deregister

Remove this tower's registration from codevos.ai.

```bash
afx tower deregister [options]
```

**Options:**
- `-p, --port <port>` - Tower port to signal after deregistration (default: `CODEV_TOWER_PORT`, else 4100)

**Description:**

Calls the codevos.ai API to delete the tower, removes local credentials from `~/.agent-farm/cloud-config.json`, and signals the tower daemon to disconnect.

#### afx tower status

Show tower status: its build (as in [afx status](#afx-status), with the line when the installed build is not live) and its cloud connection.

```bash
afx tower status [options]
```

**Options:**
- `-p, --port <port>` - Tower port (default: `CODEV_TOWER_PORT`, else 4100)

**Description:**

Displays local tower status plus cloud registration details: the tower's slug and display name, ID, connection state, uptime, and the access URL built from the slug. If the tower daemon is not running, shows config-based info. The tower dashboard also includes a CloudStatus UI component showing this information.

While `tower.reportTime` is on, a **Time Reporting** block comes first (Issue #2113): that this Tower reports your time to Codev Cloud, when it last sent, how many blocks are still owed, and why it is not sending when it is not. Nothing is shown while it is off. See "Reporting your time to Codev Cloud" under `afx machine`.

A **Remote Messaging** block follows (Spec 1967): this Tower's name, the slug Codev Cloud gave it; whether remote messaging is on; and how many of your other Towers are online, from the last peer list. When this Tower is connected and is not itself the account's coordinator, it ends with the sentence saying what the coordinator may do here and why (Spec 2402): "The account's coordinator (now mbp) may message every architect and the Machine Manager here and read this Tower: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny".

If Codev Cloud rejects the tower's key after it had connected (the tower was deleted in the cloud, or its key was replaced by a newer registration), Tower stops retrying and marks the registration `deregistered` in `cloud-config.json`, keeping the credentials. Status reports it, as does the Tower home page. Run `afx tower connect` to register again.

**Environment Variables:**
- `CODEVOS_URL` - Override the codevos.ai server URL (default: `https://codevos.ai`). Useful for local development or staging environments.

---

### afx ide

Manage the Codev IDE server: a Codev-branded VS Code server-web build that Tower spawns, owns,
and forwards at the `/ide/` prefix. One server serves any folder. These commands drive Tower's
local-only `/api/ide` endpoint, so Tower must be running.

**Opening the IDE locally:** on the Tower page (`http://localhost:4100/`), every workspace,
architect and builder row of the Workspaces tab, and every row of the Attention tab, has a **Codev IDE** icon, enabled once an IDE
server is recorded (`afx ide start`) and otherwise shown disabled with the reason as its tooltip.
It opens the workbench, with the Codev sidebar, in a new tab at
`http://localhost:4100/ide/?folder=<absolute path>`: the workspace for a workspace, architect or
Attention row, and the builder's worktree for a builder row. A workspace's dashboard has the same
**Open IDE** link. No Codev Cloud session or hand-built URL is needed. The icon (or link) sets a
browser-session cookie scoped to `/ide`, so after the first click that browser can also open or
reload `http://localhost:4100/ide/?folder=<absolute path>` directly. A browser that has not used
either gets `401` there. Use the same host the dashboard is on: a
cookie set on `localhost` is not sent to `127.0.0.1`.

**Trust notes for the `/ide` session cookie:**
- It is a **full-trust credential for this machine**, scoped by route, not by capability: the
  workbench it opens has terminals and file access. Treat it like the Tower key.
- Only a page that already holds the Tower key can get one (`POST /api/ide/session` requires the
  key header and is blocked over the cloud tunnel). Tower accepts it only under `/ide`, refuses it
  on requests initiated by another origin (including other `localhost` ports), and never forwards
  it to the IDE server, which still requires its own connection token.
- Revocation is rotating the local key (delete `~/.agent-farm/local-key` and restart Tower, or
  change `CODEV_TOWER_KEY`); every keyed client re-keys. There is no finer revocation.
- Never build a `?tkn=` URL by hand (for example `http://127.0.0.1:8200/ide/?tkn=…`): it puts the
  IDE server's own token in the browser's cookie jar for 7 days, for every `localhost` port,
  and the IDE server does no Origin check on it. Use the IDE icon or the Open IDE link; Tower hands the
  workbench its token without a cookie, replaces any stale browser copy, and issues a fresh
  token every time it starts the IDE server.
- Tower's loopback trust boundary is the single-user machine; on a multi-user host another local
  user can reach Tower's listener and, via the `/ide` session cookie, can collect and replay this
  machine's IDE credential if you browse to their localhost port under `/ide`. Do not use the Open
  IDE path on shared hosts.

**Install:** `npm i -g @cluesmith/codev @cluesmith/codev-ide` (or `afx ide install` for the
second package). `@cluesmith/codev` carries the Codev sidebar extension; `@cluesmith/codev-ide`
carries the server binary `codev-ide-server` for your platform.

#### afx ide install

Install the IDE server package.

```bash
afx ide install
```

Runs `npm i -g @cluesmith/codev-ide` in your shell with npm's output shown, and exits with npm's
status. On success it reports the server it now finds and its version. Running it again upgrades
the server in place; a server that is already running keeps the old version until it is
restarted (`afx ide stop && afx ide start`).

#### afx ide start

Find the server and ask Tower to spawn it.

```bash
afx ide start [options]
```

**Options:**
- `--server-path <path>` - Path to the `codev-ide-server` binary (overrides discovery)
- `-p, --port <port>` - Port the server listens on (default: 8200, loopback only)

**Discovery** (without `--server-path`), first match wins:
1. `codev-ide-server` on `PATH`
2. `@cluesmith/codev-ide` installed next to the running `@cluesmith/codev`
3. `@cluesmith/codev-ide` under `npm root -g`

Discovery runs in the CLI, in your shell's environment, because Tower is a long-running daemon
whose `PATH` may predate the install. When nothing is found the command exits 1 without
contacting Tower and names `afx ide install` and `--server-path`. A `--server-path` that does
not exist fails the same way.

**What Tower does on every start, before spawning:**
1. **Version check.** Runs `codev-ide-server --version` and refuses a server older than the
   minimum Tower supports, naming the installed version, the minimum, and the upgrade command.
2. **Sidebar install.** Installs the sidebar vsix embedded in `@cluesmith/codev` into
   `~/.agent-farm/ide-extensions` with the server's own `--install-extension`. Skipped when that
   version is already installed. Other extensions in the directory are left alone. If the
   installed codev package has no embedded sidebar, Tower warns and starts the server without it.
3. **Spawn** with `--extensions-dir ~/.agent-farm/ide-extensions`.

A failed check or install refuses the start and leaves any running server untouched. The first
start can take a minute or more.

The server loads extensions only from `~/.agent-farm/ide-extensions`, so anything installed into
its default extensions directory is no longer loaded. Install additional extensions there:
`codev-ide-server --install-extension <id-or-vsix> --extensions-dir ~/.agent-farm/ide-extensions`.

If a server is already live on the port, `start` adopts it rather than killing it. When that
server predates the current start (a different binary, an older sidebar, or a server started
before this feature), the command prints a restart hint: `afx ide stop && afx ide start`.

On success it prints the prefix, port, PID, server version, and sidebar version.

#### afx ide stop

```bash
afx ide stop
```

Stops the server and clears Tower's record. Reports when no server was running.

#### afx ide status

```bash
afx ide status
```

Shows the prefix, port, server path, server version, extensions directory, sidebar version,
and whether the process is live. Records written before this feature
show `unknown` for the version and extensions fields.

**Files:**
- `~/.agent-farm/ide-server.json` - Tower's record of the running server
- `~/.agent-farm/ide-extensions/` - Tower-owned extensions directory (mode 0700)
- `~/.agent-farm/ide-connection-token` - Token guarding direct access to the server port (regenerated on every IDE server start)

---

### afx cron

Manage scheduled tasks defined as YAML files in `.af-cron/` at the workspace root. The Tower scheduler loads these every tick, runs due commands, and delivers messages through the normal send pipeline.

```bash
afx cron list                   # List all cron tasks
afx cron status <name>          # Check task status
afx cron run <name>             # Run immediately
afx cron enable <name>          # Enable
afx cron disable <name>         # Disable
```

There is NO `afx cron add` — create YAML files in `.af-cron/` directly.

A workspace imported with `afx workspace import` runs none of its tasks, `@startup` ones included,
until `afx workspace cutover`: `afx cron list` shows each as `held: copy until cutover`.

**Task YAML format:**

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

**Condition environment:** `condition` is a JavaScript expression evaluated with two variables in scope:

- `output` (string) — the command's trimmed output
- `exitCode` (number) — `0` on success, the command's exit code on non-zero exit, `124` on timeout, `-1` on spawn failure

With a `condition`, the message is delivered exactly when the expression evaluates truthy — including on failed runs, so `condition: "exitCode != 0"` alerts when the command fails. Without a `condition`, the message is delivered only when the command exits 0.

The command runs through the platform shell — `/bin/sh` on macOS/Linux, `cmd.exe` on Windows. cmd.exe does not treat single quotes as quotes, so quote arguments with double quotes (`\"` for a quote inside one, e.g. `--jq "select(.conclusion == \"failure\")"`). But cmd.exe still counts every `"` as a quote toggle, so the text *between* an escaped `\"…\"` pair is unquoted to it: keep shell metacharacters (`|`, `&`, `<`, `>`, `^`) out of inner strings, and put anything that needs them in a script. A condition is evaluated on failed runs too, so a condition that inspects `output` should also require `exitCode == 0` — otherwise the command's own error text (tool missing, not authenticated, offline) reads as the alert.

---

### afx db

Database debugging and maintenance commands.

#### afx db dump

Export all tables to JSON.

```bash
afx db dump [options]
```

**Options:**
- `--global` - Dump global.db instead of project db

#### afx db query

Run a SELECT query.

```bash
afx db query <sql> [options]
```

**Options:**
- `--global` - Query global.db

**Example:**

```bash
afx db query "SELECT * FROM builders WHERE status = 'implementing'"
```

#### afx db reset

Delete database and start fresh.

```bash
afx db reset [options]
```

**Options:**
- `--global` - Reset global.db
- `--force` - Skip confirmation

#### afx db stats

Show database statistics.

```bash
afx db stats [options]
```

**Options:**
- `--global` - Show stats for global.db

---

## Configuration

Customize commands via `.codev/config.json` (project root):

```json
{
  "shell": {
    "architect": "claude --model opus",
    "builder": "claude --model sonnet",
    "shell": "bash"
  }
}
```

`shell.architect` and `shell.builder` are the workspace's defaults. To run one agent on another
harness, model or mode, define a profile and start the agent with `--profile` (see
[afx profiles](#afx-profiles)).

### Porch Gate Artifact Auto-Open

When Porch requests a specification, plan, or review gate, it automatically
opens the phase artifact in Tower. This is enabled when the setting is unset or
`true`. Set `porch.autoOpenArtifacts` to `false` to prevent that automatic
`afx open` action:

```json
{
  "porch": {
    "autoOpenArtifacts": false
  }
}
```

This setting controls only Porch's automatic gate artifact opens. A manual
`afx open <path>` still creates a Tower file tab and follows the dashboard's
normal focus behavior.

You can set the preference globally in `~/.codev/config.json`, for the team in
the project's committed `.codev/config.json`, or per engineer and project in
the gitignored `.codev/config.local.json`. Project settings override global
settings, and project-local settings override both.

When the main workspace has `.codev/config.local.json`, Agent Farm copies it
into each builder during spawn and `afx setup`. The builder receives a managed
regular-file snapshot rather than a write-through symlink, so builder edits
cannot change the main workspace's personal config. Running `afx setup` again
refreshes the snapshot from the main workspace.

### Inbox retention and escalation

`afx send`'s inbox (Spec 1313) has two Tower-global knobs under a `mailbox` key in
`~/.codev/config.json`:

```json
{
  "mailbox": {
    "retentionDays": 30,
    "escalationSeconds": 60
  }
}
```

- `mailbox.retentionDays` (default `30`) — how long a **terminal** inbox row (delivered, superseded, or dismissed) is retained before Tower prunes it. **Held** rows are never pruned — they persist until they deliver, are superseded, or are dismissed via `afx inbox`.
- `mailbox.escalationSeconds` (default `60`) — how long a row may stay **held** before it crosses the escalation age. At that point the drainer marks the row `escalated`, emits the escalation broadcast, and moves the dashboard / VSCode held-count indicator into its attention state. This is **visibility only** — crossing the escalation age never triggers delivery (there is no force path; a held message still delivers only onto a verified-empty prompt).

Both are Tower-global (they apply to the whole Tower; a project's config and a synced framework's are not read for them) and optional — omit them to use the defaults above.

### Remote messaging limits

Messages from your other Towers (Spec 1967) are bounded at Codev Cloud and again at the receiving
Tower. This Tower's own limits sit under a `peer` key in `~/.codev/config.json`, as `mailbox` does:

```json
{
  "peer": {
    "limits": {
      "acceptedPerPeerPerMinute": 30,
      "undeliveredPerPeer": 50,
      "waitingPerPeer": 50
    },
    "recordRetentionDays": 30
  }
}
```

- `peer.limits.acceptedPerPeerPerMinute` (default `30`) — messages accepted from one peer in a minute; more are refused as rate limited.
- `peer.limits.undeliveredPerPeer` (default `50`) — messages from one peer accepted here and not yet delivered; past it, more are refused.
- `peer.limits.waitingPerPeer` (default `50`) — messages from here waiting on this Tower for one peer; past it, a send to that peer is refused.
- `peer.recordRetentionDays` (default `30`, and never less) — how long the record of attempts (`afx peer log`) is kept.

Each limit is a whole number of at least 1; a value that is not is reported, naming its key.
`afx peer limits` shows the limits in force, and Codev Cloud's, which cannot be changed from a
Tower.

### Attention tab

Turn the tab on with `afx attention init`. It creates the decisions file from its template, prints where it went, and gives the one sentence to tell the main architect: "Route everything that needs my attention through the decisions file: decisions, tasks, things to see and problems." It refuses a file that already exists, because that file holds the owner's rulings, and a path outside the workspace. `--path <file>` creates another file, relative to the workspace root; the tab shows it once `dashboard.decisionsFile` names it.

When a workspace has a pending-decisions file, the dashboard shows an **Attention** tab (Spec 1819; the Decisions tab before Spec 2209), with the number of items waiting on the owner beside its name. The tab is a view of that file. Each item under `## Open` is one of four kinds, named by a `**Kind:**` line under its heading: a **decision** to make, a **task** only the owner can do, **information** to see, or an **operational** problem with the running system; an item without the line is a decision. The items are grouped by kind (Operational, Tasks, Decisions, Information), each becoming a card the owner answers by choosing (Issue #2431). Its words are stacked, each a full-width button with its meaning under it, in two columns from 900 px wide (Issue #2443). On a decision or an operational item the first word, the recommended one, is marked `Recommended`. The page never chooses a word (Issue #2439): not the recommended one, and not a task's or an information item's only word. Pressing a chosen word again takes it back. Under the words is one box, "Your own answer, a note, or a question" ("Your own answer, or a note" where nobody can be asked). One button sends, and its words are what it sends: `Send “accept”` once a word is pressed, with the box's text as its note; `Send my own answer` for the box's text alone; `Choose a word or type your answer`, which only puts the focus in the box, while there is neither; or `Type your answer` on an item that lists no word. Pressing a word only chooses it: nothing but that button, or Ctrl or Cmd with Enter in the box, sends, and no path sends a word the owner did not press. Sending writes the chosen word, then the box's text, on the lines right after the item's `**Your word:**` line, exactly as the owner would type them, and changes nothing else. The page then says what went and how many items still wait, and, unless the owner has moved on, the next card takes the focus. While the request is out the button reads `Sending…`. If no answer comes back (the connection dropped, or nothing within 30 seconds), the card says "It is not known whether this was sent." and offers **Read again**, which reads the file and sends nothing: the card is done if the word is there, and live again, with its word and text as they were, if the item is still open. The page never sends a word twice by itself. `## Ruled` is shown below as a collapsed, read-only list under the label "Closed". An image in an item's markdown shows inline: a relative path is read from the decisions file's directory (keep the files in `decision-assets/` beside it), a `/`-rooted one from the workspace root, and only PNG, JPEG, GIF, WebP and SVG files up to 10 MB inside the workspace are shown; any other image appears as its alt text and path, marked not loaded. While the tab is open it re-reads the file every 2 seconds, so edits made elsewhere appear without a reload, and an unsent draft survives them.

**Questions.** Beside its send button, every open item that takes a word has **Ask its architect**, which sends what is in the card's one box as a question to the architect that owns it, named by the item's id (`web` on `web-4`), or the hub when no architect of that name is registered (Issue #2439). It sends no word: the word chosen stays chosen. With the box empty it only puts the focus in the box; once the question has gone the box is empty and the question shows on the item; a refusal shows under the box and the text stays. While a question or a word is being sent, both buttons do nothing and the box is read-only. An item that takes no word but can be asked (a kind the tab does not know, say) has a box of its own, "Ask web", with its own Ask; where nobody can be asked, the card says why and has no Ask. The question goes through the inbox and its gate, under a `[USER via Attention tab]` header, as `QUESTION <id> #<n>: <title>` with the owner's words quoted after `> ` and the command that answers it, [`afx attention answer`](#afx-attention-answer). Asking never touches the file or the word on the card, and can be done any number of times. Each question shows on the item with its state (waiting for the answer, not yet delivered and why, or dismissed) and, once answered, its answers. The file is not the only state: Tower keeps the questions and answers in its database, under the workspace and the item's id, and they survive a restart and a rewrite of the item. [`afx attention show`](#afx-attention-show) prints them, also once the item has closed.

**History.** Tower keeps each item's full text, rulings and closing line, and every request (Spec 2303). No page shows them: [`afx attention history`](#afx-attention-history) lists what is over, and `afx attention show` prints a closed item as it was.

**Requests.** At the top of the view, the owner can send the workspace's `main` architect a request ("Ask <workspace>'s main architect"); on the machine's landing page, for a running workspace they choose. A request is not an item and never enters the file: Tower keeps it as a thread of its own under an id it makes, `request.` and eight hex characters (`afx attention lint` reports an item whose id takes that prefix). It reaches `main` through the inbox and its gate as `REQUEST <request-id> #1 from the owner`, with the owner's words quoted after `> ` and the command that answers it. `main` answers with [`afx attention answer`](#afx-attention-answer), and asks the owner anything back inside its answer; the owner replies in the request's card, and each reply is the next number. One whose last entry is an answer counts as waiting on the owner, and shows in a Requests group above the items; so does one whose message was dismissed from the inbox, which says "main did not get it" until the owner asks again or ends it. One `main` is still answering, or whose message is still on its way, does not: it counts as responding, shown beside the waiting count wherever that count is ("2 waiting · 1 responding", each only when it is not zero), and it shows in a Responding group below the items, saying "main is responding" (#2295). When an answer arrives, any answer, it moves from responding to waiting by itself. The owner ends a request with Done; if `main` still owed an answer, it is sent `DONE <request-id>: the owner ended this request; no answer is needed.` [`afx attention requests`](#afx-attention-requests) lists the open ones.

**Tracking.** Beside Done, the owner can press Track (Spec 2299): the request leaves the open list, and every count of what waits on them, for a collapsed Tracking group under it, and the machine's Machine Manager is sent one line through its inbox to follow what comes of it. The request stays open: its card in the group keeps its thread, the reply box and Done, and `main` answers it as before. An answer brings it back to the open list, marked Tracked. Done on a request that was ever tracked sends the Machine Manager a line to stop. [`afx attention tracked`](#afx-attention-tracked) prints every tracked request on the machine with its thread, and [`afx attention track`](#afx-attention-track) tracks one from a terminal.

**On ice.** Beside Ask its architect, the owner can press **Put on ice** on an open item, until they say or until a date (Spec 2496); **Put on ice…** above the open list does the same for every open item of one architect or one workspace. The item is parked, not answered: it leaves the open list and every count of what waits on the owner for an **On ice** list under it, each row with since when and until when, and **Bring back**. A dated one comes back by itself at its date. It can still be read and answered there, which brings it back answered. Its architect is told once each way (`ON ICE <id>` and `OFF ICE <id>`), and does not act on it or withdraw it. [`afx attention ice and unice`](#afx-attention-ice-and-unice) do the same from a terminal, on the owner's word.

**Stuck terminals.** Above everything else, a Stuck group lists each terminal that cannot go on without a person (Spec 2294): an agent at a screen Tower recognises (such as Claude Code's account dialog, or folder trust), one that shows no input box while a message waits for it, one that reported a permission prompt or a question, and one whose messages have been held past the time Tower reports. Each says which agent, for how long, why, what to do there and, for a recognised screen, what its choices do, with **Open**. Open shows that agent's session: on the workspace's own page its tab; on the machine's landing page the live session unfolded under its card, its terminal first, the rest of the list above and below, and Open turned into Close, which folds it (Issue #2401). An item appears and goes by itself, within seconds of its cause, and nothing about it is in the decisions file. How many there are is said wherever the waiting count is ("2 waiting · 1 stuck · 1 responding", each only when it is not zero). The tab itself still needs a decisions file; the landing page lists the stuck terminals of every running workspace, with a file or without one. Two things make no item. Tower looks for an input box only while a message waits for that agent, so a terminal left at an open panel with none waiting is not listed. And Tower remembers reported prompts in memory only, so after a Tower restart an agent still at a permission prompt is not listed until it reports again or a message for it is held; a recognised screen is read off the terminal and is listed either way.

**Notifications.** On the machine's landing page, the Attention tab ends with a line, "Notifications in this browser", which says whether this browser shows the owner's notifications ([`afx notify`](#afx-notify)) and offers **Turn on notifications in this browser**. The browser asks for permission on that press only, never when the page loads. Once on, it says "Notifications show in this browser while this page is open in a tab."; otherwise it says why not: the browser blocks them for this page, cannot show any from a page, or the page is neither https nor on the computer Tower runs on. It also says when the Machine Manager is not listening, is off, or is not told of changes. Tower keeps which browsers are on, by a random id each browser keeps; a browser not seen for 30 days leaves the list. Tower's other events (a builder started, a message held too long, whatever a script sends to `POST /api/notify`) show only as the page's short message, never as a browser notification: before Spec 2296 every open Tower page showed each one as both.

The file's format and the process around it are in [`decision-protocol.md`](../decision-protocol.md): one hub architect, `main`, is the only agent that edits the file, other architects send it their items, and the hub relays each word. The tab reads exactly the item format that document describes.

The file is `codev/state/pending-decisions.md` unless `dashboard.decisionsFile` names another:

```json
{
  "dashboard": {
    "decisionsFile": "codev/state/pending-decisions.md"
  }
}
```

- **Relative to the workspace root.** An absolute path, or anything but a non-empty string, is a configuration error: the tab does not appear, and Tower logs the error once.
- **Inside the workspace.** The path is resolved with symlinks followed on every read and write, and a path that leads outside the workspace (directly, through `..`, or through a symlink) is refused. A symlinked decisions file keeps its link: the ruling is written to its in-workspace target.
- **Layers.** Like the other settings, it can be set globally in `~/.codev/config.json`, for the team in the project's `.codev/config.json`, or per engineer in `.codev/config.local.json`. Project settings override global ones, and project-local settings override both.

The tab appears once the file exists (within about 5 seconds of a change to the setting), and then stays for the page session: if the file is deleted while the tab is open, the tab says so and keeps any unsent draft. A reload of a workspace without the file shows no tab. A word sent is refused, with Tower's reason on the card and the word and note kept, when the item has changed or been ruled since the tab showed it. Tower applies one write to a file at a time and replaces the file atomically (a temporary file renamed over it).

After each ruling is written, Tower tells the workspace's hub architect, the one named `main`, in one message delivered like an `afx send architect`: `RULED <id>: <word>`, or `ANSWERED <id> in the owner's own words:` for words sent without a word (Issue #2443), with the words on the lines after it, under a `[USER via Attention tab]` header. Like any message it waits for a clear prompt, and it waits for `main` to come back if `main` is not running. A workspace with no architect named `main` gets no notice: Tower logs a warning naming the workspace and does not pick another architect. A failed send is logged and leaves the ruling as written: the file is still the source of truth for every word, and a ruling typed into the file by hand reaches the hub only when it scans the file.

### Language-Agnostic Porch Checks

By default, porch protocol checks use `npm run build` and `npm test`. Non-Node.js projects can override these via the `porch.checks` section in `.codev/config.json`:

```json
{
  "porch": {
    "checks": {
      "build": { "command": "cargo build" },
      "tests": { "command": "cargo test" },
      "e2e_tests": { "skip": true }
    }
  }
}
```

**Override fields:**
- `command` — Replace the protocol's check command with a custom shell command
- `cwd` — Override the working directory for this check (relative to project root)
- `timeout_ms` — Kill the check after this many milliseconds (default 5 minutes; a protocol.json check can set it too). On timeout porch kills the check's whole process tree
- `skip: true` — Omit this check entirely (for checks that don't apply to your project)

Porch logs a visible warning for each overridden or skipped check so the change is always visible.

**Examples by language stack:**

Python (uv + pytest):
```json
{
  "porch": {
    "checks": {
      "build": { "command": "uv run pytest --co -q" },
      "tests": { "command": "uv run pytest" },
      "build_succeeds": { "command": "uv run pytest --co -q 2>&1" },
      "tests_pass": { "command": "uv run pytest 2>&1" },
      "e2e_tests": { "skip": true }
    }
  }
}
```

Rust (cargo):
```json
{
  "porch": {
    "checks": {
      "build": { "command": "cargo build" },
      "tests": { "command": "cargo test" },
      "build_succeeds": { "command": "cargo build 2>&1" },
      "tests_pass": { "command": "cargo test 2>&1" },
      "e2e_tests": { "skip": true }
    }
  }
}
```

Go:
```json
{
  "porch": {
    "checks": {
      "build": { "command": "go build ./..." },
      "tests": { "command": "go test ./..." },
      "build_succeeds": { "command": "go build ./... 2>&1" },
      "tests_pass": { "command": "go test ./... 2>&1" },
      "e2e_tests": { "skip": true }
    }
  }
}
```

**Notes:**
- Check names must match exactly the names defined in the protocol's `checks` section (e.g., `build`, `tests`, `e2e_tests`, `build_succeeds`, `tests_pass`)
- Unknown check names in the override emit a yellow warning (typo detection)
- Overrides in `.codev/config.json` survive `codev update` — they are not in `protocol.json`
- Skipping a `phase_completion` check (e.g., `build_succeeds`, `tests_pass`) removes that gating condition; it does NOT auto-pass

---

## Files

| File | Description |
|------|-------------|
| `.agent-farm/state.db` | Project runtime state (SQLite) |
| `~/.agent-farm/global.db` | Global port registry (SQLite) |
| `.codev/config.json` | Project configuration |

---

## Environment Variables

Codev reserves the `CODEV_*` prefix. Tower injects these variables into the architect terminals it starts; users should not set them manually.

| Variable | Set by | Read by | Purpose |
|----------|--------|---------|---------|
| `CODEV_ARCHITECT_NAME` | Tower (at architect-terminal start) | `afx spawn` | Identifies the spawning architect so each new builder records `spawnedByArchitect` on its row. Defaults to `main` when absent (i.e., `afx spawn` was invoked outside any architect terminal). Spec 755. |
| `TOWER_ARCHITECT_CMD` | User (optional) | Tower (at architect-terminal start) | Overrides the command of every architect on the workspace default, and is never recorded; an architect on a profile or a one-off ignores it. For CI and testing. |

---

## See Also

- [codev](codev.md) - Project management commands
- [consult](consult.md) - AI consultation
- [overview](overview.md) - CLI overview
