# Issue #2427: the after-Enter check on a real Claude Code

- 2.1.351 (Claude Code), `--safe-mode --tools "" --strict-mcp-config --model haiku`, 120x40, under node-pty in a new empty scratch folder
- delivery: the production `deliverAgentMail` over a scratch sqlite mailbox, `makeDeliveryPorts`' own classify, fingerprint, write, echo and after-Enter check, Claude's gate profile. No Tower.
- folder-trust question answered: 1 (the architect's word, for this folder only)
- completed; processes left after one SIGTERM: 0

| row | trials | check said submitted | Claude took it (judged apart) | check wrong | reported not-submitted | a turn running at the write | queued shown | placard shown |
|---|---|---|---|---|---|---|---|---|
| 1 idle short | 5 | 5 | 5 | 0 | 0 | 0 | 0 | 0 |
| 2 idle long | 5 | 5 | 5 | 0 | 0 | 0 | 0 | 0 |
| 3 mid-turn short | 5 | 5 | 5 | 0 | 0 | 5 | 5 | 0 |
| 3 mid-turn long | 5 | 5 | 5 | 0 | 0 | 5 | 5 | 0 |
| 4 redraw at the Enter | 4 | 4 | 4 | 0 | 0 | 0 | 0 | 0 |
| 4 redraw 150 ms after the Enter | 2 | 2 | 2 | 0 | 0 | 0 | 0 | 0 |

## What the sender waits for (the pass that wrote the frame: what `afx send` awaits)

- before this issue (no after-Enter check), idle short: median 52 ms, max 52 ms (min 51, n 5)
- now, idle short (row 1): median 155 ms, max 158 ms (min 153, n 5)
- before, idle long: median 95 ms, max 95 ms (min 92, n 5)
- now, idle long (row 2): median 199 ms, max 200 ms (min 197, n 5)
- now, mid-turn (row 3): median 158 ms, max 199 ms (min 156, n 10)
- the after-Enter check alone, every row with it: median 103 ms, max 105 ms (min 101, n 26)
- before rows judged taken: 10 of 10

