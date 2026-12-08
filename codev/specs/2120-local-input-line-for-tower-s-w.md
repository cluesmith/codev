# Specification: Local input line for Tower's web terminal

<!--
SPEC vs PLAN BOUNDARY:
This spec defines WHAT and WHY. The plan defines HOW and WHEN.
-->

Issue #2120. Starts from the typing experiment, issue #2116 (write-up
`codev/experiments/2116-instant-typing/notes.md` on branch `builder/experiment-2116`, questions 2,
5 and 7), and from its prototype ("candidate A", about 600 lines under
`apps/web/src/experiments/typing/` on that branch). Nothing from that branch is merged; this
project builds the production version.

## Problem Statement

In Tower's web terminal a typed key appears only after a full round trip to Tower and back. On a
local Tower that is 11–21 ms and nobody notices. Reached through Codev Cloud, or from a phone on a
mobile network, it is what the link costs: the experiment measured 0.2 s per key at 100 ms of delay
each way and 1.2 s per key at 600 ms. Typing a paragraph into an agent at that speed is painful,
and editing it (Backspace, moving the cursor) is worse, since every edit waits for the round trip
too.

Three further pains come with it:

- **Keys typed while the connection is down are lost, with no sign.** A connection reset lost 27–28
  of 53 keys in the experiment; the line on screen simply read `pack my bgs and then some`.
- **Half-written prompts are lost** on a reload, a dropped connection, or a phone that drops the
  page from memory.
- **Phone keyboards fight the terminal.** Autocorrect and autocomplete edit text that has already
  been sent; the dashboard keeps an elaborate bridge (`imeInput.ts`, Issue #1883) to turn those
  edits into Backspaces plus new text, and it can still diverge.

Who is affected: anyone using Tower's dashboard over a slow link: through Codev Cloud, from a
phone, or from a laptop on poor Wi-Fi. The owner uses the dashboard this way daily.

## Current State

- **Every key is a round trip.** xterm.js sends each keystroke as a data frame on the terminal's
  websocket (`0x01` prefix); Tower hands it to `PtySession.handleUserInput`, the program echoes
  it, and the echo comes back. The character appears only then. Measured (experiment, Q1),
  median key-to-paint: bash 11 / 211 / 616 / 1,213 ms and Claude Code 21 / 221 / 622 / 1,223 ms
  at 0 / 100 / 300 / 600 ms of added one-way delay.
- **A reset drop loses keys silently.** While the socket is closed, `onData` returns without
  sending. (Saying so is issue #2119, separate from this project.)
- **Nothing typed is kept on the device.** A draft lives in the agent's own composer, on the
  server side. Command history is the program's (bash's, Claude Code's), reached with arrows over
  the same slow link.
- **The phone path** routes soft-keyboard edits through `TextareaMirror` in `imeInput.ts`, and a
  row of virtual keys (`VirtualKeyboard.tsx`: Esc, Tab, sticky Ctrl, sticky Cmd) that act on
  xterm's `onData`.
- **Mail and typing are separate paths.** Every *message writer* (`afx send`, cron, interrupts)
  goes through the mailbox, the render gate, and the per-terminal submit lock
  (`session-submit.ts`, Issues #1273 and #1365; lock order per-agent → per-terminal). A human's
  keystrokes deliberately take no lock ("the human is the composer's owner"), but they are seen
  by the gate: `PtySession.write` advances `inputSeq` and `lastInputAt`, which hold mail while a
  person types (#1473, #1664).
- **The experiment's prototype** proved the idea: a text box under the terminal painted each key
  in about 1 ms at every delay, kept 53 of 53 keys through a reset, kept the draft through a
  reload, and passed 16 of 16 behaviour checks. It sent the line as client-framed data frames,
  took no lock, could not see a password prompt (it showed and stored a password typed at
  `read -s`), and was reachable only by a URL flag.

## Desired State

A person who turns the input line on gets a text box under every terminal the dashboard shows.
They type and edit there on the device; each key appears at once, whatever the link. Enter sends
the line to the terminal as their own typing. Sent lines (history) and the unsent text (draft)
are kept on the device, so a reload or a dropped connection loses nothing, and Up/Down bring back
earlier lines without a round trip. When the program asks for hidden input (a password prompt),
the box masks what is typed and keeps none of it. Menus, yes/no prompts and interrupts still work
from the box without reaching for the terminal. With the setting off, nothing changes for anyone.

### R1. Where it appears, and the setting

1. **Setting, per device: Off (default), On, Phones and tablets.** "Phones and tablets" means the
   device's primary pointer is coarse (`(pointer: coarse)`), the same test the dashboard's touch
   keyboard bridge already uses. The setting is kept in this browser's storage for the page's
   origin, and applies to every Tower page served from that origin: a local Tower
   (`localhost:4100`) has its own setting, and every Tower reached through one Codev Cloud origin
   shares one. A change takes effect at once in every open dashboard window on the device.
2. **Where the setting lives:** a new button in each terminal's floating controls (beside
   Refresh and Scroll to bottom) opens a small menu holding the three choices, **Clear this
   terminal's history and draft**, and **Clear all typing history on this device**, with one
   line saying what is kept. It is reachable whether the box is on or off, on desktop and in the
   phone layout.
3. **When on**, the box sits directly under the terminal in every terminal pane the dashboard
   renders (architect, builder, shell tabs; desktop and phone layouts). It grows with its content
   to six rows, then scrolls. On a device whose primary pointer is fine (a mouse or trackpad),
   opening or switching to a terminal tab puts focus in the box. On a touch device it does not,
   since focusing would raise the on-screen keyboard on every tab switch; a tap on the box focuses
   it.
4. **When off**, the dashboard is exactly today's: no box, no new control frames sent, and Tower
   does no extra work for that terminal.

### R2. Keys (focus in the box)

| Key | Box has text | Box empty |
|---|---|---|
| Enter | Send the line, then Enter (R3) | Enter to the terminal (confirm a menu, answer a prompt) |
| Shift+Enter | New line in the box | New line in the box |
| Tab | Send the text without Enter, then a Tab as its own write 50 ms later; focus moves to the terminal, so the agent's own `/` and `@` completion takes over (measured in the experiment: `/hel` became `/help`, `@src/fix` completed to the file) | Tab to the terminal |
| Esc | While walking history: back to the draft. Otherwise nothing | Esc to the terminal |
| Ctrl+C | With a selection in the box: copy (the browser's own). Without: `^C` to the terminal at once, ahead of anything pending (R3.10); the box keeps its text | `^C` to the terminal at once |
| Ctrl+D | Native editing | `^D` to the terminal |
| Up | From the box's first line: previous history entry | Previous history entry |
| Down | From the box's last line: next history entry, ending at the draft | Next history entry |
| Alt+Up / Alt+Down | Up / Down arrow to the terminal, in the terminal's current cursor-key mode (menus) | Same |
| Anything else | Edits the box natively (including the platform's own text shortcuts) | Same |

- A key that commits an IME composition (`isComposing`, or `keyCode` 229) is never taken as one of
  the keys above; it belongs to the composition.
- Clicking or tapping the terminal focuses it and types into it directly, exactly as today. The
  box adds a surface; it takes nothing away.
- **Single keys sent from the box** (the "Box empty" column, `^C`, the arrows) go as today's data
  frames: they are keystrokes, not lines. If the connection is down they are not sent and the box
  says so ("Not connected: Enter was not sent").
- **Phone virtual keys.** With focus in the box, the virtual keys act as the same keys would on a
  hardware keyboard in the box: Esc and Tab follow the table above; sticky Ctrl followed by a
  letter sends that letter's control character to the terminal and inserts nothing in the box
  (Ctrl then C is `^C`); sticky Cmd then V pastes the clipboard into the box, Cmd then C copies the
  box's selection, and Cmd with any other key does nothing. With focus in the terminal they behave
  as today.
- **Pasting.** Text pastes into the box natively. An image pasted into the box (where image paste
  is allowed today) is uploaded as today (`/api/paste-image`) and its returned path is inserted
  into the box at the cursor; while disconnected, the box says the image was not uploaded.

### R3. Sending a line

1. **Path.** Enter sends the line as a single **line frame**, a new control frame on the terminal's
   own websocket (R6). It is the person's own typing: it never goes through `/api/send`, the
   mailbox, or the render gate, and it is not counted, held, or audited as mail.
2. **Tower writes the line under the per-terminal submit lock**, the same lock every message writer
   takes (`session-submit.ts`), so a line can never land between a delivery's text and its Enter,
   and a delivery can never land inside a line. The line takes **only** the per-terminal lock,
   never the per-agent serializer, and nothing inside it waits on a per-agent lock, so the lock
   order (per-agent → per-terminal, never the reverse) is untouched.
3. **The line is a third kind of lock holder, with its own acquisition: wait, then abandon.** Today
   the lock has two kinds of holder: operator actions (`--interrupt`, `--escape`, the delayed
   `^C`), which wait (unbounded behind another operator, and behind a delivery up to a 2 s ceiling,
   after which they write **unserialized**), and deliveries, which decline at once on contention.
   A line does neither. It waits up to **2 s** for the lock; if the lock is still not free, it
   writes **nothing**, its result is `busy` (R6), and the text comes back to the box (R3.11). It
   never writes unserialized. This is a new acquisition mode, deliberately not the existing
   ceiling (whose expiry writes anyway), although both are 2 s. Against each other holder:
   - **delivery:** fully serialized. A line queued or writing makes a delivery decline, as any
     holder does; a line behind a delivery waits for it, up to the 2 s.
   - **operator action:** a line behind an operator waits for it, up to the 2 s. An operator
     behind a line treats it as it treats a delivery: it waits under its existing 2 s ceiling, and
     a line is not counted as an operator, so that ceiling stays armed. A line writes for at most
     about 0.75 s (R3.8), so the ceiling does not expire behind one line; if it ever does, the
     operator writes as it would past a delivery, and the line's result is `interrupted`. Operator
     actions are otherwise unchanged.
   - **another line** (from another connection): serialized; the second waits up to its 2 s.
4. **Framing**, chosen by Tower at write time, with the same constants Tower uses for a message
   (`message-write.ts`, Issue #1567):
   - text with no newline and at most 256 UTF-8 bytes: one write, then Enter 50 ms later;
   - text with a newline, or longer than 256 bytes: one bracketed paste (`ESC[200~` … `ESC[201~`,
     newlines as CR inside, any paste markers inside the text removed), in pieces of at most
     512 bytes written 5 ms apart, then Enter as its own write 80 ms after the last piece,
     outside the bracket;
   - "send without Enter" (Tab) writes the same pieces and no Enter; the Tab follows as its own
     write 50 ms later, inside the same lock.
5. **When the paste is bracketed.** Bracketed when **either** Tower's mirror of the terminal's
   screen shows the program has turned bracketed-paste mode on, **or** the terminal runs an agent
   whose harness deliveries already write bracketed (the `writeStrategyForApp` rule: claude and
   codex). Otherwise not bracketed. Why two sources: deliveries go only to agents with a gate
   profile, where a per-harness rule exists; a line goes to any terminal, including shells, where
   only the program's own mode can say. The harness rule is a floor because the mirror can be
   seeded torn after a Tower restart (`session-screen.ts`, #1361) and miss a mode set long ago;
   a shell's readline turns the mode on again at every prompt, so a shell's mirror heals at its
   next prompt. The mirror's mode is read through a field a test pins, as `cursorHidden` is.
6. **Multi-line text to a program that does not take pastes whole.** When a line holds a newline
   and will not be bracketed (R3.5), Tower writes nothing and answers `unbracketed`. The text comes
   back as R3.11 brings back any unsent line, and the notice says "This terminal runs each line as
   it arrives. Press Enter again to send it that way." Enter on that same text, unchanged, sends
   it with confirmation (`lines: true`), and Tower then writes it as a terminal paste would deliver
   it: newlines as CR, in the same 512-byte pieces 5 ms apart (not message-write's per-line
   pacing, so the 0.75 s bound of R3.8 holds), each line running as it arrives, as pasting into the
   terminal does today. macOS's stock bash 3.2 is one such program.
7. **It counts as typing**, for every purpose Tower counts typing: it advances the terminal's input
   signal (`inputSeq`, `lastInputAt`), so a delivery that classified the screen before the line
   aborts in its in-lock precheck and re-holds, and the 300 ms input settle applies after it; it
   counts as the owner's live input (Spec 2093); and its Enter fires the `'submit'` delivery
   trigger, emitted once the line's submission has completed and the lock is released (not from
   inside the lock, which is where routing the Enter through `handleUserInput` would emit it).
   A person sending lines one after another therefore holds mail, as a person typing does today.
8. **Size limit.** A line is at most **64 KiB** of UTF-8 (about 0.75 s of writing as a bracketed
   paste). The box refuses a longer one before sending ("Too long to send as one line (64 KiB).
   Paste it into the terminal instead.") and keeps the text. Tower rejects a longer frame
   (`rejected`) without writing.
9. **One line at a time per connection.** The box sends a line only when no earlier line from the
   same connection is awaiting its result; a line Entered meanwhile waits on the device, shown as
   queued, and goes when the result arrives. Tower answers a second `line` that arrives while one
   from the same connection is pending with `rejected`, writing nothing. So no connection can hold
   the terminal's lock continuously.
10. **Order on one connection.** Input from one connection reaches the terminal in the order it was
   sent: a data frame (a single key from the box, or typing straight into the terminal on the same
   page) that arrives while a line from that connection is pending waits until the line is
   written. Two kinds of input are exempt and go at once: a `^C` (so an interrupt is never held
   behind a line), and the terminal replies xterm sends because the program asked (they are not
   typing). A `^C` that lands while that connection's line is being written makes the line's
   result `interrupted`. The cost, stated: keys typed straight into the terminal right after
   sending a line wait for it, typically 50–130 ms and at most the 2 s wait plus the write.
   Typing from *other* connections (another window, another device, the VS Code terminal) is not
   ordered against a line, as typing is not today.
11. **The box after Enter.** The box clears at once, so the next line can be typed while this one
   travels. When Tower's result arrives:
   - `written`: the line enters history (subject to R4.3).
   - `unbracketed`: as R3.6.
   - Anything else, or the connection closing before a result: the text is never re-sent
     automatically. If the box is still empty, the text goes back into it; otherwise it becomes the
     newest history entry, held in memory only if R4.3 forbids keeping it, and the notice says
     "Not sent: press ↑ to get it back". The notice names the cause: `busy` (a message delivery or
     another line held the terminal), `not-writable` (the terminal is not taking input),
     `dropped`, `interrupted` or a closed connection ("part or all of it may have reached the
     terminal: check before sending again"), `rejected`.
12. **While disconnected** (socket not open, or open but Tower's support not yet confirmed, R6.4):
   typing works; Enter keeps the text in the box and says "Not connected, so nothing was sent.
   Your text is still here: press Enter again once reconnected." Nothing is ever sent on reconnect
   without a fresh Enter.

### R4. What is kept on the device

1. **Where.** The browser's `localStorage` for the page's origin, one record per terminal tab.
   Key: `codev.inputLine.v1:<tower path>|<workspace>|<tab id>`, where `<tower path>` is the page's
   path up to the workspace segment (so Towers sharing an origin through Codev Cloud never share
   records), `<workspace>` is the workspace's encoded path segment, and `<tab id>` is the
   dashboard's tab id (`architect`, a builder's id, a shell's id), which, unlike the terminal id,
   survives a Tower restart. The same workspace opened under a different page path (for example
   through a proxy prefix) has a separate record. Value:
   `{ "v": 1, "w": <epoch ms of the record's last write>, "history": [{ "t": <epoch ms>, "text": <string> }], "draft": { "t": <epoch ms>, "text": <string> } | null }`.
   A record with no history and no draft is removed, not stored. The setting (R1.1) is
   `codev.inputLine.v1.mode` = `"off"` | `"on"` | `"touch"`, one per origin.
2. **Caps and expiry.** History: at most 200 entries, each at most 8,000 characters (longer lines are
   sent whole but not kept), consecutive duplicates kept once, entries older than 30 days dropped.
   Draft: saved as it changes (debounced), dropped after 7 days. One record: at most 64 KiB
   (oldest history entries dropped to fit). All of this feature's records together: at most
   512 KiB (the records with the oldest `w` dropped to fit). Sizes are measured as the stored
   string's length in UTF-16 code units, as `localStorage` counts them. Expired entries, and
   records whose `w` is older than 30 days, are removed when the dashboard loads and whenever a
   record is written.
3. **Never kept** (neither as history nor as a draft):
   - a line or draft that **starts with a space** (the shell's `ignorespace` habit);
   - anything typed **while the box is masked** (R5);
   - a line or draft **shaped like a credential**: one in which any of the patterns below matches
     anywhere in the text, on any of its lines. Each pattern is case-sensitive unless marked, and a
     prefix counts only at the start of the text or after a character that is not a letter, digit,
     `_` or `-` (so `task-…` is not `sk-…`):

     | Shape | Pattern |
     |---|---|
     | OpenAI / Anthropic-style key | `sk-` then 20 or more of `[A-Za-z0-9_-]` |
     | GitHub token | `gh[pousr]_` then 30 or more of `[A-Za-z0-9]`; or `github_pat_` then 22 or more of `[A-Za-z0-9_]` |
     | GitLab token | `glpat-` then 20 or more of `[A-Za-z0-9_-]` |
     | AWS access key id | `AKIA` or `ASIA` then exactly 16 of `[A-Z0-9]`, not followed by another of them |
     | Google API key | `AIza` then 35 of `[A-Za-z0-9_-]` |
     | Slack token | `xox[abprs]-` then 10 or more of `[A-Za-z0-9-]` |
     | Private key | `-----BEGIN ` … `PRIVATE KEY-----` on one line |
     | JSON Web Token | `eyJ` then 10+ of `[A-Za-z0-9_-]`, `.`, 10+ of `[A-Za-z0-9_-]`, `.` |
     | Bearer header (case-insensitive `bearer`) | `bearer ` then 20 or more of `[A-Za-z0-9._~+/=-]` |
     | Assigned secret (case-insensitive keyword) | `password`, `passwd`, `pwd`, `token`, `secret` or `api_key`/`api-key`/`apikey`, then optional spaces, `=` or `:`, optional spaces, then a run of 8 or more non-space characters containing at least one digit |

   Such text still works in the box and survives a dropped connection (it is in memory), but not a
   reload. This is a guard against common shapes, not a guarantee that no secret is ever kept: a
   secret that matches no pattern, typed at a prompt Tower cannot detect (R5.4), is kept like any
   other line. The menu's one-line description says so. Each pattern is tested with a match and a
   near miss.
4. **Cleared by:** **Clear this terminal's history and draft** (that tab's record); **Clear all
   typing history on this device** (every record with this feature's prefix on this origin: all
   Towers and workspaces served from it); the browser's own site-data clearing. Turning the setting off
   keeps existing records (so turning it on again restores them) until they expire or are cleared.
   Clearing touches only keys with the `codev.inputLine.v1` prefix.
5. **Storage unavailable or full.** If writing fails, the oldest of this feature's records are
   dropped and the write retried once; if it still fails (or storage is refused outright), the box
   keeps working with history and draft in memory only and says once "This browser is not keeping
   your typing history". It never removes anything outside its own prefix.
6. **Two windows on the same terminal** share the record, with ordinary `localStorage`
   semantics and nothing stronger. Each window reads the record fresh immediately before every
   write and writes it back in the same task, so lines sent from both windows are normally both
   kept; two writes that interleave between one window's read and its write lose the earlier
   (last write wins). The draft stored is the last one written, by either window. The text shown
   in each window's box is that window's own and is not synced between open windows; a window
   loads the stored draft only when its box mounts. Different devices keep separate records;
   nothing is synced between devices.

### R5. Hidden input (password prompts)

1. **Tower reports whether the terminal is reading hidden input**, defined as: the terminal's line
   discipline has echo **off** while canonical (line) mode is **on**. That is the state `sudo`,
   `ssh`, `passwd`, `read -s` and `getpass()` put the terminal in. A program that does its own
   echo (bash's readline prompt, Claude Code, codex, any raw-mode TUI) runs with canonical mode
   off and is *not* hidden. Measured during this spec on macOS through a PTY: bash prompt
   `ECHO=0 ICANON=0`; `cat` `ECHO=1 ICANON=1`; `read -s` and `getpass()` `ECHO=0 ICANON=1`; a Node
   raw-mode program (Ink, as Claude Code uses) `ECHO=0 ICANON=0`. Reading it from another process
   with `stty -a` on the terminal device took 2–8 ms.
2. **Tower only reads the terminal's settings; it never changes them.** It reads them only for a
   terminal with at least one subscribed connection (R6), and only on these triggers, never more
   than once per 300 ms per terminal (a trigger inside that interval is served at its end):
   - **output settled:** new output arrived and the terminal has then been quiet for 300 ms. This
     catches a prompt that prints text (nearly all of them) soon after it appears;
   - **the person is about to type:** the box re-sends `input-subscribe` when it gains focus and on
     its first keystroke after 2 s without one, and Tower samples on each. This catches a change
     with no output at all (`read -s` with no prompt text, a script's `stty -echo`), one round trip
     after the first key;
   - **a connection subscribes.**

   A streaming agent, whose output never goes quiet for 300 ms, is not sampled during its turn
   unless the person starts typing in the box; an idle terminal nobody types into is not sampled
   again. Tower sends `input-mode` to a connection in answer to each of its `input-subscribe`
   frames and whenever a sample differs from the last value it sent that connection: it reports
   **every observed change**, and a change between samples that reverts before the next sample is
   never seen. It works for sessions already running when Tower is upgraded, including those
   under a shellper started by an older version.
3. **The box, when hidden:** it switches to a masked field (each character shown as a dot),
   labelled "Hidden input: not shown, not kept", with autocomplete, spellcheck, autocorrect and
   autocapitalisation off and password-manager prompts suppressed as far as each browser allows.
   Enter sends the line as in R3. History walking is off. Nothing is written to storage, and any
   draft already stored for this tab is deleted the moment the report arrives. Text already in the
   box at that moment is masked at once. After a send the box is empty. When the terminal stops
   being hidden, any masked text still in the box is discarded ("Hidden text discarded: the prompt
   ended"), never revealed. A hidden send that fails goes back into the box only if the box is
   empty and the prompt is still hidden; otherwise it is discarded, and never put in history. ("Not kept" is about the device and Tower's own records. The existing
   `AF_LOG_INPUT_SIGNAL` diagnostic, off by default, logs everything written to a terminal
   verbatim, typed or sent from the box, as it does today.)
4. **What this does not cover, stated as limits:**
   - A program that draws its own password field in raw mode (an `inquirer`-style prompt, a
     curses pinentry) is indistinguishable from any other TUI and is not detected. R4.3's
     patterns and the leading-space rule are the only guards there.
   - **Reporting takes time:** a prompt that prints text is detected 300 ms after its output goes
     quiet, plus the link's one-way delay to reach the box; a prompt that prints nothing is
     detected one round trip after the first key typed in the box. Characters typed into the box
     before the report arrives are shown in clear until it does; they are masked, and removed from
     storage, when it arrives.
   - **Windows Towers** (ConPTY has no such setting) and any terminal whose settings cannot be
     read report `unknown`. The box then works as for visible input and shows a standing hint
     "Hidden prompts are not detected on this terminal". R4.3 still applies.

### R6. Wire contract (Tower ↔ dashboard)

New control-frame types on the existing terminal websocket (`0x00` prefix, JSON), added to the
shared `ControlMessage` type in `packages/types/src/websocket.ts`:

| Direction | Frame | Payload | Meaning |
|---|---|---|---|
| dashboard → Tower | `input-subscribe` | `{}` | This connection has the input line on. Tower samples the terminal (R5.2), answers with `input-mode`, and keeps sampling on R5.2's triggers while at least one subscribed connection is open. Sent on every (re)connect, and again on the box's focus and first keystroke after 2 s idle (R5.2). Idempotent. |
| Tower → dashboard | `input-mode` | `{ "hidden": true \| false \| null }` | `null` = cannot be determined (R5.4). Sent only to subscribed connections: in answer to each `input-subscribe`, and on every observed change. |
| dashboard → Tower | `line` | `{ "id": <integer ≥ 1>, "text": <string>, "enter": <bool>, "then": "tab" (optional), "lines": true (optional) }` | Write a whole line (R3). `id` is strictly increasing on a connection. `enter: false` writes no Enter (Tab hand-off). `then: "tab"` adds a Tab 50 ms after the text, inside the lock. `lines: true` confirms sending multi-line text unbracketed (R3.6). |
| Tower → dashboard | `line-result` | `{ "id": <integer>, "status": "written" \| "busy" \| "not-writable" \| "dropped" \| "interrupted" \| "unbracketed" \| "rejected" }` | Exactly one per `line` that carries a usable `id`, in the order received. `written`: every byte reached the terminal. `busy`: the lock was not free within 2 s; nothing written. `not-writable`: the terminal could not take input; nothing written. `dropped`: a write failed partway; part may have reached the terminal. `interrupted`: a `^C` from this connection, or an operator action past its ceiling, landed while the line was being written; it may be cut or cleared. `unbracketed`: multi-line text that would not be bracketed, without `lines: true`; nothing written. `rejected`: invalid fields, over 64 KiB, an `id` not greater than the last one on this connection, or a line already pending on this connection; nothing written. |
| Tower → dashboard | `error` (existing type) | `{ "reason": "bad-line-frame" }` | A `line` frame with no usable `id` (missing, not an integer, below 1). Nothing written, no `line-result`; the connection stays open. |

1. **Who can reach them:** any client that can already open the terminal's websocket, which Tower
   authenticates at the upgrade (the Tower key). `line` grants nothing a data frame does not
   already grant (typing into that terminal); `input-mode` reveals only whether echo is off.
2. **Tower never logs or stores a line's text**, and never puts it in `global.db`; its logs may
   carry a line's id, length and status. (The `AF_LOG_INPUT_SIGNAL` diagnostic is as R5.3 says.)
3. **Other clients are unaffected:** Tower sends `input-mode`, `line-result` and the new `error`
   reason only to a connection that sent `input-subscribe` or `line`, so the VS Code terminal,
   `afx attach`, and older dashboards never see a new frame.
4. **Mixed versions.** A Tower that predates this project ignores unknown control frames, so a line
   sent to it would vanish. The dashboard therefore sends no `line` on a connection until that
   connection has received Tower's first `input-mode`. It detects an older Tower causally, with no
   timeout: right after `input-subscribe` it sends a `ping` (which every Tower answers with `pong`,
   in order). A `pong` that arrives with no `input-mode` before it means the Tower does not support
   the input line. Against such a Tower the box keeps working for typing and history, refuses to
   send, and says "This Tower does not support the input line yet: update Tower". In practice the
   page and Tower are the same version, since Tower serves the page; this covers a stale cached
   page.

### R7. Phone

1. The box replaces the touch keyboard bridge **for text typed in the box**: it is an ordinary text
   field, so autocorrect, dictation, cursor placement and selection work natively and nothing
   reaches the terminal until Enter. The bridge stays for typing directly into the terminal.
2. When the box puts input on the terminal (a line, or a single key), it tells the bridge
   (`noteForeignInput`), so the bridge's mirror of the terminal's line stays honest when someone
   mixes the two.
3. At a phone-sized viewport the terminal, the box and the virtual keys are all visible together,
   with no horizontal scrolling.

### R8. The box without xterm (for a later view of the conversation itself)

The owner has asked whether the page could one day show a wrapper around the terminal (the
conversation itself) instead of the raw terminal. The input line is the input half of such a
wrapper. This project does not design or build the display half; it keeps the box ready for it.

1. **What the box depends on in xterm, and only through an interface.** The box's own code imports
   nothing from xterm. The terminal component hands it one small interface carrying these
   dependencies (the plan names its shape), filled from xterm and the socket today:
   - send a line, and receive its result (R3, R6);
   - send a single key as bytes (R2's "Box empty" column, `^C`, the arrows);
   - connection state, and Tower's `input-mode` reports (R5, R6);
   - **cursor-key mode** (normal or application), to encode Alt+Up/Alt+Down; read from xterm's
     modes. This is the one piece of terminal state the box reads on the page;
   - **move focus to the output** (the Tab hand-off);
   - **tell the phone bridge the line moved** (R7.2), which is xterm's textarea and exists only
     while xterm does.
2. **What is already Tower's, by design:** framing and bracketed-paste mode (R3.4–R3.6, read from
   Tower's mirror of the screen), hidden-input state (R5), the submit lock and per-connection order
   (R3), and the line's result. None of these needs xterm on the page.
3. **What a conversation view would need from Tower instead:** a channel carrying the R6 frames
   (today's terminal websocket, or any successor with the same frames); the cursor-key mode, which
   Tower's screen mirror already knows and would report, or Tower encoding named keys itself; and,
   for menus and yes/no prompts, a way to show the person what a single key will answer, which is
   the display half and out of scope. The focus hand-off and the phone-bridge note would fall away
   with xterm.

### Not in this project

- Local echo in the terminal itself (experiment candidate B) and keeping the terminal's screen on
  the device (candidate C). Both are parked in the write-up with the conditions for revisiting.
- Issue #2119: painting the replay without the half-second timer, and showing keys dropped while
  disconnected when typing directly into the terminal.
- Holding mail while someone composes in the box (see Open Questions, decided: not held).
- The VS Code terminal and `afx attach`: unchanged.

## Success Criteria

- [ ] **Instant keys.** In the box, key-to-paint (keydown to the first animation frame after the
      box's `input` event, headless Chromium, real keyboard events) has median ≤ 34 ms and
      p95 ≤ 50 ms at 0 and 300 ms of added one-way delay and during a reset drop, measured once on
      a scratch Tower through a delay proxy and recorded in the review.
- [ ] **Nothing lost.** Through a reset drop, every key typed into the box is still in the box
      (53 of 53 in the experiment's fixture), and the draft survives a reload during and after the
      drop.
- [ ] **No send without Enter.** After a drop with text in the box and an Enter pressed while
      disconnected, nothing reaches the terminal on reconnect until a fresh Enter.
- [ ] **A line never splits a delivery.** With a delivery's text→Enter window in flight, a line
      sent at any point is written entirely before or entirely after it; the terminal receives
      neither interleaved bytes nor a shared Enter (Tower test with controlled timing, both
      orders).
- [ ] **Lock bound.** A line whose lock is held past 2 s is not written and returns `busy`; the box
      gets the text back. No line ever writes outside the lock. An operator action queued behind a
      line keeps its 2 s ceiling armed (the line is not counted as an operator), and a delivery
      declines while a line is queued or writing.
- [ ] **One line at a time.** A second `line` on a connection while one is pending is `rejected`
      with nothing written; the box queues a second Entered line locally and sends it after the
      first's result.
- [ ] **Framing.** A short single line arrives as one write plus Enter 50 ms later; a multi-line or
      >256-byte line arrives as one bracketed paste in ≤512-byte pieces plus Enter 80 ms later,
      when and only when R3.5 says bracketed (mirror mode on, or a claude/codex terminal, including
      one whose mirror lacks the mode); multi-line text reaches bash 5.x as one paste and runs on
      Enter, and reaches Claude Code's composer as one message with its newlines. Multi-line text
      to a terminal that would not bracket returns `unbracketed` with nothing written, and is
      written line by line only after the confirming second Enter.
- [ ] **Counts as typing.** A line advances `inputSeq`/`lastInputAt`, counts as owner live input,
      and fires `'submit'` after its Enter; a delivery whose gate sampled before the line re-holds.
- [ ] **Per-connection order.** An Enter pressed on the empty box right after sending a line reaches
      the terminal after that line's own Enter. A `^C` sent while a line waits or writes reaches the
      terminal at once (and a line it lands inside returns `interrupted`); terminal replies are not
      held.
- [ ] **Hidden input.** At `read -s` in a shell tab, with and without prompt text, the box turns
      masked once Tower's report arrives (for the no-text case, after the first key typed in the
      box); after that nothing typed is shown in clear, no history entry or draft is stored for
      it (storage inspected), and a draft stored before the report is deleted; after the prompt
      ends the box is normal again, and masked text left unsent is discarded.
- [ ] **Sampling only on R5.2's triggers.** With no subscribed connection, Tower runs no `stty` (or
      equivalent) for that terminal; with one, an idle terminal nobody types into is sampled once,
      a terminal with continuous output is sampled only on box focus or typing, and never more
      than once per 300 ms.
- [ ] **Every key rule in R2** has a test, including IME composition, Ctrl+C with and without a
      selection, Up/Down at first/last line of multi-line text, and the phone virtual keys with
      focus in the box.
- [ ] **Kept on the device.** Caps (200 entries; 8,000 chars; 64 KiB per record; 512 KiB in all,
      evicting by oldest `w`), expiry (30 days history, 7 days draft, 30 days record), the
      never-kept rules (leading space, each credential pattern with a match and a near miss,
      masked) for both history and draft, and both clear actions are tested against real
      `localStorage`; clearing leaves every key outside the feature's prefix untouched.
- [ ] **Setting.** Off by default; On shows the box on every terminal; "Phones and tablets" shows it
      only where `(pointer: coarse)` matches; changes apply at once in open windows. With the
      setting off, the dashboard sends no new frame and renders no box (Playwright).
- [ ] **Mixed versions.** Against a Tower that ignores the new frames, the box refuses to send and
      says so, decided by the `ping`/`pong` order with no timeout; a client that never subscribes
      receives no new frame type; a `line` with no usable `id` gets the `error` frame and nothing
      is written.
- [ ] **Line text is never logged or stored by Tower** (test asserts no log line contains a sent
      line's text, and nothing is written to `global.db`).
- [ ] **Phone.** Playwright at a phone-sized viewport (390×844, touch): box, terminal and virtual
      keys visible together, no horizontal scroll, the virtual keys route as R2 states, and a line
      typed in the box reaches the terminal.
- [ ] **Box free of xterm.** The box's modules import nothing from `@xterm/*` (a test fails if they
      do); every terminal dependency reaches the box through R8.1's interface.
- [ ] **End to end on a real Tower:** Playwright against a scratch Tower (own home directory, state
      directory and ports) types into the box, sends to a bash tab, sees the output, walks
      history, reloads and finds history and draft, and meets a `read -s` prompt masked.
- [ ] Existing unit, Tower and Playwright suites still pass; `npm run build` and `npm test` green.

## Constraints

- **No Baked Decisions section** in the issue. Its "Settled by the experiment" list is honoured as
  written; where this spec goes further (drafts follow the never-kept rule too; any newline makes
  a line a paste, as the prototype measured, rather than message-write's four-line threshold;
  multi-line text to a program without bracketed paste needs a confirming Enter), the
  requirement says so. The prototype's Alt+Enter ("send without Enter") is dropped: Tab already
  hands text to the agent's composer, and the goal does not need a second way.
- **Mailbox rules (arch-critical).** Message writers go through mailbox + gate + per-terminal lock;
  human typing does not go through the mailbox. The line is human typing that *also* takes the
  per-terminal lock as a leaf, as a third kind of holder with a wait-then-abandon acquisition
  (R3.3). Lock order per-agent → per-terminal is preserved (R3.2). Operator actions keep their
  semantics: they wait behind a line as behind a delivery, under the same 2 s ceiling, and a line
  is bounded at 64 KiB (about 0.75 s of writing), so that ceiling does not expire behind one.
- **Server/client isolation (#1189).** The new frame types live in `codev-types`, the only package
  both sides import. The sdk is not involved.
- **Hidden-input detection needs a POSIX terminal** (macOS, Linux). No native addon may be added;
  the terminal's settings are read with the system's `stty` or an equally dependency-free means.
  Windows reports `unknown` (R5.4).
- **Tests never touch the live Tower** (port 4100, `~/.agent-farm`). Any Tower a test needs is a
  scratch one with its own home directory, state directory, socket directory and ports, as
  `playwright.peers.config.ts` and the experiment's `harness/scratch-tower.sh` do. If that harness
  is reused, its `stop --clean` must wait for the processes to exit before deleting the scratch
  home (architect's note: otherwise an exiting Claude Code recreates it).
- **No screenshots or logs** showing this machine's paths, load or account names in the PR or the
  issue. Fixtures use fixture text only.
- **Browsers:** current Chromium, Safari (iOS and macOS) and Firefox. Masking must work in all
  three.

## Assumptions

- The dashboard page and Tower are the same version in normal use, since Tower serves the page
  (directly or through Codev Cloud's relay, which passes websocket frames through unchanged).
  R6.4 covers the exception.
- Claude Code and codex accept typed input mid-turn (both carry `queuesInputMidTurn`), so a line
  sent while the agent works is queued by the agent, as typing is today.
- Programs that read passwords at a terminal use the line discipline (canonical mode, echo off),
  as `sudo`, `ssh`, `passwd`, `getpass()` and `read -s` do. Measured for `read -s` and
  `getpass()`; the others are documented behaviour of `readpassphrase`/`getpass`.
- `node-pty` exposes the terminal device's name for sessions Tower spawns directly, and Tower knows
  the child process id of shellper sessions, from which the device can be found.
- `localStorage` is available in the browsers above; R4.5 covers when it is not.

## Solution Approaches

### Sending the line

**Approach 1: client-framed data frames (the prototype as is).** The dashboard frames the line and
writes the pieces as ordinary data frames, timing the Enter itself.
- Pros: no Tower change; already built and measured.
- Cons: takes no lock, so a line can land inside a delivery's text→Enter window and leave with the
  delivery's Enter as one message (the hazard #1273 exists to exclude); the dashboard's timers run
  on the far side of the link, so a slow link stretches the gap between text and Enter
  unpredictably; no result, so a line that fails partway is invisible; the framing duplicates
  `message-write.ts` in a second place.
- Risk: low to build, medium in production (the delivery race, rare but silent).

**Approach 2: a line control frame, framed and written by Tower under the per-terminal lock
(recommended).** The dashboard sends the whole line in one frame; Tower frames it with
`message-write.ts`'s constants, takes the per-terminal lock as a leaf, writes it as typed input,
and answers with a result.
- Pros: a line can never interleave with a delivery or an operator action; framing has one home
  and its timers run next to the PTY; Tower reads bracketed-paste mode from its own screen mirror;
  a result tells the box what happened; the line still bypasses mailbox and gate, as typing should.
- Cons: a new frame type and a small Tower change in mailbox territory; needs mixed-version
  handling.
- Risk: medium (lock semantics), bounded by tests on the existing lock's test seams.

**Approach 3: send the line as mail (`/api/send`).** Rejected by the experiment (Q2): it would be
held while the agent is busy though the person chose to send it, counted and audited as mail, and
not counted as live input (owner time, the submit trigger).

### Detecting hidden input

**Approach A: Tower reads the terminal's line-discipline state, sampled on output settle and on
typing (recommended).** Read echo and canonical-mode flags from the terminal device, only for
subscribed terminals, after output goes quiet and when the person starts typing in the box.
- Pros: catches every line-discipline password prompt, whatever its wording or language; no
  program-specific rules; measured to distinguish prompts from readline and TUIs; cheap (2–8 ms
  per read, rarely triggered).
- Cons: POSIX only; a short window before the report arrives (R5.4); misses raw-mode password
  fields.

**Approach B: recognise prompts in the output text** ("Password:", "passphrase").
- Cons: wording and language vary, and an agent's output that merely contains the word would mask
  the box. Rejected.

**Approach C: a native `tcgetattr` binding, or a new shellper protocol message.**
- Cons: a native module is a build burden on every platform; a shellper message would not cover
  sessions under shellpers started before the upgrade, which outlive Tower restarts. Either could
  replace the read later without changing the wire contract.

### Where the setting lives

**In each terminal's floating controls (recommended)**: findable from the thing it changes,
reachable when the box is off, and present in both layouts. The alternative, a dashboard-wide
settings page, does not exist today and would be a project of its own.

## Open Questions

### Critical (blocks progress)

None.

### Important (shapes design), decided here, open to the owner at the gate

1. **Should composing in the box hold mail, as typing in the agent's composer does today?**
   Decided: **no.** The draft lives on the device, so a delivery cannot merge with it, and a draft
   left on a phone would otherwise hold an agent's mail indefinitely. The cost: mail can reach the
   agent moments before the person's Enter, so their line lands as input queued behind that
   message's turn. A presence frame could restore holding later without changing anything else.
2. **Windows Towers** report `unknown` for hidden input. Decided: the box works there with a
   standing hint (R5.4), rather than being unavailable. The alternative is to refuse the box on a
   terminal whose state is unknown.
3. **Label of the third setting.** The issue says "phones only"; the test is a coarse pointer,
   which includes tablets, so the label is "Phones and tablets".

### Nice-to-know

1. **Can single keys be made faster?** Not without local echo: what a single key does (pick a menu
   item, answer y/n, interrupt) is decided by the program, so nothing can be shown before the
   program answers. This project sends them at once and says when they could not be sent; their
   round trip stays.
2. **On by default for phones once used?** The owner's call after use. The "Phones and tablets"
   setting means that becomes a change of default, not new work.

## Test Scenarios

**Box, unit level (dashboard):** each R2 key in both columns; IME composition Enter; Ctrl+C with
and without selection; Up/Down from first/last line of multi-line text; history walk back to the
draft; Esc leaving a history walk; send while disconnected keeps text; result handling for each
status and for a closed connection, with the box empty and non-empty; a credential-shaped failed
line goes to memory-only history; 64 KiB refusal; a second Entered line queued until the first
result; `unbracketed` then a confirming Enter; `input-subscribe` re-sent on focus and on the first
keystroke after 2 s idle; no auto-focus on tab switch under a coarse pointer.

**Storage, unit level:** caps and eviction order (entry count, entry size, record size, total
size, by oldest `w`); expiry on load and on write; never-kept rules for history and draft, each
credential pattern with a match and a near miss; both clear actions leave foreign keys untouched;
storage throwing on write and on read; two windows writing one record in turn.

**Tower, unit level:** line under the lock against an in-flight delivery (line first, delivery
first) with controlled clocks: no interleaving, no shared Enter; lock not free within 2 s →
`busy`, nothing written, and never a degraded write; a delivery declines while a line is queued;
an operator behind a line keeps its ceiling, and an operator past its ceiling makes the line
`interrupted`; `not-writable` before the first byte; a write failing partway → `dropped`; over
64 KiB, invalid fields, a non-increasing `id` and a second pending line → `rejected`; no usable
`id` → `error`; framing for short, long, multi-line, bracketed by mirror mode, bracketed by the
harness floor with a mirror lacking the mode, `unbracketed` without confirmation, line-by-line with
it, without Enter, with Tab; the mirror's bracketed-paste field pinned; input signal, owner time and
`'submit'` after the lock is released; a data frame after a line on the same connection waits for
it, a `^C` and a terminal reply do not, and a `^C` inside the write makes the line `interrupted`;
a data frame from another connection does not wait; no log line contains the text; `input-mode`
sent only to subscribers, in answer to each `input-subscribe` and on each observed change;
sampling only on R5.2's triggers and at most once per 300 ms; a real PTY running `read -s` (with
and without prompt text) reports `hidden: true`, a bash prompt and a raw-mode program report
`false`; a session whose device cannot be read reports `null`.

**Playwright, dashboard fixture (fake terminal socket, no Tower):** setting off → no box and no new
frames; each mode, including "Phones and tablets" under touch emulation; the menu's clear actions;
masked mode on an `input-mode` report, with the stored draft deleted and the field's autocomplete
and spellcheck off; masked text discarded when the report flips back; older-Tower detection by
`pong` order; phone viewport layout and virtual keys with focus in
the box; image paste inserts the returned path.

**Playwright, scratch Tower (own home, state and ports; never 4100):** a line reaches a bash tab and
runs; multi-line as one paste; history across a reload; draft across a reload; `read -s` masked and
nothing stored; a reset drop through a delay proxy keeps every key; the key-to-paint measurement
for the review.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A line held behind the lock makes the box feel stuck | Low | Medium | Deliveries hold the lock for ~50–130 ms typically; a 2 s bound returns the text with a reason (R3.3) |
| A password typed before the hidden report arrives is shown briefly | Medium | Medium | Masked and purged from storage on arrival (R5.3); window stated (R5.4); sampling on output settle and on the first keystroke keeps it short |
| A raw-mode password field is not detected and the text is kept | Low | High | Credential patterns and leading-space rule (R4.3); limit stated in the menu |
| Storage fills the origin's quota and breaks other dashboard storage | Low | Medium | 512 KiB total cap with eviction; never touches other keys (R4.2, R4.5) |
| `stty` sampling costs CPU on a busy machine | Low | Low | Only subscribed terminals, only on R5.2's triggers, at most once per 300 ms (R5.2) |
| The line path breaks the delivery gate's assumptions | Low | High | The line advances the same input signal keystrokes do, so in-lock prechecks abort as for typing (R3.7); lock-order tests |
| A client pipelines lines and keeps the lock busy, deferring mail | Low | Medium | One line in flight per connection (R3.9); a person sending lines continuously holds mail as typing does |
| An implementer reuses the operator ceiling and gets an unserialized write | Medium | High | R3.3 names the wait-then-abandon mode and why it differs; a test asserts no degraded line write |
| A torn mirror after a Tower restart sends multi-line text to an agent unbracketed | Low | Medium | The harness rule is a floor for claude/codex (R3.5); for other programs, the confirming Enter (R3.6) |
| Keys typed straight into the terminal right after a line wait for it | Low | Low | Typically 50–130 ms; `^C` and terminal replies exempt (R3.10) |
| A stale cached page sends lines to an older Tower that drops them | Very low | Medium | No `line` until `input-mode` received; deterministic detection (R6.4) |
| Mixed typing in box and terminal confuses the phone bridge | Low | Low | The box reports its writes to the bridge (R7.2) |

## References

- Issue #2120 (this project); issue #2116 (the experiment) and its write-up,
  `codev/experiments/2116-instant-typing/notes.md` on `builder/experiment-2116` (Q1, Q2, Q5, Q6, Q7)
- Prototype: `apps/web/src/experiments/typing/` on `builder/experiment-2116`
- Issue #2119: replay timer and dropped-key sign (separate)
- `packages/codev/src/agent-farm/servers/session-submit.ts` (Issues #1273, #1365: the per-terminal lock)
- `packages/codev/src/agent-farm/servers/message-write.ts` (Issue #1567: framing)
- `packages/codev/src/terminal/pty-session.ts` (`handleUserInput`, `write`, input signal: #1473, Spec 2093)
- `packages/codev/src/agent-farm/servers/tower-websocket.ts`, `packages/types/src/websocket.ts` (frames)
- `apps/web/src/lib/imeInput.ts` (Issue #1883), `apps/web/src/components/VirtualKeyboard.tsx`
- Spec 1313 (mailbox, render gate), Issue #1664 (only a human at the line holds mail)
