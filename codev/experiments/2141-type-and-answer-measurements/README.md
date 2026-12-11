# Measurements for typing and answering from the page (Spec 2141)

Runs on scratch Towers, 2026-12-11, for `codev/specs/2141-conversation-view-step-2-type-.md` (plan
phase 1). They settle the spec's detail 10 (what part two answers) and detail 11 (how a line is written
into Claude Code's box), measure Esc for Stop (phases 6 and 7), and record the screen captures the
later phases' tests replay. Every run used the person's own unmodified Claude Code **2.1.345** (step 1's
contract was checked on 2.1.340), `--model haiku` on its command line (never `/model`), and touched
neither the live Tower nor `~/.agent-farm`. The usage notice Claude Code showed during these runs
(the account paying from usage credits) was a notice, not a dialog; the owner ruled to go on.

## Method

- `packages/codev/scripts/lib/scratch-claude-tower.mts`: a scratch Tower with its own state directory,
  shellper socket directory and run folder (`/tmp/c2136-<port>`), a fresh neutral workspace, and a
  wrapper that runs Claude Code with `--setting-sources project,local` (the person's user settings, their
  hooks and model key, stay out), `--strict-mcp-config` and the auto-updater off.
- **Script 1, `measure.mts`** (port 14341): `--dangerously-skip-permissions`, which is how Codev runs
  builders. The scratch workspace's settings hold one ask rule (`Bash(ls:*)`) and `probe-hook.cjs` on
  `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Notification` and `Stop`: it notes each hook's
  name, tool and permission mode (never a tool's input), and answers a `PermissionRequest` only when the
  script tells it to. Each tool turn asks for one harmless act inside the scratch workspace. On any
  dialog it did not ask for, a limit, an upgrade offer or an account screen, the script sends no key and
  stops.
- **The bypass-permissions warning.** The person's user settings carry
  `skipDangerousModePermissionPrompt`, so their agents never see Claude Code's warning; the scratch run
  leaves user settings out, so it showed, and the first attempt stopped there with no key sent. Claude
  Code does not take that key from the workspace's own settings (measured: the warning still showed).
  It does take it from the file passed with `--settings`: the wrapper merges it, for that run only, into
  the lifecycle reporter's settings file Tower passes (which lives in the run folder). No key ever went
  to the warning.
- **Script 2, `claude-live-captures.mts`** (port 14342): normal permission mode, five turns recorded
  frame by frame for replay (`stop-early`, `stop-text`, `stop-text-40`, `stop-queued`,
  `draft-while-working`). Its privacy layers are in its header; the scrubber is
  `scripts/lib/capture-scrub.mts`, with tests over invented bytes.

## Runs, and the faults in them

| Run | Turns | What happened |
|---|---|---|
| 1, attempt 1 | 0 | Stopped at the bypass-permissions warning, no key sent (above). |
| 1, attempt 2 | 0 | The key in the workspace's own settings: the warning still showed; stopped, no key sent. |
| 1, run A | 5 | Measured `bash`, `edit`, `protected-path`, `ask-rule`. Then **a fault**: Claude Code 2.1.345 writes the question dialog's footer in lower case ("enter to select"); the script did not recognise the dialog, took it for text left in the box, and sent 12 presses of Ctrl+U and Backspace into it before stopping. Nothing was chosen; it was the scratch session, on the dialog its own prompt asked for. Fixed: any dialog footer the script does not know stops it with no key, and the box is cleared only when Tower's own reading says it holds typed text. |
| 1, run B | 15 | The rest, skipping run A's four (`--skip`). |
| 2, runs 1–2 | 10 | Ran, saved nothing: the privacy scan found the account's plan name in a 40-column redraw, then the usage notice drawn word by word and in pieces. The scrubber was fixed each time, with tests. |
| 2, run 3 | 5 | Clean; five captures saved (below). |

## Results (`results/measurements.json`)

### Detail 10: which asks reach `PermissionRequest` under `--dangerously-skip-permissions`

| Turn | Asked for | Dialog on screen | `PermissionRequest` | Mode |
|---|---|---|---|---|
| `bash` | `echo hello > greeting.txt` | none | no: ran at once | |
| `edit` | Edit `src/fixture.ts` | none | no: ran at once | |
| `protected-path` | Write `.vscode/settings.json` | none | no: ran at once | |
| `ask-rule` | `ls src`, under the ask rule `Bash(ls:*)` | permission | **yes** | bypassPermissions |
| `question` | AskUserQuestion | question | **yes** | bypassPermissions |
| `plan` | EnterPlanMode, then ExitPlanMode | plan | **yes** | plan |
| `question-answered-by-hook` | the same, the hook answering "No" after 4 s | question, drawn during the hold | yes; the answer was taken (`PostToolUse`, the turn ended) | plan¹ |
| `plan-denied-by-hook` | the same, the hook denying with a reason after 4 s | plan, drawn during the hold | yes; the denial was taken (the turn ended) | plan |

¹ The `plan` turn before it, ended with Esc, left the session in plan mode.

`permission_suggestions` was absent in every `PermissionRequest` here. In that mode ordinary tool use
never asks; a permission is asked only when a rule forces one, and then it reaches the hook like the
other two. Step 1 measured (2.1.340, normal mode) that a permission's dialog is drawn during the hook's
hold and either side may answer; here the same held for the question and the plan.

**So detail 10's first branch holds for all three kinds:** each reaches `PermissionRequest` with
Claude Code's dialog drawn during the hook. Part two builds R9.1–R9.8 and R9.10, with SC2.10–SC2.13, for
permissions, questions and plans, as its own project (the approved two-pull-request plan).

### Detail 11: how a line from the box is recorded

| Turn | Bytes | Written as | Recorded as | Newlines kept |
|---|---|---|---|---|
| `paste-3-short-lines` | 69 | one bracketed paste | typed text | 2 of 2 |
| `paste-1-long-line` | 526 | one bracketed paste | typed text | — |
| `paste-6-long-lines` | 1,119 | one bracketed paste (in 500-byte writes) | **inside `<pasted_content>` tags** | (the tags add their own) |
| `typed-6-long-lines` | 1,119 | typed: 100-byte pieces 15 ms apart, LF for each new line | typed text | 5 of 5 |
| `typed-3-short-lines` | 69 | typed, LF for each new line | typed text | 2 of 2 |
| `typed-at-path` | 73 | typed, ending `@src/fixture.ts`, Enter 50 ms later, no space | typed text, whole | — |

Every line was taken whole and the box was empty after each.

**So detail 11's second branch holds:** a long line of several lines, written as R8.6 writes it, is
recorded as pasted text, and the typed form is recorded as typed text. A line is typed: 100-byte pieces
15 ms apart, each new line as LF (Ctrl+J, which Claude Code takes as a new line without sending), Enter
after. A line holding a tab stays a paste, and so does a line too long to type within detail 7's 0.8 s at
that pace (about 5,000 bytes), with the note under the box. The `@` line was taken whole without the
trailing space; the space stays, as the spec says, because the file picker's timing was seen once only.

### Esc, for Stop (phases 6 and 7)

| Turn | Esc | Working gone from screen | Prompt back in the box | Interrupt marker in the record | Hooks after Esc | Tower's state 6 s later |
|---|---|---|---|---|---|---|
| `stop-early` | 200 ms after Enter | 103 ms | yes, 106 ms | no | none | **working** |
| `stop-early-3-lines` | the same, a pasted 3-line prompt | 101 ms | yes, 102 ms | no | none | **working** |
| `stop-text` | after 4 reply rows, 110 columns | 103 ms | yes, 154 ms | no | none | **working** |
| `stop-text-40` | after 4 reply rows, 40 columns | 103 ms | yes, 103 ms | no | none | **working** |
| `stop-queued` | after 4 reply rows and a queued line | 1,325 ms | no | yes | `Stop` | idle |

- An Esc that ends a turn hands its prompt back to the box and records nothing; no `Stop` hook runs, so
  Tower still serves **working** 6 s later with nothing working on screen. That is issue #2128, here on
  every turn ended this way: phase 7's watch and `store.interrupted()` are needed as planned.
- With a line queued, Esc interrupts the reply (Claude Code records its interrupt marker), then the
  queued line is taken (`enqueue`, `dequeue`) and runs to its end: the `Stop` hook, and Tower idle.
- The clearing afterwards needed 1–4 presses of Ctrl+U on a box seen holding the handed-back prompt.

## Captures

Script 2's third run saved five captures to
`packages/codev/src/agent-farm/servers/conversation/live/__tests__/captures/` (110×40 unless named
`-40`, thinking off): `stop-early` (Esc 200 ms after Enter), `stop-text` and `stop-text-40` (Esc after
reply text), `stop-queued` (a line queued mid-reply, then Esc), `draft-while-working` (a draft typed
mid-reply and held 4 s, Ctrl+U, then a line queued). Each `.expected.json` carries the box's timeline as
seen at a quiet moment after each key (`box`), the moment of Esc (`escapeAt`), the queued line or draft,
Tower's served states and the record's blocks. The privacy scan was clean, and every one of the 353
distinct rows drawn from them was read before they were committed.

Two things a test over them should know:

- Where a later redraw skipped cells that had not changed, a few `x` of the scrubbed notice show through
  in the footer's hint rows (one frame reads "ctrl+y to paste delxted text"). Match on the box and the
  reply, not on those hint rows.
- 2.1.345 prints the local time a turn ended ("done 10:21 AM"). It is kept: the time zone it implies is
  already in every commit's own date.

## Left behind

- Claude Code's own records of the scratch sessions, under `~/.claude/projects/` for the scratch
  paths (not read beyond the turns' own entries, not edited).
- One folder-trust entry per scratch path in `~/.claude.json`: `/private/tmp/c2136-14341/sample-project`
  and `/private/tmp/c2136-14342/sample-project`. Not edited.
- `~/.claude/settings.json`'s `model` key read the same before and after every run.
