# Codev CLI Command Reference

Codev provides five CLI tools for AI-assisted software development:

| Tool | Description |
|------|-------------|
| `codev` | Project setup, maintenance, and framework commands |
| `afx` | Agent Farm - multi-agent orchestration for development |
| `porch` | Protocol orchestrator - drives each protocol's state machine |
| `consult` | AI consultation with external models (Gemini, Codex, Claude) |
| `team` | Team coordination - manage members and messages |

## Quick Start

```bash
# Create a new project
codev init my-project

# Or add codev to an existing project
codev adopt

# Check your environment
codev doctor

# Start the workspace
afx workspace start

# Consult an AI model about a spec
consult -m gemini --protocol spir --type spec
```

## Installation

```bash
npm install -g @cluesmith/codev
```

This installs all five commands globally: `codev`, `afx`, `porch`, `consult`, and `team`.

## Command Summaries

### codev - Project Management

| Command | Description |
|---------|-------------|
| `codev init [name]` | Create a new codev project |
| `codev adopt` | Add codev to an existing project |
| `codev bootstrap-docs` | Draft the governance docs from an existing codebase |
| `codev doctor` | Check system dependencies |
| `codev update` | Update codev templates and protocols |
| `codev import <source>` | AI-assisted protocol import from other projects |
| `codev check pr <N>` | Read-only merge readiness of a PR: head, state, mergeability, trial merge, CI on the code, attribution, watched files, size, files to read |
| `codev check deploy <N>...` | Read-only: whether merged PRs reached the deploy branch and the latest green deploy run |
| `codev check worktree <id\|path>` | Read-only: whether removing a builder worktree would lose data, and whether its PR is finished |

See [codev.md](codev.md) for full documentation.

### afx - Agent Farm

| Command | Description |
|---------|-------------|
| `afx workspace start` | Start the workspace |
| `afx workspace stop` | Stop all agent farm processes |
| `afx workspace setup` | Clone a repository and launch it as a workspace |
| `afx workspace remove` | Remove a stopped workspace's directory and Tower's records of it (dry run unless `--yes`); `--records-only` forgets an entry at a protected place, touching nothing on disk (a person's act) |
| `afx workspace export` | Write one archive of a workspace, its Tower records and its agents' conversations, to move it to another machine |
| `afx workspace import` | Put an exported workspace on this machine at the same path; it is a copy until cutover (`--dry-run` writes nothing) |
| `afx workspace cutover` | Make an imported copy the live workspace on this Tower (Codev never touches the original) |
| `afx spawn` | Spawn a new builder (`--max-load <n>` refuses with exit 75 while the machine is loaded) |
| `afx status` | Show status of all agents |
| `afx machine` | How the machine stands: load, memory, disk, workspaces, harnesses |
| `afx manager` | The Machine Manager, the machine's own agent: status, attach, start, stop, restart |
| `afx notify` | Notify the owner on the Tower pages they have open; the Machine Manager's, by the owner's rules |
| `afx cleanup` | Remove a finished builder's worktree and local branch, or keep them and name every reason |
| `afx hold` / `afx unhold` | Record, or lift, that a builder worktree is in use, so cleanup keeps it |
| `afx send` | Send instructions to a builder (`--message-file`, opt-in `--exit-code`, safe `--retry`) |
| `afx inbox` | List/show/release/dismiss held (undelivered) messages |
| `afx peer` | Messaging between your own Towers through Codev Cloud: the switch, grants, your other Towers |
| `afx open` | Open file annotation viewer |
| `afx shell` | Spawn a utility shell |
| `afx tower` | Cross-project dashboard |

See [agent-farm.md](agent-farm.md) for full documentation.

### porch - Protocol Orchestrator

| Command | Description |
|---------|-------------|
| `porch next [id]` | Emit the next tasks as JSON (the strict-mode loop) |
| `porch done [id]` | Signal the current phase complete: run its checks and advance |
| `porch status [id]` | Show project protocol status |
| `porch progress [id] <percent>` | Record the builder's own estimate of how far along the project is (0, 10, … 100), set at each phase and before each message to the architect; commits nothing |
| `porch approve <id> <gate> --a-human-explicitly-approved-this` | Record a human's gate decision (run by the builder, after the architect relays it) |
| `porch pending` | List live pending gates across projects (stale records on finished/advanced projects, and gates whose PR the forge reads merged or closed, hidden; a failed read is listed with `PR state not checked: <reason>`; `--all` shows every record as filed) |
| `porch verify <id> --ask "reason"` | Record the architect's ask for the human's `verify-approval` (SPIR/ASPIR); unasked, verify is recorded as not requested |
| `porch verify <id> --skip "reason"` | In the verify phase, on the human's word: finish verify without `verify-approval` |
| `porch repair [--apply]` | List records stranded by the old merge order (written after the merge, so never on the default branch) and their repair; `--apply`, a human's act, commits them on a branch for a PR |
| `porch -C <dir> <command>` | Run any command as if porch was started in `<dir>`, like `git -C` — no `cd` into a builder worktree. Grants nothing: `approve` still needs its flag. |

Porch drives every protocol's state machine (SPIR, ASPIR, AIR, BUGFIX, PIR, MAINTAIN, RESEARCH, EXPERIMENT). `afx spawn` starts builders in strict mode, where the builder runs the `porch next` / `porch done` loop; soft-mode builders follow the protocol document themselves.

### consult - AI Consultation

| Command | Description |
|---------|-------------|
| `consult -m <model> --prompt "text"` | General consultation |
| `consult -m <model> --protocol spir --type spec` | Protocol-based review |
| `consult stats` | View consultation statistics |

See [consult.md](consult.md) for full documentation.

### team - Team Coordination

| Command | Description |
|---------|-------------|
| `team list` | List team members |
| `team message <text>` | Post a message to the team log |
| `team update` | Post hourly activity summary |
| `team add <handle>` | Scaffold a new team member file |

See [team.md](team.md) for full documentation.

> **Note**: `afx team` commands still work but are deprecated. Use `team` directly.

## Global Options

All codev commands support:

```bash
--version    Show version number
--help       Show help for any command
```

## Configuration

Customize agent-farm commands via `.codev/config.json` (project root):

```json
{
  "shell": {
    "architect": "claude --model opus",
    "builder": "claude --model sonnet",
    "shell": "bash"
  }
}
```

## Related Documentation

- [SPIR Protocol](../protocols/spir/protocol.md) - Multi-phase development workflow
- [Architect Role](../roles/architect.md) - Architect responsibilities
- [Builder Role](../roles/builder.md) - Builder responsibilities
