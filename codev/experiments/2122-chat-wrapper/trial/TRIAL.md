# Trying the chat view (Experiment 2122 prototype)

A separate test Tower runs this branch on port 14321 of this Mac (127.0.0.1 only), with its own
state, sockets and scratch workspace. The live Tower is not involved. Its one architect is Claude
Code on your own sign-in, started with `--model opus`. It is a real Codev architect in a throwaway
project, so treat anything it proposes to do as a test.

## Connect it to Codev Cloud (once)

From a shell tab of the live Tower, at the codev checkout:

```
bash .builders/experiment-2122/codev/experiments/2122-chat-wrapper/trial/connect-trial-tower.sh
```

It prints the name it registers under (`codev-trial`) and the only folder it writes to, the test
Tower's own state directory, then asks before going on. It shows a sign-in code: approve it on
your device. At the end it prints the name Codev Cloud gave (`codev-trial`, or `codev-trial-2` if
that is taken) and its address. The test Tower then appears in your Codev Cloud Tower list beside
the real one.

## Open it

```
https://cloud.codevos.ai/t/codev-trial/workspace/L3ByaXZhdGUvdG1wL2MyMTIyLTE0MzIxL3dzLWNsYXVkZQ/?view=chat
```

(Put the name it printed in place of `codev-trial` if it differs.) Without `?view=chat`, the same
address shows today's terminal. On a phone the dashboard opens on its Work tab: tap **Architect**.

## Switching

- **Terminal** (top right) shows the real terminal underneath. **Chat** (bottom right) comes back.
  Nothing is lost either way: it is the same Claude Code session.
- Esc and Enter typed into an *empty* chat box go to the terminal: Esc interrupts, and Enter
  confirms anything the page cannot see.

## What works in the chat view

- **The conversation:** your prompts, replies, tool calls (click to open the output), thinking (as
  a line with its duration; Claude Code does not record thinking text), slash command output.
- **Mail as cards:** each `afx` message is one line that opens on a click. **Hide mail** removes
  them all. Task notifications and the architect's own `afx send` are cards too.
- **Typing:** instant and local. The draft survives a reload and a dropped connection. Nothing is
  sent without your Enter. While the agent works, Enter queues the line (it runs after the turn,
  and is not shown until then).
- **Answering:** permission prompts (Allow; Allow, don't ask again; Deny; Answer in terminal),
  the question tool, and plan approval (Approve plan / Keep planning) appear as cards.
- **Stop:** the Stop button, or Esc in an empty box. Stopped before Claude answered, your message
  comes back into the box.
- **Images:** paste one into the box.
- **Mode:** the Mode button cycles manual, accept edits, plan, auto. The label updates at the next
  turn.

## What falls back to the terminal

- Slash-command menus and pickers. A full command typed into the box works (`/compact`, `/clear`,
  `/model <name>`; please don't use `/model`, as it changes your default for new sessions).
- The `@` file picker (a path typed in full works: `@src/fixture.ts`).
- Claude Code's start-up screens (folder trust, sign-in). This folder is already trusted.
- Anything Claude Code shows but does not record (spinner, token counts).

## Worth trying

1. **A long reply:** "Explain how this project is laid out, then write a 40-line README for it."
   Text appears as whole blocks, a little after the terminal shows it, not word by word.
2. **A permission prompt:** "Run `ls -la` and tell me what is here." Answer it from the card.
3. **A question:** "Ask me, with your question tool, which of two names I prefer for src/fixture.ts."
4. **Mail:** from a shell tab at the codev checkout, run
   `node .builders/experiment-2122/codev/experiments/2122-chat-wrapper/trial/send-sample-mail.mjs`.
   Four builder messages arrive. Open one, then try **Hide mail**. The architect may answer them.
5. **Stop** a long reply part-way, and once right after sending.
6. **The phone:** the same address at phone width. The page should never scroll sideways.
7. **Terminal and back**, mid-conversation.

Known rough edges: after a reload right after a Stop, the status may say "Working…" for up to a
minute (issue #2128). Markdown is shown as plain text.

## Disconnect and stop it

From a shell tab of the live Tower, at the codev checkout:

```
bash .builders/experiment-2122/codev/experiments/2122-chat-wrapper/trial/disconnect-and-stop-trial-tower.sh
```

It deregisters `codev-trial` from Codev Cloud, deletes the test Tower's registration file, and
stops the test Tower and its Claude Code session.
