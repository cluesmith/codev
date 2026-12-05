# bugfix-2083 thread

## 2026-12-04 — Investigate

Owner ruled "fix" (relayed by architect main). Design is the issue's Fix section; extras from
the architect: answer the issue's two "Not checked" points in the PR, and prove the wrapper
case end to end in the Tower integration suite or a scratch Tower (not the live Tower). Full
suite once, only when the 1-minute load is under 10.

Reproduced (tsx, `resolveProfile`): Tower splits `shell.architect = "./start-agent.sh claude"`
on whitespace and launches command `./start-agent.sh` (tower-instances.ts launchInstance), so
the session's command is `./start-agent.sh`; `resolveProfile` → null. Architects have no
`.builder-start.sh` in the workspace root, so `resolveProfileForSession`
(mailbox-wiring.ts:201) returns null and `deliverAgentMail` holds `no-profile`
(mailbox-delivery.ts:926) on every pass. Builders: the session runs `.builder-start.sh`;
`harnessFromLaunchScript` only matches an exact harness name in command position, so a
wrapper there is unidentified too.

Config `shell.{architect,builder,siteManager}Harness` is consulted by the launch side
(agent-farm/utils/config.ts) but never by the mailbox.

"Not checked" answers so far (to verify in tests):
- 180 s owner notice: never fires for an architect (escalateHeldToOwner skips
  architect-addressed rows). For a builder it fires to its architect, names `no-profile`, but
  its remedy text is the "CANNOT VERIFY ... afx interrupt" arm — wrong for no-profile. The
  liveness warning (10 checks + recent output) names no-profile but blames a TUI update.
- Already-held mail: the drainer re-resolves the profile every pass (1.5 s backstop), so if
  the config tier is read at delivery time, held mail drains on the next pass after the config
  names the harness — no restart.

Plan: tier 3 in resolveProfileForSession (config, only when command + launch script identify
no harness); notice at start (Tower WARN log + CLI line for workspace start / spawn; Site
Manager state reason); doctor check; no-profile wording in owner/liveness notices names the
setting.

## 2026-12-04 — Fix

- `gate-profiles.ts`: `resolveAgentProfile` (command → launch script → configured harness, the
  last only when command and script name no harness; a command naming a profile-less harness,
  e.g. opencode, is never overridden), `heldMailNotice`, `configuredHarnessIn`, `HARNESS_SETTING`.
- New `servers/agent-profile.ts`: session sources + `warnIfMailWillBeHeld` + doctor's
  `configuredMailNotices`. Registry-free on purpose: `tower-instances` (imported by
  `tower-terminals`) and `site-manager` call it without importing the mailbox wiring.
- Delivery port `resolveProfile(session, scope, toAgent)`; kind from the routing registry.
  Config read per resolution → held mail drains on the next 1.5 s pass after the setting is
  added (no restart). Pinned in unit + e2e.
- Start notice: Tower WARN + `mailNotices` on activate (main + re-spawned siblings), `mailNotice`
  on add-architect and builder terminal-create; printed by `afx workspace start|setup|add-architect`,
  `afx spawn` (createPtySession), `afx manager start` (Site Manager state reason).
- Adjacent fix: the 180 s owner notice for a no-profile builder offered `afx interrupt` (ESC only
  ends the turn; nothing at the terminal fixes no-profile) and blamed a drifted TUI. It now
  names `shell.builderHarness`. #1482's test that pinned the old remedy updated.
- E2E (scratch Tower, port 14830, isolated HOME): first run failed `busy:no-region-end` — a
  race, composer bytes written before the wrapper's `stty raw -echo`; wrapper now prints a
  ready line and the test waits for it. Both e2e cases fail with the config tier disabled.
- Diff ~450 production lines (much of it comments), above the ~300 guideline: the notices and
  doctor touch every start path. Flagging in the PR.

## 2026-12-04 — PR #2087

- CMAP codex round 1 REQUEST_CHANGES: a recognised harness with no profile (opencode) got no start
  notice; owner/liveness notices promised the setting for every no-profile. Fixed: own notice
  ("no setting changes that"), both causes named in owner/liveness/Site Manager notices.
- CMAP claude APPROVE with comments: Site Manager sender notice still offered `afx manager attach`
  (fixed); doctor didn't expand env vars (fixed, `expandEnvVars` exported); "(claude or codex)"
  kept on purpose: agy is not a launch harness, so naming it in architectHarness breaks launch.
- Codex round 2: command naming a profile-less harness fell through to the launch script
  (pre-existing; contradicts PIR #1475). Command's harness now checked before the script.
- Codex round 3: Windows workflow not run. First run failed: #1751 template test (CRLF; landed
  after the last green Windows run, never ran there; fixed in place with `\r?\n`) and
  peer-pipeline backlog drain (Windows timing, flaky, untouched code; architect told). Rerun green.
- Codex round 4 APPROVE. All CI green on 7261d22f8.
