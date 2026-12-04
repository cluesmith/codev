# air-2071 — `afx decisions lint`

## 2026-12-04 — implement

- Checks live in `servers/decisions/lint.ts` (text in, findings out; file access only through
  an injected `pathExists`). Reuses `parse.ts` / `grammar.ts`: an item file is parsed by
  putting a virtual `## Open` line above it, and line numbers are shifted back by one.
- A `<file>` argument with an unfenced `## Open` heading is read as a decisions file (open
  items, ruling text after the word line is not a finding); any other file is an item file.
- Relative link paths resolve from the configured decisions file's folder, `/`-rooted from the
  workspace root, in both modes: that is where the tab will read them once the hub posts.
- `afx decisions init` writes the starter word list whenever none exists, even when the
  decisions file is already there (then still refuses that file, exit 1). Without this the
  owner's own workspace, which already has a decisions file, could never get the list from init.
- A malformed word list (no `| Do not write | Write instead |` table, a short row, a bad
  regular expression) is exit 2, like an unreadable file: the check cannot run as configured.

## 2026-12-04 — checks

- First porch tests run failed two pre-existing tests under load (load average ~16, five
  builders running suites): spec-1647 "a timeout signals the script itself" (exit code null,
  not 143) and claude-cli-lane "name the configured budget cap…" (5s timeout). Both passed
  alone (79/79) and on the re-run. The architect filed them under #2076; not fixed here.
- Smoke runs of the built CLI: the worked example in decision-protocol.md (written to the rules
  #2070 replaces) gives exactly the three findings #2070's new rules predict, and no others.
