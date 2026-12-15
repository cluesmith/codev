# air-2336: an agent with only a background task running is not working

## Where the state came from

Claude Code's Stop hook says whether the session's background tasks still run. Spec 1595's SC5 made the
store hold such an agent `working`, and the sdk believed that for 30 minutes even with a silent terminal.
The owner's ruling replaces SC5: the turn is over, so the agent is idle; the task is a detail.

## What changed

- **Store**: a turn end is always `idle`. `backgroundWork` is held beside it, cleared by a new turn or
  session or a turn end that says there is none.
- **A second hole**: a subagent left running in the background goes on calling tools, and each call is a
  `PostToolUse` hook of the same session. Flipping the Stop alone would have shown the agent working again
  from the first of them. The hook carries `agent_id` only inside a subagent, so the reporter marks those
  calls (`subagent: true`) and the store does not take them for a turn. An older Tower refuses the new
  field with a 400; the reporter's one resend drops it.
- **sdk**: the 30 minute hold is gone. `working` with `backgroundWork`, which only an older Tower serves,
  reads as idle, so a newer client beside an older Tower agrees.
- **Surfaces**: "background task running", in the muted colour, beside Idle: dashboard card, Workspaces
  tree, conversation state line, VS Code rows, Tower view and contextual panel.

## The one real session (small model, throwaway Tower)

1. Background shell task, turn ended: idle within half a second, the task beside it. Still so after Claude
   Code's 60 s `idle_prompt`. The task finished after 200 s: working, then idle with no task.
2. Background subagent making eight tool calls after the turn ended: idle through all of them, each hook
   carrying `agent_id`. Confirms the field, which I had only from the CLI's own documentation.
3. A message sent while that subagent ran was delivered at once: delivery reads the screen, not this state.

## Worth knowing

- The VS Code status bar count and activity badge count idle builders as waiting, so a builder whose
  background task runs is now in that count. That is "what it would show with no background task".
- A person who kills a background task from Claude Code's own screen may wake nothing; the words then stay
  until the next turn. The state is right either way.
- What one Tower tells another (`afx machine agents`) has the state and not the detail: that shape is an
  allowlist between machines of different versions, so I left it.
- Opening a Tower page's Overview makes that Tower check each harness's sign-in, so a trial Tower with the
  real home runs `codex login status` (status only). Answer `/api/machine` from a fixture to avoid it.
- `apps/web` unit tests need `NODE_OPTIONS=--no-experimental-webstorage` on Node 26 (already in
  lessons-learned; 243 failures without it, none with it).

## Reviews at the PR

- **claude: APPROVE**, with notes. Taken: a subagent's tool call now never takes an idle session to working,
  even when the turn end listed no background work; a test for an interrupt at a background subagent's ask;
  the wire doc says the detail can come with needs-input. I first thought Esc left the same hole; it does
  not, the store already ignores every report after an interrupt until a new prompt.
- **codex: REQUEST_CHANGES**, one point: a new hook script with a Tower not yet restarted resends a
  subagent's call unmarked, so that old Tower shows working. True, and kept: it is what that Tower did
  before, it ends at the restart, and not resending would leave a granted permission shown as needs-input,
  since the script cannot tell a background subagent from one inside the turn. Now named in the PR's limits.

## At the gate

PR #2346. Every check and the dashboard browser suite (run 49465222427) are green on 33582686b. One test of
another feature needed a retry, `spec-2269-requests.test.ts` ("on a phone: a sent request counts as
responding"), as it did in six earlier runs on four other branches. PR #2330 (the Stuck items) touches
`store.ts`, `stream.ts`, `machineTree.ts` and `MachineTreeView.tsx` near these lines: main is taken once
after it merges, on the architect's word.

## After the architect's read

Took main once at 4172bb52a, no conflicts; nothing new in it reads the working state. In the Workspaces tree
the words moved to where an asking builder's words are, so a builder's phase keeps its right-hand place.
Whoever merges second between this and PR #2330 or PR #2342 takes main then; the overlaps are
`conversation/__tests__/stream.test.ts`, `StateLine.test.tsx` and `types/src/conversation.ts`.

## Approved; main taken with Stuck in it

The owner approved the pr gate (main-307). Took main once more at 7e686613f, with Stuck (#2330) in it. Git's one
conflict was `conversation/__tests__/stream.test.ts`: two new tests at the same place, both kept. Stuck adds a rule
in the store that serves an ask the screen shows to be past as working or idle. An ask raised by background work
comes after the turn ended, so that one is now served as idle, beside the work; without it the conversation view
alone would have said Working while every other surface said Idle. One store test proves it, and fails without
the fix. Locally only the touched test files and Stuck's store tests ran. Next: porch's final record, then the
merge when the architect confirms the head.
