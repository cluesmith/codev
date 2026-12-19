# Codex's box, captured (Spec 2414)

The nine `raw-<session>.jsonl.gz` here are copied byte for byte from
`codev/experiments/2414-codex-input-measurements/results/`, where the experiment's README says how they
were recorded (codex-cli 0.177.4, a 120 by 40 terminal unless a step resized it) and how they were
scrubbed. The tests read this copy, as `live/__tests__/captures/` is read for Claude Code.

Each line is one event, `t` in ms from the session's start:

| Field | What it is |
|---|---|
| `start` | the terminal's size and Codex's version, first |
| `o` | Codex's output, base64 |
| `i` | bytes written to Codex, base64; `who` is `tower` (a line as the message writer writes one) or `person` (a key), and `key` names a key |
| `mark` | the measuring script's name for the moment |
| `resize` | the terminal resized to `cols` by `rows` |
| `cut` | frames left out from here, and why (the `@` popup lists the account's other sessions) |
| `end` | last |

`codex-replay.ts` loads them. No test launches Codex: these stand in for it.
