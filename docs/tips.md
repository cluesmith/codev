# Codev Tips & Tricks

Practical tips for getting the most out of Codev and Agent Farm.

## Skip Permission Prompts

Add `--dangerously-skip-permissions` to your `.codev/config.json` to reduce permission prompts:

```json
{
  "shell": {
    "architect": "claude --dangerously-skip-permissions",
    "builder": "claude --dangerously-skip-permissions"
  }
}
```

**Warning**: Only use this in development environments where you trust the AI's actions.

## Resume After a Crash

If the Architect or a Builder crashes, you can pick up where you left off using Claude Code's `/resume` command:

```
/resume
```

This restores the previous conversation context so you don't lose progress.

## Run Consultations in Parallel

When running 3-way reviews, launch all consultations in parallel:

```bash
consult -m gemini --protocol spir --type pr &
consult -m codex --protocol spir --type pr &
consult -m claude --protocol spir --type pr &
wait
```

This runs all three in the background simultaneously, saving significant time.

## Watch Consultations in Real-Time

By default, the `consult` command runs in the background. If you want to watch a consultation happen in the dashboard terminal:

```
afx consult -m gemini --protocol spir --type spec
```

Instead of:
```
consult -m gemini --protocol spir --type spec
```

The `afx consult` variant runs in a visible dashboard terminal so you can observe the model's analysis.

## Quick Builder Spawning

Spawn a builder directly from an issue number:

```bash
afx spawn 42 --protocol spir
```

The builder gets its own isolated git worktree, automatically receives the spec and plan context, and starts implementing immediately.

## Stage-Specific Reviews

Use the `--type` flag to get focused review prompts for each stage:

```bash
consult -m gemini --protocol spir --type spec           # Specification review
consult -m codex --protocol spir --type plan            # Plan review
consult -m claude --type integration --issue 42         # PR integration review
```

Available types: `spec`, `plan`, `impl`, `pr`, `phase`, `integration`

## Mediated Reviews (Faster 3-Way)

For large PRs, prepare context upfront and pass it to consultants:

```bash
# Prepare a summary of changes
cat > /tmp/overview.md << 'EOF'
## PR Summary
- Added user authentication
- Modified 5 files
- Key changes: JWT tokens, middleware
EOF

# Run parallel mediated reviews (~30-60s vs 2-4min)
consult -m gemini --protocol spir --type pr --context /tmp/overview.md &
consult -m codex --protocol spir --type pr --context /tmp/overview.md &
consult -m claude --protocol spir --type pr --context /tmp/overview.md &
wait
```

## Custom Templates

Codev templates (protocols, roles, etc.) can be customized by editing files in your local `codev/` directory. Local files always take precedence over the embedded skeleton.

For example, to customize the consultant role:
```bash
# Edit directly - the file already exists in your project
vim codev/roles/consultant.md
```

## Remote Access

Access Agent Farm from any device via cloud connectivity:

```bash
afx tower connect
```

Register your tower with [codevos.ai](https://codevos.ai) for secure remote access from any browser.

Connecting also lets your account's coordinator (the Tower Codev Cloud names as coordinator, now or later) message every architect and the Machine Manager on this Tower and read it. Nobody is asked: connect says so in one line. Anyone may turn it off for one machine with `afx peer coordinator deny`; turning it back on (`afx peer coordinator allow`) is a person's decision. Whoever can sign in to your Codev Cloud account, or runs the service, chooses the account's coordinator, and so reaches every architect and Machine Manager on every connected Tower.

## Non-Node.js Projects

Configure porch checks for your language stack in `.codev/config.json`:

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

Works with Python (uv/pytest), Rust (cargo), Go, and any language with a build/test command.

## Safe Branch Management

Builders work in isolated git worktrees. Their changes don't affect your main branch until they create a PR and you merge it.

## Troubleshooting

### Workspace Won't Start

```bash
afx workspace stop    # Kill any orphaned processes
afx workspace start   # Fresh start
```

### Orphaned Sessions

If things are really stuck, restart Tower:

```bash
afx tower stop    # Stop Tower and all shellper sessions
afx tower start   # Fresh start
```

### Port Conflicts

All workspaces share one Tower on port 4100; there are no per-project port allocations to list or
clean up. If another process holds 4100, stop it and run `afx tower start`.

### Database Inspection

View the Agent Farm database state:

```bash
afx db dump           # Dump local project database
afx db dump --global  # Dump global port registry
afx db stats          # Show database statistics
```

### Advanced: Architect Knows the Internals

The Architect agent has detailed knowledge of the Agent Farm UI internals, including the Shellper session manager and Tower dashboard. You can ask it to do interesting things like:
- Debug terminal rendering issues
- Inspect shellper session state
- Create custom dashboard configurations
- Manage builder lifecycle
