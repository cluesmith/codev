# experiment-2122 thread

Experiment 2122 (issue #2122): a wrapper around the agent terminal for Claude Code. Soft mode.

## 2026-12-08, hypothesis

- No spec file exists for this project; the issue is the brief. Write-up lives at
  `codev/experiments/2122-chat-wrapper/notes.md`.
- Architect's head start on sign-in received: (c) Agent SDK is paper-only unless the docs allow it;
  re-read every docs page myself before quoting. Owner's motivation: collapse inter-agent mail.
- Hypotheses H1–H8 and verdict table written and committed before anything was built or run.
- Sign-in probe (status fields only, no account, no token): Claude Code under a scratch HOME is
  signed out. So the scratch Tower keeps its own HOME, state dir, sockets and ports, but the
  `claude` it launches runs on the person's real HOME (their own unmodified binary and sign-in),
  in scratch workspaces only. Told the architect.
- Architect agreed with four conditions (18:46): (1) nothing of mine deletes, edits, links or moves
  anything under `~/.claude` or `~/.claude.json`, no purge; fixture transcript folders are listed
  in the notes and removal is the owner's word; (2) hooks and settings for scratch sessions only in
  the scratch workspaces' own `.claude/`, reporting to the scratch port, never 4100; (3) scratch
  Tower with the Site Manager off and remote messaging off; (4) Haiku, short scripted sessions,
  one at a time, stop and ask before going past a few dozen turns in total; print sign-in status
  only as signed-in yes/no. Turn ledger kept in the notes.

## 2026-12-08, design and execute

- Scratch Tower on port 14320 (`harness/scratch-tower.sh`): own HOME, state dir, sockets; Machine
  Manager (still `siteManager` in config until #2126 lands) off. `claude` runs on the real HOME for
  the sign-in only, with `--setting-sources project,local`, Haiku, `DISABLE_AUTOUPDATER`.
- Two harness snags worth knowing: the folder-trust screen preselects "No, exit" when the folder
  configures hooks; and `env -i` drops `USER`, without which Claude Code reads as signed out (the
  keychain lookup is by account name). Both fixed in the harness.
- The transcript file holds far more than the conversation (environment, credential-org and
  request-copy entries among them), so the prototype's server allowlists entry types and fields;
  fixture transcripts are never committed.
- Candidate (a) lateness, corrected analysis (counting only new occurrences on screen, prompts from
  Enter): median 0.14 s, worst 1.24 s (an Agent call written together with the turn's text).
  Thinking text is not recorded at all. Candidate (b) streams text and tool input; without a
  permission prompt tool, `claude -p` refuses Bash and cannot use AskUserQuestion; with
  `--permission-prompt-tool stdio` both arrive as `can_use_tool` control requests.
- Prototype behind `?view=chat` passes the browser checks: permission, question and plan answered
  from the page through the scratch workspace's hooks; interrupt; queued input; afx mail collapsed;
  switch and reload; draft kept; offline Enter refused; phone width without sideways scroll.
- Surprises: Claude Code records a delivered afx message inside `<pasted_content>` tags (Tower
  delivers by paste); the terminal draws the mail header as a markdown heading; Tower's launch
  scaffolds Codev into the scratch workspace (CLAUDE.md, `codev/`, the architect role), so the
  scratch architect reacts to fixture mail as a real architect would (it reached for
  `codev check pr`; refused).
- Architect, 19:12: Site Manager becomes Machine Manager (#2126). Keep today's names in code until
  told it merged; new prose says Machine Manager.

## 2026-12-08, analyze

- Interrupt works, but needs two corrections in the page (both found only by running it): no Stop
  hook on an interrupt leaves Tower's state "working" for ~60 s; stopped before output, Claude
  Code hands the prompt back to its own hidden input box. Earlier "lost Enter" was the second.
- Image paste works once the path goes in its own paste. `@` paths typed in full attach.
- Mail: 28.4% of terminal rows → 12.0% of wrapper height (each message 7–9 rows → one line); most
  of the rest is the agent's replies to mail. H6 fails narrowly on both bounds.
- Model use ended at 30 Haiku turns.
- Recommendation in notes: road (1), candidate (a), Claude Code first.
- Environment note: on this machine's Node 26 the dashboard suite shows 97 failures because Node's
  own (undefined) `localStorage` global shadows jsdom's; with `--localstorage-file` all 1,032 pass.
  Not related to the experiment.

## 2026-12-08, review round

- Outside review of the write-up and prototype: Codex and Claude both REQUEST_CHANGES; Gemini's
  lane timed out (10 min) and skipped.
- Fixed in code: interrupt hand-back now reads Claude Code's input box on screen instead of a 1.5 s
  timer over a lagging transcript (re-measured live: handed back at 0.3 s, Idle 0.49 s; marker at
  4 s); server allowlist now covers content blocks and their fields; question replies shaped by the
  hook that asked; a handed-back prompt no longer drops text typed meanwhile. New tests: server
  allowlist and hook shapes, screen check, system reminder.
- Fixed in notes: turns 30 (+2 for the re-measure = 32); size 1,738 (1,799 after fixes); mail share
  scored by H6's own definition (cards only, 9.7%, inside the bound) with 12.0% given; H1, H3 fail;
  H4 open for (b) under the consumer terms' automation clause; H5 8 of 13 fully.
- New finding: the page's "not working after Stop" correction is lost on reload (shows "Working…"
  until Claude Code's 60 s idle notice). Strengthens the Tower BUGFIX candidate.
- Rebutted: prompt lateness is from Enter (not paint); the fixture's "400 rows / pages of 200" is
  invented text, not a quota figure.

## 2026-12-08, the owner's trial

- The owner asked to try the prototype. First plan: a separate test Tower reachable through Codev
  Cloud, with a proof that `afx tower connect --headless` writes only under the test state dir.
  Partial result before the plan changed: with the test env, the connect wrote nothing before its
  first network call (fetch to the cloud, blocked by a tracing preload). Then the owner ruled "It
  can run on a local port": no cloud at all; the connect script and proof were dropped and removed.
- Trial Tower: port 14321, bound to 127.0.0.1 only (no BRIDGE_MODE), own state/sockets/HOME in
  /tmp/c2122-14321, manager off, one architect on Claude Code 2.1.340 with --model opus (flag in
  bin/cc; scratch-tower.sh gained --model). I answered the folder-trust screen (scratch folder,
  own hooks). Trial files: trial/TRIAL.md, trial/send-sample-mail.mjs, trial/stop-trial-tower.sh.
- Running until the architect says. New fixture transcripts from the owner's trial will land in
  ~/.claude/projects/-private-tmp-c2122-14321-ws-claude/.

## 2026-12-09, the trial through Codev Cloud; gate approved

- The owner can reach this Mac only through Codev Cloud, so the cloud route came back. Safety proof
  (results/trial-proof.json; trial/proof/run-proof.sh): under a tracing preload, the owner's own
  connect script writes only <trial>/agent-farm/{machine-id,cloud-config.json} (plus a chmod of
  the trial local-key) and signals only port 14321; the live state files were untouched (stat).
  Found: with no --service the connect reuses a stored server_url, so the script pins the cloud
  URL and refuses an existing registration. `http://127.0.0.1` is upgraded to https by the CLI;
  the loopback stand-in must be addressed as http://localhost.
- Prefix fix: the chat routes resolve under the page's own prefix (paths.ts); the stream is SSE
  framing (as api/events, which already crosses the cloud); ask/session refuse tunnel-borne
  requests. Proven through a local /t/codev-trial/ proxy (results/trial-prefix.json).
- Someone used the trial session from ~01:52 UTC. My check's one test permission card appeared
  in their page and was answered by the check within seconds; I deleted the check's screenshots
  (they showed the session) and will not rerun it while the session is in use.
- RULED main-170: wrap. experiment-complete approved by the human (relayed 01:55 UTC); protocol
  complete. Nothing merges. The wrapper's spec is #2136 (spir-2136).
