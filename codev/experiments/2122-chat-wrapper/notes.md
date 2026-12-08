# Experiment 2122: A wrapper around the agent terminal (the conversation drawn by the page), for Claude Code

**Status**: In Progress · **Date**: 2026-12-08

Brief: GitHub issue #2122 (seven questions, a prototype, four rules, and a closing recommendation
between exactly two roads). Harness in scope: **Claude Code only**.

## Goal

**Question.** How hard is it to stop showing an agent's raw terminal in Tower's dashboard and show
a **wrapper** instead (the conversation drawn by the page, with the page's own input, the terminal
behind it only as a fallback), for Claude Code? The answer serves a decision between two roads:
**(1) wrap fully**, or **(2) leave the terminal and patch it**.

**Candidates** (from the issue), for where the conversation comes from:

- **(a)** the terminal app stays as it is in its PTY; the page draws from what Claude Code already
  records and reports: the session transcript file (`~/.claude/projects/<cwd>/<session>.jsonl`)
  and the lifecycle hooks Tower already installs;
- **(b)** Claude Code run headless, structured both ways (`claude -p --input-format stream-json
  --output-format stream-json`), no terminal app;
- **(c)** the Claude Agent SDK.

### Hypotheses (written before anything was built, run or measured)

These are predictions. Each one has a criterion that can fail, scored in Results without changing
the criterion.

- **H1, completeness of (a).** For a scripted session, the transcript file holds every element the
  terminal app shows: the person's prompts, assistant text, tool calls with their input, tool
  results, sub-agent work, and the inter-agent messages delivered into the session; it does **not**
  hold assistant text as it streams (a text block appears only once it is complete). Thinking is
  present in some form (whole or summarised). The hooks add what the transcript lacks: that a
  permission prompt or question is on screen right now, and when a turn ends.
- **H2, lateness of (a).** Each element appears in the transcript no more than **1 s** after the
  terminal app first paints it (median ≤ 0.5 s, worst ≤ 1 s, over the elements of the scripted
  session), **except** assistant text, which the transcript gets only when its block is complete:
  its lateness is about the time the block took to stream.
- **H3, completeness of (b).** Headless stream-json with partial messages streams assistant text
  as it is generated (first text visible earlier than in (a) by most of the block's duration),
  plus tool calls, tool results, thinking and sub-agent messages; permission prompts and questions
  reach the host as structured requests it can answer itself.
- **H4, sign-in.** (a) and (b) both complete a turn on a subscription sign-in with no API key in
  the environment, and nothing in Anthropic's published Claude Code documentation forbids either
  when the person runs their own unmodified `claude`. (c) is steered by the documentation to API
  keys and is dropped as a production road (architect's ruling: paper only unless text allows it).
- **H5, interactive (a).** Of the twelve interactive items in question 3, the wrapper over (a)
  handles **at least six itself** (no terminal needed): permission prompts, the question tool,
  plan approval, Esc to interrupt, input queued while the agent works, and `/clear` `/compact`
  and model and mode switches typed as commands. It must fall back to the terminal for slash-
  command menus, the `@` file picker, image paste, and the trust and sign-in screens.
- **H6, mail.** On a fixture session, inter-agent mail (afx messages, task notifications, system
  reminders) takes at least **30%** of the conversation's rendered height in the terminal today,
  and at most **10%** in the wrapper, where each item is one closed line that opens on demand.
  No change to the mailbox, the render gate or the per-terminal lock is needed for (a).
- **H7, input.** The typing experiment's input box (#2116, candidate A) carries over: every key
  paints locally, a draft survives a reload and a dropped connection, and nothing is sent without
  a fresh Enter.
- **H8, the prototype.** Candidate (a) can be carried to the issue's bar behind `?view=chat` in
  **at most 1,500 lines** of prototype code (client and server together): a real turn with tool
  calls, a permission prompt answered from the wrapper, a question answered, an interrupt, a
  collapsed afx message opened, a switch to the raw terminal and back with nothing lost, and a
  phone-sized viewport (390 × 844) with no sideways scrolling.

Prior, stated now so it can be overturned: the expected recommendation is road (1) with candidate
(a) first, for Claude Code only, because (a) leaves every terminal-dependent path (mailbox, gate,
interrupt, attach, resume, shellper) as it is.

### Success criteria → verdicts

| Verdict | Requires |
|---|---|
| (a) is complete enough | H1 holds for every element kind except streaming text |
| (a) is timely enough | H2's bounds hold |
| (b) streams | H3 holds: text deltas arrive before the block completes, prompts arrive as requests |
| Sign-in | H4 holds for (a) and (b) on the subscription sign-in, quoted from current docs |
| Wrapper handles the interactive surface | H5: ≥ 6 of 12 items handled without the terminal |
| Mail collapses | H6: ≥ 30% today, ≤ 10% in the wrapper, mailbox untouched |
| Input carries over | H7: all three checks pass in a real browser |
| Prototype in budget | H8: every listed behaviour shown, ≤ 1,500 lines |

A bound missed in any measured case fails that verdict; the write-up then says where.

### Definitions (fixed now)

- **Element**: one user prompt, one assistant text block, one thinking block, one tool call, one
  tool result, one delivered inter-agent message.
- **First paint** (for H2): the first moment the terminal app's screen, as an `@xterm/headless`
  emulator rebuilds it from the PTY bytes, contains a distinctive substring of the element (the
  tool's argument, the text's first 24 visible characters). Transcript time: when a watcher on the
  file first reads the line holding the element.
- **Rendered height** (for H6): today, the rows the element occupies in the terminal's buffer once
  the session is over; in the wrapper, the CSS pixel height of its card, closed, over the
  conversation's total height. Both on the same fixture and the same viewport width.
- **Handles itself** (for H5): the person sees the item in the wrapper and can complete it without
  opening the raw terminal; a keystroke the wrapper sends into the PTY on their behalf counts.

## Scope

In: the issue's seven questions; candidate (a) as a flagged prototype on this branch; (a) and (b)
measured on the same scripted session; (c) on paper (sign-in and terms) and only probed far enough
to say what it adds over (b).

Out: Codex and Gemini's CLI (paper only, for question 7); shipping anything; load; any real
conversation, account name, machine path, usage or quota figure in a fixture, screenshot or log.
