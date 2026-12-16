# bugfix-2419 thread

## 2026-12-16 — Investigate: does Codex read `.codex/skills`?

Read only Codex's public source and docs, through the forge API and a web fetch; nothing cloned
or downloaded, and Codex was not launched.

**Finding: yes.** The current Codex still reads a project's `.codex/skills`. It is undocumented,
not deprecated in the code, and was announced in February as "will be deprecated soon".

- `codex-rs/ext/skills/src/host_roots.rs` (tag `rust-v0.178.0`, the latest stable, same on
  main), `roots_from_layer_stack`:
  - every Project config layer contributes `<its .codex folder>/skills` with Repo scope;
  - the User layer contributes `$CODEX_HOME/skills` (comment: "Deprecated user skills
    location ... kept for backward compatibility") and `~/.agents/skills`, plus the system
    cache;
  - the System layer contributes `/etc/codex/skills` (Admin).
  - `repo_agents_skill_roots` adds `.agents/skills` in every directory from cwd up to the
    project root.
- `codex-rs/config/src/loader/mod.rs`, `discover_project_layers`: every `.codex/` directory from
  cwd up to the project root becomes a Project layer, even when it has no `config.toml` ("this
  may still have subfolders that are significant"). Untrusted projects get a *disabled* layer,
  but `roots_from_layer_stack` iterates `all_layers_high_to_low()`, which includes the disabled
  ones.
- `host_roots_tests.rs`: `layer_roots_preserve_scope_precedence_and_disabled_projects` asserts
  that an untrusted project's `.codex/skills` is still a Repo root, and
  `resolved_project_layer_loads_skill_without_git_marker` loads a skill from `.codex/skills`.
- openai/codex PR #10317 (merged 2026-02-01, first in `rust-v0.94.0`) added repo `.agents/skills`:
  "Loading from `.codex/skills/` will remain but will be deprecated soon."
- openai/codex PR #10437 (merged 2026-02-03, first in `rust-v0.95.0`) added `~/.agents/skills`
  and kept `~/.codex/skills` "for now until we fully deprecate".
- The docs (`developers.openai.com/codex/skills`, which now redirects to the build-skills page)
  list only `.agents/skills` (cwd to repo root), `$HOME/.agents/skills`, `/etc/codex/skills` and
  the bundled system skills. They never name `.codex/skills`. Explicit invocation is `/skills` or
  `$name`.
- `codex-rs/tui/src/slash_command.rs`: Codex has `/clear` ("clear the terminal and start a new
  chat"), `/new` and `/skills`. A skill is not a slash command in Codex: `/arch-init` means
  nothing there; `$arch-init` does.

So issue item 2's condition ("if they are not read") is not met. Codev's install places (each
workspace root, the Machine Manager home) both have a `.codex/` folder at the agent's cwd, so
Codex reads the skills there today.

What is left: item 3 (Codex wording in the skills, `/arch-init`, `/arch-save`, `/builder-refresh`
shown as things to type). Also a choice for the architect: whether to move to `.agents/skills`
before the announced deprecation lands. That move is the large path (init, adopt, update with
migration, doctor, hashes, Machine Manager home) and may want a spec. Asked the architect which,
before building anything.

## 2026-12-16 — Architect's decisions, and the fix

Decisions (architect, relayed): (1) take A here. The Codex copies get a Codex form where they
tell the agent what to type or send: `$name` where a skill is meant, `/clear` unchanged. The
parity test allows exactly those lines, and the hashes are regenerated. (2) The architect init
line belongs to builder-bugfix-2417 wherever it is produced or prescribed. That covers
arch-save's scheduled re-init and its "never arrives" resend, the afx skill's "Recreating a dead
architect", and arch-init's "human runs /arch-init". None of those is touched. (3) B (moving to
`.agents/skills`) is filed as its own issue and not started. (4) No real-Codex check for this.

Caution passed on from 2417: inside a double-quoted `afx send` argument the shell expands
`$name` to nothing. None of my edits is a send line; a regression test now guards it for every
Codex skill.

What changed, in both `.codex/skills` and `codev-skeleton/.codex/skills`:
- arch-save: the three invocation forms, the two `$arch-save main` examples, and the
  `$arch-save review PR #1712` example.
- arch-init: the next-task example given to `$arch-save`.
- porch: "run `$builder-refresh`, then `porch next`".

Left as they are, because they are prose that names a skill rather than something to type:
descriptions, titles, the arch-init loop diagram, and "relocated from press /clear to invoke
/arch-save". Also left: arch-save's `$ARGUMENTS` (a Claude Code substitution, not a typed
command) and porch's own printed advice "run /builder-refresh" (porch code, the same for every
harness). Both are named in the PR.

Tests: one helper (`__tests__/helpers/codex-skill-lines.ts`) lists the Codex-only lines and
maps a Codex copy back to its Claude form. Every claude-vs-codex identity test that covers a
changed skill uses it: skill-parity, spec-1280 four-tree, spec-1307, air-1709 and the spec-1470
parity test. New regression test: `bugfix-2419-codex-skill-names.test.ts`.

## 2026-12-16 — Fix checks, PR, review round 1

The fix checks ran on the architect's go: build passed (61s), and the whole suite passed (819s).
PR #2425 is open.

CMAP iteration 1: codex REQUEST_CHANGES, claude APPROVE.
- Codex: three more lines present `/arch-save` as the way to invoke it. These are arch-save's
  "invoke `/arch-save`", and arch-init's loop diagram ("packaged: /arch-save") and "is the
  preferred path". The regression test also missed instructional uses that do not start a line.
  Accepted. Those three now say `$arch-save`, and so does arch-save's description trigger ("or
  says ..."), which claude flagged as the notable mixed form.
- New guard in the regression test: any `/name` for a Codev skill in a Codex copy must sit on a
  listed naming-only line, or it fails. `/arch-init` is excluded, since #2417 owns it. The list
  has six lines: two titles, builder-refresh's description ("Counterpart to the architect's
  /arch-save"), and three prose lines. The guard fails on the round-1 text, as it should.
- Claude: the quoting guard read only each top-level SKILL.md. It now walks every file under
  the Codex trees. Claude's other notes (the /arch-init send stays broken until #2417;
  skill-creator's `/skill-test` is correctly left alone) need no change.
- Checked #2417's branch first. It rewrites the init line the same way in both providers' copies,
  next to arch-init's diagram line 112, so whichever PR merges second may resolve one small
  conflict there. The architect has said the second to merge takes main.

## 2026-12-16 — Gate approved, merge next

CMAP iteration 2: codex APPROVE on the follow-up, so both reviewers approve. The architect read
the 12-line skill diff. The owner approved the `pr` gate for PR #2425 on the gate-request head,
and the architect relayed it; `porch approve` recorded it. What remains is porch's final record,
then a merge of exactly the head porch names, once `codev check pr` says CLEAR. #2417 touches
the line next to arch-init's diagram line: whichever PR merges second takes main once and says
what moved.
