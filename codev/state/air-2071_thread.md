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
