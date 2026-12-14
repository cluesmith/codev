# consult - AI Consultation CLI

The `consult` command provides a unified interface for AI consultation with external models (Gemini, Codex, Claude, Hermes). It operates in three modes: general (ad-hoc prompts), protocol-based (structured reviews), and stats.

## Synopsis

```
consult -m <model> [options]
consult stats [options]
```

## Required Option

```
-m, --model <model>    Model to use (required for all modes except stats)
```

## Model Selection Options

```
--model-id <id>        Override the provider model id for THIS invocation
```

`-m/--model` picks the **lane** (`claude`, `codex`, `gemini`, `hermes`); `--model-id` picks the
**model that lane runs**. The two are independent — see [Configuration](#configuration) for setting
an id persistently instead.

```bash
consult -m codex --model-id gpt-5.6-sol --prompt "Review this design"
```

- **Precedence**: `--model-id` > `consult.models.<lane>` > the lane's shipped default.
- **Supported lanes**: `claude`, `codex`, `gemini`. Using it with `hermes` is an **error**, not a
  silent no-op — `hermes chat -q` has no model selector, so accepting the flag there would mean
  ignoring it.
- **Validation is syntax-only.** Whether the id exists is the provider's call; a rejection fails
  loudly with no fallback to the default. See
  [the fail-fast contract](#the-fail-fast-contract-and-where-it-stops).

## Models

| Model | Alias | Backend | Shipped default model id | Notes |
|-------|-------|---------|--------------------------|-------|
| `gemini` | `pro` | Antigravity CLI (`agy`) | *(agy's own default — no pinned id)* | Agentic file access (`--sandbox --add-dir`), OAuth/subscription login. Skips non-blockingly when it cannot review, saying why ([gemini lane failures](#consultgeminitimeoutminutes-and-gemini-lane-failures)). |
| `codex` | `gpt` | @openai/codex | `gpt-5.6-sol` (medium reasoning effort) | Read-only sandbox, no apps, plugins or MCP servers, thorough. A code review that could not read the workspace fails ([Windows](#codex-on-windows)) |
| `claude` | `opus` | Your installed `claude` CLI (`claude -p`) | `claude-opus-5` | Read-only (Read/Glob/Grep); your `claude` login by default ([auth](#claude-auth-subscription-vs-metered-api)) |
| `hermes` | - | hermes CLI (`hermes chat -q`) | *(hermes' own default)* | Uses Hermes agent as consult backend |

> **The codex lane's `-sol` suffix is load-bearing.** Plain `gpt-5.6` and `gpt-5.6-codex` are both
> rejected by Codex when running on a ChatGPT account (`The '<id>' model is not supported when
> using Codex with a ChatGPT account.`). Don't "simplify" the id — a unit test pins it.

### Codex on Windows

On Windows, Codex starts commands in its read-only sandbox only when a Windows sandbox is selected.
With none, every command the reviewer runs is refused ("blocked by policy") and it reads nothing
(reported on one machine with Codex 0.167.2 and 0.169.0, #2037).

- **The lane selects one for you.** When neither `~/.codex/config.toml` (or `$CODEX_HOME`) nor the
  project's `.codex/config.toml` selects a Windows sandbox, the codex lane passes
  `windows.sandbox = "unelevated"` to the reviewer only: it needs no admin rights, and your config
  files are never written. Your own selection (`[windows] sandbox = "..."`, or a legacy
  `[features]` Windows sandbox flag set to `true`) always wins. The `[CODEX] isolation:` line says
  which applies. *Verified on a Windows machine with Codex 0.167.0 (#2037): with no selection a
  review ran no command; with the `unelevated` default it read the workspace and a write was
  refused. The Windows CI runners (x64 and ARM64) check the sandbox mechanism on every run.*
- **A review that could not read the workspace fails**, on every platform. Each run prints
  `[CODEX] commands: N ran, M rejected`. The consultation exits non-zero and writes no review file,
  so porch does not advance on it, when:
  - every command the reviewer tried was refused (any review type); or
  - a code review (`impl`, `pr`, `integration`) ran no command at all. **On Windows** that alone
    fails the review. **On macOS and Linux** one sandboxed read of a workspace file decides it
    (`codex sandbox`, no model call): refused fails the review; works, or cannot run at all, keeps
    it with a warning. The read is not used on Windows because there `codex sandbox` and a review
    take different paths: on the runners `codex sandbox` read a file with no selection, the state
    in which a review refuses every command, so its result says nothing about the review.

  When commands were refused, re-running will not help. On Windows the message says what to
  change, depending on where the selection came from: if the lane's `unelevated` default was
  refused, try `[windows] sandbox = "elevated"` (needs a one-time admin setup) or `"mxc"` in
  `~/.codex/config.toml` and please report it on #2037; if your own selection was refused, the
  message names the config file. A code review that ran no command on Windows says which selection
  the lane passed and to re-run once before changing it.

- `codev doctor` on Windows checks the sandbox mechanism with the same `codex sandbox` read (it
  says so: it is not a check of a review) and, when the read is refused, gives the same advice.

### Cost reporting

Codex consultation cost is computed from OpenAI's published per-1M-token rates for the lane's
model. If a model has no rates recorded in Codev, the consultation still runs and its token counts
are still recorded, but `cost_usd` is stored as `null` rather than billed at some other model's
rates. Only OpenAI's standard pricing tier is modelled — costs for consultations large enough to
enter the long-context tier are under-reported.

Supply rates for a model Codev doesn't know with [`consult.pricing.codex`](#consultpricingcodex).

## Configuration

Everything below lives in `.codev/config.json` and flows through the standard five-layer config
stack, lowest priority to highest:

1. built-in defaults
2. `<cache>/config.json` — base config of the framework this project's `framework.source` names,
   once synced ([codev sync](codev.md#codev-sync))
3. `~/.codev/config.json` — global, per-user, across all projects
4. `.codev/config.json` — project, checked in
5. `.codev/config.local.json` — project, per-engineer, gitignored

So any key can be set globally and narrowed per project, and an individual engineer can override
either without touching a checked-in file.

**Two independent axes**, easy to confuse:

| Axis | Key | Answers |
|------|-----|---------|
| *Which model* a lane runs | `consult.models` | "run `claude-opus-5` on the claude lane" |
| *Which lanes* run at all | `porch.consultation.*` | "review PIR with two lanes, not three" |

### `consult.models`

Per-lane model id. Absent → the shipped default in the [Models](#models) table. Outranked for a
single invocation by [`--model-id`](#model-selection-options).

```json
{ "consult": { "models": { "claude": "claude-opus-5", "codex": "gpt-5.6-sol" } } }
```

Valid lanes: `claude`, `codex`, `gemini`. **`hermes` is rejected** — it is invoked as
`hermes chat -q` and exposes no model selector, so configuring one would silently do nothing.
(`hermes` remains valid in `porch.consultation` lane lists; the two key spaces differ on purpose.)

The `gemini` lane passes the id to `agy --model`, so the id space is agy's, not Google's API's.

### `consult.reasoningEffort`

```json
{ "consult": { "reasoningEffort": { "codex": "high" } } }
```

Only `codex` exposes this. Values: `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`,
`persistent` (default `medium`).
Unlike model ids, this **is** a closed set Codev validates locally — see the asymmetry below.

### `consult.codexPath`

The codex lane runs the Codex CLI **bundled with codev** (inside `@openai/codex-sdk`), never the
`codex` on your PATH, so upgrading your own CLI changes nothing. When a model needs a newer Codex
than the bundle ("requires a newer version of Codex"), point the lane at your own binary:

```json
{ "consult": { "codexPath": "/opt/homebrew/bin/codex" } }
```

- Unset (the default) → the bundled CLI. Every run prints which binary and version it used:
  `[CODEX] binary: Codex CLI 0.167.0 bundled with codev …` or
  ``[CODEX] binary: /opt/homebrew/bin/codex, codex-cli 0.167.0 (from `consult.codexPath` in …)``.
- Must be an **absolute path** (use the output of `which codex`). Before each consultation the lane
  runs it once with `--version`; a path that does not exist or is not executable fails the
  consultation. There is **no fallback** to the bundled CLI.
- Authentication is unchanged: the lane passes no API key, so your binary uses the stored
  `codex login` (or `CODEX_API_KEY`, if you set one).

### `consult.claudeAuth`

The claude lane runs **your installed `claude` CLI**: the one on `PATH`, or the one
`CODEV_CLAUDE_BIN` names. Upgrading `claude` upgrades the lane; there is no bundled copy. This key
picks what the lane bills:

```json
{ "consult": { "claudeAuth": "api-key" } }
```

| Value | The lane authenticates with | `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` |
|---|---|---|
| `"login"` (default) | the CLI's own login: your Claude subscription, for most people | withheld from the `claude` child, whether set in the shell or in `.env` |
| `"api-key"` | the API key or token | passed through; at least one must be set, or the lane fails before the review starts |

- Any other value is an error at config load, naming the valid values.
- Like every `consult.*` key it is honoured from any config layer: committed project config for
  CI, global config for a key-only personal machine. In `api-key` mode the auth line names the
  file that set `consult.claudeAuth`, on every run, so an opt-in is never invisible.
- What passes through in `login` mode, what the auth line says, and how the lane fails are in
  [Claude auth: subscription vs. metered API](#claude-auth-subscription-vs-metered-api).

### `consult.claudeMaxTurns` and `consult.claudeMaxBudgetUsd`

The claude lane caps each review at 200 turns (`--max-turns`) and $25 (`--max-budget-usd`). On a
subscription login the dollars are notional: the CLI still counts them, so a large review can
reach the budget cap without any real spend. Raise either cap here:

```json
{ "consult": { "claudeMaxTurns": 400, "claudeMaxBudgetUsd": 100 } }
```

- `claudeMaxTurns` must be a positive whole number; `claudeMaxBudgetUsd` a positive number (it may
  be fractional). Any other value is an error at config load.
- A review that reaches a cap fails, and the message names the cap and the key to raise:
  `The review reached the $25 budget cap. To allow more, raise consult.claudeMaxBudgetUsd in .codev/config.json.`

### `consult.geminiTimeoutMinutes` and gemini lane failures

The gemini lane gives `agy` 10 minutes per attempt (`agy --print-timeout 10m`); Codev's own hard
cap is one minute later. The one retry below gets its own limit. Raise it here (a positive number of
minutes, fractions allowed; anything else is an error at config load):

```json
{ "consult": { "geminiTimeoutMinutes": 20 } }
```

When the lane cannot review it writes a non-blocking skip (`VERDICT: COMMENT`) that says which
cause it detected, with `agy`'s exit code and the tail of its own output:

| Cause | Skip says | Retried? |
|---|---|---|
| `agy` not installed (or it cannot start) | `agy CLI not found`, with the install advice | No |
| Signed out | `agy not authenticated`, with the sign-in advice | No |
| Ran past the limit | `agy stopped at the 10m limit with the review unfinished`, naming this setting | No |
| Provider quota | `Gemini quota reached (resets in <N>h…, by the provider's message)` | No |
| Exits 0 with no output | `agy produced no review output (after one retry)` | Once |
| Any other failure | `agy failed (exit code N, after one retry)` | Once |

A timeout is Codev's to know: a non-zero exit at the limit is a timeout whatever `agy` printed.
With no `consult.models.gemini`, `agy` runs its own default model, which you set in `agy` itself;
`agy` does not report which one it ran, so pin one with `consult.models.gemini` to know.

Porch counts the reviewers that really ran: a phase whose gemini lane skipped reports
`2 of 3 reviewers ran; gemini skipped: <reason>` with its verdicts, keeps it on the gate record
(`reviewers` in `status.yaml`), and puts it in the `afx send architect` notice it hands the builder.
It counts only reviews it dispatched: a verify step's lanes, or the `consult` commands a phase's
prompt renders as `{{consult_commands}}`. RESEARCH's builder runs its critiques from its own
commands into `codev/research/`, so the `research-complete` gate carries no count.

### `consult.pricing.codex`

Per-1M-token rates for the codex lane. Set this when Codev has no rates for the model you run
(otherwise `cost_usd` is `null`), or to correct rates that have gone stale.

**It outranks the shipped rate table for every model, not only unknown ones** — once set, it is
used for whatever the codex lane runs, so it is worth revisiting if you later change the model.

```json
{ "consult": { "pricing": { "codex": { "inputPer1M": 5.00, "cachedInputPer1M": 0.50, "outputPer1M": 30.00 } } } }
```

> **Take the numbers from the provider, not from here.** Those are the rates Codev ships for
> `gpt-5.6-sol` at the time of writing, shown so the shape is concrete — they are not right for
> whatever model you are configuring, and published rates change. Copying a plausible-looking wrong
> rate produces a confidently wrong cost, which is the exact failure this key exists to prevent;
> a `null` cost is the better outcome of the two.

- **`codex` is the only accepted lane.** Claude reports its own cost directly and the gemini/agy
  lane reports no usage data at all, so a pricing override for either would be inert. Any other
  lane key is an error.
- **All three rates are required together**, and each must be a finite, non-negative number. A
  partial object is an error, not a half-priced estimate: defaulting any one rate to a stale
  built-in would reintroduce exactly the wrong-cost problem this override exists to fix.

### `porch.consultation` — which lanes run

Lane lists accept a single name (`"codex"`), an array (`["codex", "claude"]`), or a whole-value
special mode: `"none"` (skip consultation) or `"parent"` (the architect reviews instead, at a
`phase-review-<plan phase or phase>` gate approved with `porch approve`, then `porch next`).
An **empty array is rejected** — use `"none"`, so there is exactly one way to say it.

`models` is the workspace-wide default, `modelsByType` narrows by review type, and `byProtocol`
scopes either of those to one protocol:

```json
{
  "porch": {
    "consultation": {
      "models": ["gemini", "codex", "claude"],
      "modelsByType": { "pr": ["codex", "claude"] },
      "byProtocol": {
        "pir": {
          "models": ["gemini", "codex"],
          "modelsByType": { "impl": ["codex"] }
        }
      }
    }
  }
}
```

Review-type keys are the protocol's own `verify.type` values (`spec`, `plan`, `impl`, `pr`, …);
protocol keys are protocol names, and aliases are canonicalized so `byProtocol.spider` matches a
project running as `spir`. Unknown keys in either space are **errors, not warnings** — a typo that
merely warned would silently leave you on the defaults you were trying to override.

#### Precedence

Highest first. The first level that is present wins outright; levels do not merge.

1. `porch.consultation.byProtocol[<protocol>].modelsByType[<type>]`
2. `porch.consultation.byProtocol[<protocol>].models`
3. `porch.consultation.modelsByType[<type>]`
4. `porch.consultation.models`
5. the protocol's own `verify.models` (i.e. no config at all)

Both `porch next` and `porch done` resolve through this one ladder, so the lanes porch asks you to
run are exactly the lanes it will require review files for.

#### A review that is off unless configured: SPIR and ASPIR's review per plan phase

SPIR and ASPIR mark their per-plan-phase review (`impl`) `opt_in` in `protocol.json`: it runs only
when config names the `impl` type, at `byProtocol.<protocol>.modelsByType.impl` or
`modelsByType.impl`. The `models` keys do not turn it on — they choose the lanes of reviews that
run. Once it is named, the ladder above picks its lanes as usual, so an explicit setting always
wins over the default:

```json
{ "porch": { "consultation": { "byProtocol": { "spir": { "modelsByType": { "impl": ["codex", "claude"] } } } } } }
```

turns a review per plan phase back on for SPIR, and `"none"` in the same place keeps it off even
for a project started before the default changed. The default is fixed per project when porch
starts it: `porch init` records `opt_in_reviews: true` in `status.yaml`, and a project without
that field keeps its review per plan phase until it ends. `porch status` prints which
(`REVIEW PER STEP: …`).

The global key counts too. MAINTAIN's `maintain` phase is also an `impl` review, so
`porch.consultation.modelsByType.impl`, set to choose MAINTAIN's lanes, also turns the review per
plan phase back on for SPIR and ASPIR. To change MAINTAIN's lanes only, put them under its
`byProtocol` entry:

```json
{ "porch": { "consultation": { "byProtocol": { "maintain": { "modelsByType": { "impl": ["codex"] } } } } } }
```

### `porch.maxIterations` — review rounds

A phase's `max_iterations` is its round limit: when a round ends with changes still requested and
the builder has answered them, porch starts another round below the limit and, at it, requests
the phase's gate (or moves on, for a phase without one) and says which verdicts were given. SPIR
and ASPIR ship one round for `specify` and `plan` and three for the PR. To change a limit without
forking `protocol.json`:

```json
{ "porch": { "maxIterations": { "spir": { "specify": 3, "plan": 2 } } } }
```

Protocol keys accept aliases; phase keys must be phases of that protocol that run reviews; each
value is a whole number, 1 or more. Errors are raised when config is loaded, as for
`porch.consultation`.

#### Worked example: keeping PIR cheap while widening the default

PIR is deliberately a 2-lane (CMAP-2) protocol. A workspace-wide 3-lane default silently inflates
it, because config outranks protocol. Scope PIR back down explicitly:

```json
{
  "porch": {
    "consultation": {
      "models": ["gemini", "codex", "claude"],
      "byProtocol": { "pir": { "models": ["gemini", "codex"] } }
    }
  }
}
```

`["gemini", "codex"]` is PIR's own shipped pair, so this restores exactly what the protocol declares
rather than substituting a different two. SPIR and ASPIR reviews run three lanes; PIR runs two.
Without the `byProtocol` entry, PIR would run three and cost 50% more per review with no change to
the protocol file.

### The fail-fast contract, and where it stops

Config errors are raised when config is **loaded** — before any consultation starts — and name the
offending key and the valid alternatives. Nothing falls back to a default on error.

**The asymmetry worth knowing about:** these are validated very differently.

| | Validated by | When you find out |
|---|---|---|
| `reasoningEffort` | **Codev**, against a closed enum | Config load, before anything runs |
| Model ids | **The provider** | When the lane runs |
| `codexPath` | **Codev**: absolute-path syntax, then `<path> --version` | Syntax at config load; a binary that doesn't run, when the codex lane starts |
| `claudeAuth` | **Codev**, against a closed enum (`login`, `api-key`) | Config load, before anything runs |
| `claudeMaxTurns`, `claudeMaxBudgetUsd` | **Codev**: a positive whole number, a positive number | Config load, before anything runs |
| `geminiTimeoutMinutes` | **Codev**: a positive number | Config load, before anything runs |

Codev checks a model id's *syntax* only (ASCII alphanumerics plus `. _ : / @ + -`, 1–200 characters,
no leading punctuation) — never its existence. **There is no allowlist of model ids anywhere in
Codev, by design**: a new model must work the day the provider ships it, without a Codev release.

So a typo'd model id is not caught at config time. It reaches the backend, which rejects it; that
lane exits non-zero, the provider's error text is surfaced, the config key that supplied the id is
named (the claude and codex lanes also name the binary that ran), and **no review file is written** — so porch cannot advance on a lane that never ran. What
you do *not* get is a silent substitution of the default model.

One deliberate exception: a `gemini` lane **with no model id resolved** still skips non-blockingly
when `agy` is missing or unauthenticated (consultation is best-effort there). Once an id *is*
resolved — from either `consult.models.gemini` **or** `--model-id` — a rejected model becomes a hard
failure for that lane, because you asked for a specific model and did not get it. What still skips
rather than fails, even with an id, are causes that are not the model's fault: `agy` absent,
unauthenticated, timed out, out of quota, killed by a signal, or exiting **successfully** having
produced no output at all. Any other non-zero exit is retried once before it fails.

## Modes

### General Mode

Send an ad-hoc prompt to a model.

```bash
# Inline prompt
consult -m gemini --prompt "What's the best way to structure auth middleware?"

# Prompt from file
consult -m codex --prompt-file review-checklist.md
```

**Options:**
- `--prompt <text>` — Inline prompt text
- `--prompt-file <path>` — Read prompt from a file

Cannot combine `--prompt` with `--prompt-file` or `--type`.

### Protocol Mode

Run structured reviews tied to a development protocol (SPIR, ASPIR, AIR, bugfix, maintain).

```bash
# Review a spec (auto-detects project context in builder worktrees)
consult -m gemini --protocol spir --type spec

# Review a plan
consult -m codex --protocol spir --type plan

# Review implementation
consult -m claude --protocol spir --type impl

# Review a PR
consult -m gemini --protocol spir --type pr

# Phase-scoped review (builder context only)
consult -m codex --protocol spir --type phase

# Integration review
consult -m gemini --type integration

# Integration review anchored on a long-lived integration branch (#1113)
consult -m codex --type integration --issue 42 --base ci

# PR review of a PR whose diff is too large for the forge: take it from git (#2304)
consult -m codex --protocol spir --type pr --issue 42 --base main
```

**Options:**
- `--protocol <name>` — Protocol: spir, aspir, air, bugfix, maintain
- `-t, --type <type>` — Review type: spec, plan, impl, pr, phase, integration
- `--issue <number>` — Issue number (required from architect context)
- `--base <ref>` — **`--type integration` and `--type pr` only.** Anchor the diff on this base branch (e.g. `ci`), computed locally as `git diff origin/<base>...origin/<head>` (three-dot, merge-base anchored). For a PR whose diff the forge cannot give (GitHub refuses more than 20,000 lines), give the branch it merges into: the review stops on such a PR, and its error names the branch. For `--type integration`, use it in repos with a long-lived integration branch ahead of the default branch so the review sees only the PR's actual change, not the whole integration-over-trunk delta. Unresolvable refs fail loudly with a `git fetch` hint (no silent fallback to the local checkout). An integration review defaults to config `consult.integrationBranch`. With no base set, the diff is the one the forge gives, against the PR's host-recorded base (the `pr-diff` forge command).

**Config (`.codev/config.json`):**
`integrationBranch` is the repo-wide default base for `--type integration`, overridden by `--base`. `--type pr` does not read it.

```json
{
  "consult": {
    "integrationBranch": "ci"
  }
}
```

**Context resolution:**
- **Builder context** (cwd inside `.builders/`): auto-detects project ID, spec, plan, and PR from porch state
- **Architect context** (cwd outside `.builders/` or `--issue` provided): requires `--issue <N>` to identify the project

**Prompt templates:**
Protocol-specific prompts are loaded from `codev/protocols/<protocol>/consult-types/<type>-review.md`. The `integration` type uses the shared `codev/consult-types/integration-review.md`.

### Stats Mode

View consultation statistics and history.

```bash
consult stats
consult stats --days 7
consult stats --project 42
consult stats --last 10
consult stats --json
```

**Options:**
- `--days <n>` — Limit to last N days (default: 30)
- `--project <id>` — Filter by project ID
- `--last <n>` — Show last N individual invocations
- `--json` — Output as JSON

## Porch Integration Options

These flags are used by porch (the protocol orchestrator) when generating consult commands. They're not typically used directly.

```
--output <path>         Write output to file
--plan-phase <phase>    Scope review to a specific plan phase
--context <path>        Context file with previous iteration feedback
--project-id <id>       Project ID for metrics
```

## Parallel Consultation (Multi-Model Reviews)

Default project configuration uses a 3-model set (`gemini`, `codex`, `claude`).

For thorough reviews, run multiple models in parallel:

```bash
# Default 3-way spec review — run each as its own background task
# (in Claude Code, run_in_background: true; not a trailing &)
consult -m gemini --protocol spir --type spec
consult -m codex --protocol spir --type spec
consult -m claude --protocol spir --type spec

# Optional: include Hermes as a 4th reviewer
consult -m hermes --protocol spir --type spec
```

## Performance

| Model | Typical Time | Approach |
|-------|--------------|----------|
| Gemini | ~120-180s | Antigravity CLI (`agy`); agentic file access via `--sandbox`, plain text output |
| Codex | ~200-250s | Shell command exploration, read-only sandbox |
| Claude | ~60-120s | Installed `claude` CLI in print mode, Read/Glob/Grep only |

## Prerequisites

Install the model CLIs you plan to use:

```bash
# Claude: the installed claude CLI, 2.1.323 or newer
curl -fsSL https://claude.ai/install.sh | bash
claude auth login   # sign in once (your Claude subscription)

# Codex
npm install -g @openai/codex

# Gemini lane → Antigravity CLI (`agy`), replacing the retired Gemini CLI
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy   # run once and sign in (OAuth / Google subscription)
```

Configure auth:
- Claude: the stored `claude` login (`claude auth login`), or `CLAUDE_CODE_OAUTH_TOKEN`. An API key
  is used only with `consult.claudeAuth: "api-key"`; see
  [Claude auth](#claude-auth-subscription-vs-metered-api).
- Codex: the stored `codex login`, or `CODEX_API_KEY` (codex ignores `OPENAI_API_KEY`)
- Gemini (`agy`): **OAuth / subscription** — run `agy` once and sign in (no API key). If `agy`
  is missing or unauthenticated, the gemini lane skips non-blockingly (the run proceeds without it);
  so does a timeout, a quota refusal, or a run that fails twice — see
  [gemini lane failures](#consultgeminitimeoutminutes-and-gemini-lane-failures).

#### agy auth-state cache (unauthenticated tab burst)

An unauthenticated `agy` opens an OAuth browser tab *before* it prints the URL
Codev detects, so the lane cannot suppress the tab after spawning — only by not
spawning. Since a CMAP round is several independent `consult` processes, this used
to strand one tab per consult (#1077).

Codev keeps a shared auth verdict in `~/.cache/codev/agy-auth.json` (0600,
honours `XDG_CACHE_HOME`). The first call probes; the rest read the verdict and
short-circuit, so **an unauthenticated agy is normally spawned once per TTL
window** instead of once per consult. A file lock keeps parallel consults from
probing simultaneously. `codev doctor`'s agy check shares the same cache.

An `agy` that says nothing for 3 seconds gives no verdict, so the next waiting
consult starts its own and the rest go on waiting (#2309). An `agy` that is slow
to say it is signed out is therefore started once more for each 3 seconds it stays
silent, not by every consult at once. When `agy` is signed in and no verdict is
cached, each consult in a burst starts about 3 seconds after the one before it,
until the first review finishes.

Verdicts expire on their own — sign in with `agy` in another terminal and the lane
recovers within the unauth TTL, no cache clearing required. The cache only ever
suppresses a lane on positive "signed out" evidence; anything ambiguous falls
through to a normal spawn.

| Variable | Default | Purpose |
|---|---|---|
| `CODEV_AGY_AUTH_CACHE_TTL_UNAUTH_MS` | `300000` (5 min) | How long a "signed out" verdict is trusted — the sign-in recovery window. |
| `CODEV_AGY_AUTH_CACHE_TTL_AUTH_MS` | `1800000` (30 min) | How long a "signed in" verdict is trusted. |
| `CODEV_AGY_AUTH_CACHE_WAIT_MS` | `6000` | How long a consult waits for one other process's in-flight probe to answer or let the next start, before proceeding anyway. |
| `CODEV_AGY_AUTH_CACHE_DIR` | `~/.cache/codev` | Cache location (mainly for tests). |
| `CODEV_AGY_AUTH_CACHE_DISABLE` | unset | `1` restores the always-spawn behaviour. |

#### Test isolation

The cache above protects *production* runs. It did not protect test runs: the
cache disables itself under `VITEST` unless a cache directory is named, and any
test that reached the gemini lane without pinning `CODEV_AGY_BIN` resolved the
real binary — so a suite run could still open a login window per spawn (#1323).
Consult now treats a test runner as a hard boundary. Under `VITEST` (or
`CODEV_TEST_ISOLATION`) it refuses to resolve an unpinned `agy` or `claude` and refuses
to open the user-global metrics database, failing loudly instead of reaching any of
them. Codev's own suites pin a fake `agy`, a fake `claude`, a sandbox auth cache, and
a sandbox metrics DB for every test; spawned `codev` / `consult` children inherit the
pins through the environment.

| Variable | Default | Purpose |
|---|---|---|
| `CODEV_AGY_BIN` | auto-resolved | Pin the agy binary. The harness sets this to a fake for every test. |
| `CODEV_ALLOW_REAL_AGY` | unset | `1` opts a test run into the REAL agy binary — the guarded integration smoke and real-AI e2e runs. Expect a browser window if agy's login has lapsed. |
| `CODEV_CLAUDE_BIN` | `claude` on `PATH` | Pin the claude binary the claude lane and `codev doctor` run. Must be an executable file; a bad pin fails, with no fallback to `PATH`. The harness sets this to a fake for every test. A value in `<workspace>/.env` counts for consult and `codev doctor` alike; the shell wins. |
| `CODEV_ALLOW_REAL_CLAUDE` | unset | `1` opts a test run into the REAL `claude` on `PATH`: the opt-in read-only review e2e. It spends tokens on your login. (Renamed from `CODEV_ALLOW_REAL_CLAUDE_SDK`.) |
| `CODEV_ALLOW_REAL_CODEX` | unset | `1` opts a test run into the REAL bundled Codex CLI: the opt-in codex isolation e2e (a project-layer MCP server is not started). It spends one short turn on your login. |
| `CODEV_METRICS_DB` | `~/.codev/metrics.db` | Redirect the consult metrics database. Required under a test runner; the harness points it at a temp dir so suite runs stop skewing `consult stats`. |
| `CODEV_TEST_ISOLATION` | unset | `1` applies the same guards to a harness that is not vitest. |

**Adopters:** `VITEST` is exported by *any* vitest run, including yours. If your
project's own suite deliberately shells out to `consult -m gemini`, that call now
throws until you set `CODEV_ALLOW_REAL_AGY=1` (and `CODEV_METRICS_DB` if you want
the metrics recorded somewhere). `consult -m claude` likewise needs
`CODEV_CLAUDE_BIN` or `CODEV_ALLOW_REAL_CLAUDE=1`. This is intentional — a suite reaching the real
agy is what #1323 was about — but it is a behaviour change, not a silent one: the
error names the variable to set.

### Claude auth: subscription vs. metered API

`consult -m claude` runs your installed `claude` CLI in print mode, on **the CLI's own login**:
your Claude subscription, for most people. That is `consult.claudeAuth: "login"`, the default.

- **API keys are withheld.** `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` never reach the
  `claude` child in `login` mode, whether they come from the shell or from `<workspace>/.env`.
  Before #1912, an `ANTHROPIC_API_KEY` in `.env` (there for app code, say) billed review traffic
  to the metered API unless an OAuth token was also set (#985 covered only that case).
  **This is a billing guarantee, not secrecy.** The reviewer runs in the workspace with a Read
  tool, so it can still read the workspace `.env`, key included, as the Agent SDK lane before it
  could.
- **What passes through:** `CLAUDE_CODE_OAUTH_TOKEN` (a `claude setup-token` subscription token,
  which is a login rather than API billing), and explicit provider and routing configuration
  (`CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, …, `ANTHROPIC_BASE_URL`, proxies).
- **Workspace `.env` (#1754).** `consult` loads `<workspace>/.env` and sets every key the shell
  does not already define, credentials included. A `CLAUDE_CODE_OAUTH_TOKEN` there outranks your
  stored login, and the auth line says `(from .env)`. A key exported in the shell wins over `.env`.
  `CODEX_API_KEY` in `.env` likewise outranks the codex lane's stored `codex login`.

Every run prints two lines before the review starts:

```
[CLAUDE] binary: /Users/you/.local/bin/claude, 2.1.326 (from PATH)
[CLAUDE] auth: claude.ai (Ultra) — stored claude login; ignoring ANTHROPIC_API_KEY (from .env) — set consult.claudeAuth to "api-key" to bill the API instead
```

The auth line names the auth method `claude auth status` reports, the credential in use and
where it came from, and any key that was withheld. It never prints an email address, an org name
or a credential value. Other shapes:

```
[CLAUDE] auth: oauth_token — CLAUDE_CODE_OAUTH_TOKEN (from .env)
[CLAUDE] auth: api_key (ANTHROPIC_API_KEY) — ANTHROPIC_API_KEY (from shell), consult.claudeAuth="api-key" in /repo/.codev/config.json
```

**Billing the API instead (CI, key-only machines).** Set `"consult": { "claudeAuth": "api-key" }`.
The keys then pass through, and at least one must be set. **This is a breaking change for
key-only environments.** A CI job with `ANTHROPIC_API_KEY` and no `claude` login now fails with:

```
claude reports no login (authMethod: none). Run `claude auth login`. ANTHROPIC_API_KEY is set but not used: to bill the API with it instead, set consult.claudeAuth to "api-key" in .codev/config.json.
```

That one config line is the fix.

**Fail fast, no fallbacks.** Before the review the lane runs `claude --version` and
`claude auth status --json`, both local, with no model call. It fails, writes no `--output`
(and removes a stale one) and records a metrics row with exit code 1 when:

| Condition | What to do |
|---|---|
| `claude` is not on `PATH` | Install it (`curl -fsSL https://claude.ai/install.sh \| bash`, or `npm install -g @anthropic-ai/claude-code` where the native installer cannot run), or set `CODEV_CLAUDE_BIN` |
| `CODEV_CLAUDE_BIN` is not an executable file | Fix the path. Codev does not fall back to `PATH` |
| Older than 2.1.323, or a version it cannot parse | `claude update`, or `npm install -g @anthropic-ai/claude-code@latest` for an npm install |
| The Claude config directory's path holds one of `* ? [ ] \ ! #`, or on Windows is not on a drive letter (no deny rule can name it) | Set `CLAUDE_CONFIG_DIR` to a path a rule can name |
| `claude auth status` reports no login | `claude auth login`; in `api-key` mode, check the key, or remove `consult.claudeAuth` |
| `api-key` mode with neither key set | Set one, or remove `consult.claudeAuth` |

It never falls back to another credential or to another `claude`. A run that fails before the
auth status is known prints no auth line; its message is the explanation.

Once the review runs, an error result (a usage limit, an invalid or expired credential) fails the
run with no output file, and the message names the credential in use. When the result says the
session is not logged in, the message adds the remedy for the auth mode, as the preflight does. A reviewer that fills its
context window ("Prompt is too long") fails with a message naming the model and #1641; consult
does not retry. A successful result with no review text fails too, since it has no VERDICT. Every
failure after the preflight also names the binary that ran, so an old or unexpected `claude` is
visible:

```
Claude CLI error (error_max_budget_usd). The review reached the $25 budget cap. To allow more, raise consult.claudeMaxBudgetUsd in .codev/config.json.

The claude lane ran /Users/you/.local/bin/claude, 2.1.326 (from PATH).
```

**Read-only, isolated, and safe to nest.** The reviewer session has only Read, Glob and Grep: no
edit, shell, web or MCP tools. Those three reach only the workspace and consult's own sandbox
directory (which holds the PR diff). A read anywhere else is refused, and so is any read in the
Claude config directory (`CLAUDE_CONFIG_DIR`, else `~/.claude`). The reviewer gets a private temp
directory inside the sandbox directory and starts with auto-memory off. `claude` 2.1.323 is the
first release that can enforce the read limit, which is why it is the lane's minimum. Consult checks the tool list the session reports when it starts,
and stops the review unless it is exactly those three (a tool listed twice is fine). If a `claude`
release changes the session's tools, every review stops; pin a known-good `claude` with
`CODEV_CLAUDE_BIN` until Codev catches up. It has a 200-turn cap and a $25 budget cap, both
configurable ([`consult.claudeMaxTurns` and `consult.claudeMaxBudgetUsd`](#consultclaudemaxturns-and-consultclaudemaxbudgetusd)). It loads none of your
settings files, hooks, plugins, MCP servers, CLAUDE.md or auto-memory, and its sessions are not saved, so
reviews do not fill `claude --resume`. Claude Code's session markers (`CLAUDECODE` and related
variables) are removed from the child's environment, so consult works from inside a Claude Code
session. If the CLI denies any of the reviewer's tool calls, such as a read outside those two
directories, consult says so:
`[CLAUDE] warning: claude denied 1 tool call (Read "/etc/hosts"). The review did not see what those calls asked for.`

### Codex lane: read-only and isolated

The reviewer runs in Codex's read-only sandbox. It also starts without the tools that sandbox does
not cover: the signed-in account's apps (`features.apps` off), plugins (`features.plugins` off), and
every MCP server your Codex config defines, from any config layer, the project layer included.
These are `--config` overrides for that run only, and your Codex config files are not changed. Web
search is left as your Codex config sets it.

Codex has no single switch for MCP servers, so the lane disables each one by name. Before the
review it runs `codex mcp list --json` with the same binary, in the workspace. The listing starts
no server, though it may ask a configured HTTP server for its login status. It took about a tenth
of a second in testing. Every run then prints what the reviewer starts without:

```
[CODEX] isolation: apps off, plugins off, 2 user MCP servers disabled
```

If the listing times out (30s), exits non-zero or prints something consult cannot read, the review
does not start, and the message gives the command to run by hand. It does not quote what the
listing printed, which can include values from your Codex config. A server whose name has
characters other than letters, digits and `- _ : @ /` also stops the review, because it cannot be
disabled by name. Rename that server in your Codex config to run codex reviews.

## The Consultant Role

The consultant role (`codev/roles/consultant.md`) defines behavior:
- Provides second perspectives on decisions
- Offers alternatives and considerations
- Works constructively (not adversarial, not a rubber stamp)

Customize by editing your local `codev/roles/consultant.md`.

## Query Logging

All consultations are logged to `.consult/history.log`:

```
2026-02-16T10:30:00.000Z model=gemini duration=142.3s query=Review spec...
```

## Examples

```bash
# General: ask a question
consult -m gemini --prompt "How should I structure the caching layer?"

# General: from file
consult -m codex --prompt-file design-question.md

# Protocol: spec review (builder context, auto-detected)
consult -m gemini --protocol spir --type spec

# Protocol: PR review (architect context)
consult -m codex --protocol spir --type pr --issue 42

# Protocol: implementation review with bugfix protocol
consult -m claude --protocol bugfix --type impl

# Default 3-way parallel review — each as its own background task
consult -m gemini --protocol spir --type spec
consult -m codex --protocol spir --type spec
consult -m claude --protocol spir --type spec

# Optional: include Hermes as an additional reviewer
consult -m hermes --protocol spir --type spec

# Stats
consult stats --days 7 --json
```

## See Also

- [codev](codev.md) - Project management commands
- [afx](agent-farm.md) - Agent Farm commands
- [overview](overview.md) - CLI overview
