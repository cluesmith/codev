# air-2126 thread: Site Manager → Machine Manager rename (4.0.1)

## 2026-12-08: start

- Size: ~200 files hit `site.?manager`, ~475 hit `site` (~6k hits, some of them Jira's site, a
  call site, or the HTTP `Sec-Fetch-Site` / `SameSite` values, which stay as they are). Told the
  architect; they said to go ahead under AIR and asked for:
  1. commits separated by kind: files+identifiers / text / settings+refusal / routes+report
     fields / migration+adoption / release notes;
  2. a PR table of every renamed route, field, setting, env var and command, plus what the final
     search still finds and why;
  3. each `site` hit read by hand; unsure ones left in place and listed.
- Tooling: a TypeScript-AST pass renames code identifiers (it can't touch comments or strings);
  regex passes handle CSS/DOM names, paths and prose, each one checked by reading the diff.
- Collisions: the Tower page already has a "Machine" tab (`showMachineTab`, `machineTab`), so
  the site-view tab names get a `MachineView` prefix where a plain rename would clash.
- Home folder decision: keep `site-manager/` on disk. Claude Code keys a conversation by its
  folder, so renaming it would lose the manager's resumable conversation.

## 2026-12-08: commits 3–6 and the upgrade checks

- Settings (commit 3): old keys are refused, never read. Tower exits naming the file, the old key and
  the new; `codev doctor` and postinstall say the same. An old-named role override is reported at
  `afx tower start` and in doctor, not read.
- Routes (commit 4): no shim. A newer Tower answers each old route 410 RENAMED ("this Tower is
  newer … update the Codev that asked"); `afx machine` / `afx manager` against an older Tower say
  "this Tower is older … update it, then restart Tower".
- Migration v25 (commit 5) rewrites the `site-manager` row in place and moves `site_manager` into
  `machine_manager`, so a running manager is reconnected, not doubled.
- Surprise: an adopted 4.0.0 manager's process env still has `CODEV_SITE_MANAGER=1`. I chose not to
  read it as an identity: `afx whoami/send/inbox` inside it refuse and name `afx manager restart`,
  which resumes the same conversation (the home folder is kept). Its shellper still counts as ours,
  so it is reclaimed rather than doubled. Flagged for the architect: the alternative is Tower
  restarting it automatically after an upgrade.
- Upgrade tests: unit (vendored 3.3.8 and 4.0.0 schemas through the real runner), e2e (live test
  Tower, DB rewritten to 4.0.0's shape, same shellper and process after restart). By hand: the
  published 4.0.0's own Tower on a scratch home, then this Tower on the same DB and live shellper:
  20/20 checks.
- From a builder worktree no workspace session can survive a test Tower restart: reconcile drops
  workspaces under temp dirs, and activation refuses anything under `.builders/`. So the 3.3.8 e2e
  case checks that the chain runs and exactly one manager starts; carried rows are in the unit test.
- The final search found stragglers the earlier passes missed (`codev-sm-` CSS prefix, `sm` temp
  prefixes, `.site` / `site/…` in comments and arch.md). Fixed in a separate leftovers commit.
- Against the real 4.0.0 the hand check grew to 21 checks: mail sent to the adopted manager before
  any restart is delivered (its row is the Machine Manager's after v25). Playwright: the Tower page
  reads "Machine Manager" at 1280x720 and 390x844 (screenshots kept local; they show machine paths).
- Commits: 1 files+identifiers, 2 text, 3 settings+refusal, 4 routes/fields/command/env, 5 kind +
  v25 + adoption, 6 release notes, 7 leftovers from the final search.

## 2026-12-08: PR #2130 opened, CMAP, Windows

- CMAP: codex REQUEST_CHANGES only because the Windows run was still going; claude APPROVE with
  nits. Real fix from it: the postinstall notice could fail an install on an unexpected import
  error; it now warns and points at `codev doctor` (566513d9d). Declined: a guard test pinning the
  vendored 4.0.0 schema to today's (it would break at the next migration by design).
- Windows at 566513d9d caught a real bug: on a CRLF checkout vitest cannot import a script whose
  shebang line ends in CR (Node can). The notice script is never executed directly, so the shebang
  went (1b8657528); Windows then went all green.
- Flaky, pre-existing, left running: spec-1134-whoami's schema-19 migration case (7-8 s on Windows
  on main, timed out at 30 s once) and bugfix-2083-wrapper-architect (the second wrapper's first
  output lost; same failure on builder/air-2113 before this branch existed).
