# aspir-2414 thread: typing and sending from the page for Codex agents

## 2026-12-18, specify

- Spawned on issue #2414 (follows #2410). The architect's brief (12:07Z): measure Codex's input box on a
  real running Codex first (their word, on the owner's ruling, for measuring only: the owner's account as
  signed in, a trial folder of my own, the cheapest turns, under half an hour of Codex in all, choose
  nothing on any screen that wants a choice, read only my own sessions' records, nothing left running);
  build on 2410's seam; one input reused on the page; pictures phone first at the gate; dashboard-e2e once
  on the gate head.
- Asked the architect one question: the issue said a line goes "through the same inbox and gate as every
  other message writer", while Claude Code's box (Spec 2141) takes the per-terminal lock as a line holder
  and writes only on a settled reading of an empty prompt, with no inbox row. Answer (12:09Z): my reading
  is right, the brief's wording was wrong; Codex lines take the line holder with Codex's screen profile.
  They corrected the issue's sentence.
- Measurement script: `codev/experiments/2414-codex-input-measurements/measure.mts`, built on the
  confined harness of Issue #2427 (env allow-list, PATH of `node` and `codex` only, folder in no
  repository, `--sandbox read-only`, `--no-daemon`, `-c check_for_update_on_startup=false`), model
  `gpt-6-luna` by `--model` with low reasoning.
- Run 1 never started Codex (a `ps` listing overflowed its buffer; fixed).
- Run 2 (20 s of Codex): the idle-box steps all captured; it then stopped by its own rule, with no key
  sent, at `/status`, which on Codex 0.177.4 opens a panel of account details. The
  session id now comes from Codex's `notify` program given per run (`-c notify=[…]`, which Codex takes),
  so no panel is opened.
- Runs 3 to 7 (about 2.3 more minutes of Codex, 14 turns): the box, lines and pastes, images (PNG, JPEG,
  GIF, WebP), a line typed mid-turn (Enter steers, Tab queues), Esc mid-turn with and without text, Esc
  at an idle box, an approval dialog left unanswered, popups, the 40-column box, Clear it's keys, the
  paste placeholder's threshold (1,000 characters shown, 1,001 a placeholder). Every Codex I started was
  ended (one SIGTERM each, census before and after: none of mine left; two other Codex processes seen
  after run 3 belonged to a consultation running elsewhere). Scratch folders removed by the script.
- Findings that shaped the spec: Codex draws everything inside synchronized frames with the cursor hidden,
  so 2141's whole-frame rule holds as it is; the working sign is the footer's `esc to interrupt`; after
  a resize Codex draws nothing for 2 s (a reading then is stale); a turn stopped before Codex records its
  prompt (0.2 to 0.55 s in) leaves the prompt neither in the record nor back in Codex's box, so the page
  has to give the line back itself (R5.4).
- Surprise: a pasted line ending in `@word` opened Codex's popup, which lists the account's other
  sessions with their folders. Those frames are cut from the committed captures (`scrub.mts`, which
  replays the output to blank the temp folder's path cell by cell and refuses to write anything it can
  still find). One session's `notify` id named no record; found by time and file name instead.
- Spec written: `codev/specs/2414-conversation-view-for-codex-ag.md`, measurements as captured data
  (M1 to M5), per-control table (R1). Left out, per control: Codex's queue (Tab), answering approvals,
  the live card.
