# spir-2120 thread: local input line for Tower's web terminal

## 2026-12-08: specify

- Started from issue #2120, the experiment write-up (#2116, branch builder/experiment-2116) and its prototype. No spec existed; no Baked Decisions section in the issue.
- Architect rules for this machine: never touch the live Tower or ~/.agent-farm (any test Tower is a scratch one, own home and ports); no screenshots/logs with machine paths, load or account names; one spec round with reviewers, then to the architect for the owner's gate. If the experiment's scratch-tower.sh is reused, `stop --clean` must wait for processes to exit before deleting the scratch home.
- Measured while specifying (python pty probe in the session scratchpad, nothing on Tower): the hidden-prompt signal is ECHO off with ICANON on (`read -s`, `getpass()`); bash's readline prompt and a Node raw-mode TUI are ECHO off with ICANON off, so "echo off" alone would mask Claude Code permanently. `stty -a` on the slave device from another process reads it in 2–8 ms.
- Decisions in the spec: line goes as a new `line` control frame that Tower frames (message-write constants) and writes under the per-terminal submit lock as a leaf, 2 s bound then `busy`, never unserialized; per-connection ordering of data frames behind a pending line; `line-result` ack; `input-subscribe`/`input-mode` frames sent only to subscribers; framing reads bracketed-paste mode from Tower's own screen mirror; never-kept rule applies to drafts too; composing in the box does not hold mail; Windows reports hidden=unknown and the box still works with a hint.
- Architect added (owner's question about a wrapper around the terminal): R8, how the box would sit under a conversation view; box code free of xterm behind an interface.

## 2026-12-08: spec review round (codex, claude; both REQUEST_CHANGES, high confidence)

Adopted:
- Lock: a line is a third kind of holder with a wait-then-abandon acquisition (2 s, then `busy`, never unserialized), explicitly not the operator ceiling (which writes anyway at the same 2 s). A line is not counted as an operator, so an `--interrupt` behind it keeps its ceiling; past it the line is `interrupted`. (claude)
- `^C` vs per-connection order: `^C` and terminal replies are exempt and go at once; the stall that ordering puts on direct xterm typing is stated (typ. 50–130 ms). (claude)
- Bracketed paste: mirror mode OR the writeStrategyForApp harness floor (claude/codex), because the mirror can be born torn after a restart (#1361); multi-line text to a program that would not bracket returns `unbracketed` and needs a confirming Enter. (claude)
- Hidden-input sampling: added a "person is about to type" trigger (box re-sends `input-subscribe` on focus and first keystroke after 2 s idle), so a no-output `read -s` is caught one round trip after the first key; "every change" reworded to "every observed change". (both)
- One line in flight per connection (Tower rejects a second; the box queues it locally), so lines cannot hog the lock. (claude)
- Causal old-Tower probe: `input-subscribe` then `ping`; a `pong` before any `input-mode` = unsupported. (codex)
- `line` ids: integer ≥ 1, strictly increasing; no usable id → existing `error` frame, no result. (codex)
- Setting is origin-wide (stated); clear-all is per origin. (codex)
- Cross-window storage: ordinary localStorage last-write-wins, stated as such. (codex)
- Credential patterns specified exactly (case, boundary, lengths), added github_pat_, glpat-, ASIA, AIza, JWT, bearer. (codex)
- Masked field: autocomplete/spellcheck/autocorrect/autocapitalise off, password managers suppressed where possible. (codex)
- Record-level `w` timestamp for eviction/expiry; no auto-focus on touch tab switches; AF_LOG_INPUT_SIGNAL caveat cross-referenced from R5. (claude)
- Dropped Alt+Enter (claude's cut): Tab already hands text to the agent's composer.

Not adopted:
- Cutting R8 (codex): the architect asked for it; trimmed to "dependencies, plan names the interface shape".
- Cutting the Tab hand-off and image paste (claude): Tab is how `/` and `@` completion work from the box (measured); image paste avoids a silent no-op in the box and reuses the existing upload.

## 2026-12-08: on hold at spec-approval

- Spec sent to the owner as decision main-163. Not approved. The owner's words, relayed by the architect: "I really don't like the 'just the input' design. We should go either one way or the other. Fully commit to wrapping everything or leaving things the way they are and patching them." He has asked for an experiment on a wrapper design for Claude Code first.
- Instruction: stay at the gate; no plan, no build, no `porch approve`. The Tower half (line frame under the submit lock, hidden-input report) and the box are the likely input half of a wrapper; the experiment decides.

## 2026-12-09: closed unbuilt

- The owner ruled for the wrapper (main-170, "wrap"): the terminal is wrapped, not patched. Issue #2120 is closed and this project ends at the spec, unbuilt. No porch commands run after the ruling.
- The spec's input rules (R2 keys, R3 sending under the submit lock, R4 storage, R5 hidden input, R6 wire frames, R8 box without xterm) carry into issue #2136; its builder (spir-2136) reads them from this branch.
