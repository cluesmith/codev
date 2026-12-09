# air-2145 — "messages", not "mail", in everything a person reads

## 2026-12-08 — start
- Issue #2145: rename user-facing "mail"/"mailbox" to "messages"/"the inbox". Internal names
  (files, identifiers, tables, JSON fields, routes, CSS classes, test ids) stay.
- Survey: ~950 lines in packages/codev/src mention mail; the large majority are identifiers,
  SQL on the `mailbox` table, and code comments. ~130 lines are user-facing strings.
- Decision: code comments are developer-facing and stay (named as a category in the PR's
  remaining-occurrences report). Records stay: codev/state threads, codev/projects,
  codev/evidence, codev/research, codev/experiments, released release notes.
- Plan: commits by kind — pages, VS Code, Tower notices + command output, docs/skills/skeleton, tests.

## 2026-12-08 — implementation
- Commits by kind: pages, VS Code, Tower notices/output/logs, docs/skills/roles/templates, tests;
  plus one missed double-quoted error, one fix, one hash regeneration.
- Word choices: `[mailbox]` log tag → `[inbox]`; `mailbox:` error prefix → `inbox:`; "mailbox id"
  → "message id"; notification titles "Mailbox: …" → "Message delivery blocked …" etc.; "the mailbox
  has no screen profile" → "Tower has no screen profile"; docs keep identifiers in backticks
  (`mailbox` table, `db/mailbox.ts`) and say "the inbox" in prose; "mailbox-first" → "inbox-first".
- Surprise: `afx peer grant` built its "changed mode" line with `.replace('is ', 'is now ')` on
  the mode sentence; the new "Messages are …" broke it silently (caught by peer-commands test).
  Fixed to `.replace('are ', 'are now ')`.
- Shipped-content hash lists (skills, root-doc templates) must be regenerated after editing the
  afx/arch-save skills or the CLAUDE/AGENTS templates: `pnpm --filter @cluesmith/codev generate-skill-hashes`.
- Kept, flagged for the owner: `af-mailbox` (pseudo-sender of Tower notices, stored in `from_agent`);
  config keys `mailbox.*` and VS Code setting `codev.mailboxEscalationToasts.enabled` (stored settings);
  migration log lines naming the `mailbox` table; code comments.
- Env note: apps/web tests fail under Node 26 (its own `localStorage` global shadows jsdom's);
  with `NODE_OPTIONS=--no-experimental-webstorage` all 1035 pass. Not related to this change.

## 2026-12-08 — PR phase

- Screenshots: an isolated Tower needs its own `CODEV_AGENT_FARM_DIR` too, or the dashboard title
  carries the real Tower's cloud name. The test workspace must NOT live under tmp: Tower hides
  temp-directory workspaces (`isTempDirectory`), so activation "succeeds" and the list stays empty.
- At ≤768 px the dashboard renders `MobileLayout`, which has no held badge (pre-existing); recorded
  as-is rather than added, since that would be a feature.
- `peer-send.e2e` "#2034 restart" test failed in all 3 local runs under load 12–20 (held
  busy/no-region-end after the clean composer); named under Flaky Tests, architect told.
- Pull request #2148 opened. CMAP: codex REQUEST_CHANGES (the four `[info]` migration log lines
  still said "mailbox": fixed to "the inbox table"; I had wrongly filed them as internal names);
  claude APPROVE with nits: `modeSentence(mode, now)` replaces the string `.replace`, the
  `overview-changed` body no longer says "held set", and one plural check instead of two.

## 2026-12-09 — merge after approval

- Owner approved (main-180). Merged main (PR #2140) → Tower Integration Tests failed 3× in a row on
  `bugfix-2083-wrapper-architect.e2e` ("wrapper never printed 'wrapper ready'", empty terminal).
  Architect: known bug #2131 (early PTY output lost before Tower subscribes), fixed on main by
  PR #2132 (25a6dee7e). With it merged, CI went green on 70719bf86.
- Main then moved to 736a8dc5a (Spec 2104, workspace export/import, PR #2133). Two conflicts
  (lessons-learned.md, workspace-remove.ts), both "their new lines + our wording". Per the
  architect, the person-facing "mail" text Spec 2104 added was renamed here under the same rules:
  16 occurrences (afx skill ×4, agent-farm.md ×6, arch.md ×2 (one now names `mailbox.detail`),
  CHANGELOG ×2, the `afx workspace export` report ×2), plus its two test assertions.
- Worktree gotcha after merging main: rebuild packages/types, sdk and core and `pnpm install`
  (new `tar-stream` dep), or codev's typecheck and tests fail on stale package builds.
