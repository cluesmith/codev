# Spec 2041 — iteration 3 rebuttal (review after the owner's second ruling)

As in iteration 2, porch's own two consult commands for this phase were run by hand at the
architect's direction, because porch has no way to re-run consultation while `spec-approval` is
pending. Both asked for changes. Every point was checked against the code and accepted.

## Codex (REQUEST_CHANGES)

1. **"Dashboard app untouched" vs reusing `Terminal`.** Accepted (claude raised the same point).
   The spec now says the workspace dashboard's `App` and behaviour are unchanged. `apps/web` gains
   a second build entry for the left pane, and the shared `Terminal` gains an opt-out for its two
   workspace features (file-tab opening, image paste), defaulting to today's behaviour; the
   dashboard's existing tests prove it is unchanged.
2. **Removal across mount points and reparse points.** Accepted. A tree containing a mount point
   (an entry on a different device from the workspace root) or a Windows junction or other reparse
   point is refused always, and each one found is named. Deletion never crosses a filesystem
   boundary. Test 18 covers it.
3. **Heading order.** Accepted. Vocabulary moved under Problem Statement, and Out of Scope under
   Constraints; the template's headings now run in order.

## Claude (REQUEST_CHANGES)

1. **`afx workspace setup` source can run a command (`ext::`, option-like arguments).** Confirmed
   (the repo already refuses `ext::` elsewhere). The source is now held to an allowlist: https,
   ssh, scp form, and an absolute local path. Remote-helper forms, other schemes and a leading `-`
   are refused before git runs. The clone runs with no shell, with `--`, and with git's allowed
   protocols restricted. A risk row was added; test 17 covers it.
2. **Option A's rationale was wrong about the reconcile.** Confirmed (`tower-terminals.ts` calls
   `fs.existsSync(workspace_path)` and kills and deletes a row whose workspace is missing). The
   rationale is corrected: only the husk sweep is free. The reconcile and both reconnect-restart
   paths need explicit machine-scope branches. A high-impact risk row was added, proven by test 2.
3. **Home directory must follow the resolved agent-farm directory.** Confirmed (#1515's
   `CODEV_AGENT_FARM_DIR`). The home is now `site-manager/` under the resolved directory (default
   `~/.agent-farm/site-manager/`), in R1, the removal refusals and `/api/site`.
4. **No terminal id in the state contract.** Added `terminalId`, null when there is none.
5. **`/index.html` breaks the socket path.** Confirmed (`getTerminalWsPath` appends to the
   pathname). R5 now requires the left pane to connect from `/`, `/index.html` and a `/t/<tower>/`
   prefix. Test 25 covers it.
6. **Image paste is unconditional in `Terminal`.** Same as codex 1.

Smaller notes, all taken: the left pane uses the page's existing 5 s status poll and opens no
event stream of its own; R1 names the render gate's `empty` / `no-composer-marker` verdict as the
readiness signal; test 19 covers two browser tabs attached to the one Site Manager terminal.
