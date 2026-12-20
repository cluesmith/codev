# bugfix-2508 thread

Issue #2508: the conversation view stops at an old reply while the terminal goes on (phone, through the tunnel; record with compact boundaries; streams cut and rejoined).

## Investigate (2026-12-20)

- Ruled out with tests (a throwaway harness, not committed): the picture record (an image leaves Tower as a placeholder; a 1 MB record is a ~100-byte entry); a catch-up over 1 MiB (written as a window, and capped at 300 items / 640 KB, past which Tower sends reset plus a window); the page's ordering (file order, never by time; compaction paired by `isCompactSummary`); a /clear while the page is open; the tunnel's handling of a cut (ECONNRESET, the H2 stream reset).
- The real Tower stream plus the page's real `ConversationStreams` (apps/web streams.ts run in Node), cut three times with the log's numbers ("1083688 unread, plus 0"), always recovered. The stream path is byte-identical between c6bec3ad7 (the reporter's build and the consumer's copy) and main.
- The status line's one source is the stream's own `state` event (streams.ts `handle`), so "Collaborating · 3 s" meant a live stream; a rejoin far back gets reset plus a window written before state on the same connection.
- The cause, found from the architect's lead (every open begins with a ~663 KB window): live cards (whole, up to ~64 KiB twice a second) were queued behind the window. With W the window, C card bytes/s, R what the tunnel takes for the stream: whenever C·W/R > 1 MiB the queue passed the bound before the window was out, so the stream was ended mid-window, the page kept its cursor, rejoined, got the same window, was ended again, for as long as the agent wrote cards. Keeping the window's allowance longer does not change it (the same condition both ways; tried and reverted).

## Fix

- Tower (`stream.ts`), the cure: while a page's queue holds anything, a card's newer versions replace the held one; the newest goes once the queue is empty (looked at every 50 ms; Node's `drain` is not reliable here: `writableNeedDrain` can stay set with nothing queued) or just before its `live-end`. Entries and state as before. A no-progress rule, `CONVERSATION_STREAM_STALL_MS` = 60 s (past the tunnel's 30 s ping + 10 s pong, and the page's 45 s silence): a stream whose queue took no byte at all for that long is ended; a slow road is never.
- Page (`streams.ts`), hardening: a frame the page cannot read ends the connection (never skipped); logged with size and type only; rejoin with backoff; after 3 in a row with no entries read the header says "Behind: the conversation stream could not be read. Reload the page." until entries are read again.
- Took sibling fixes on the architect's word: 459603ae5 (IDE PATH tests; stream window-allowance test), b7c4bbb03 (shellper spawn test), 7c55e686c (comparer test, without its thread file). 459603ae5 went in before my stream.test.ts changes; its allowance assertion replaced a weaker one of mine.
- The three 1 MiB tests filled a stalled page's queue with cards; cards are now held, so they fill it with recorded entries.

## PR #2512 (2026-12-20)

- CMAP: gemini APPROVE, claude APPROVE (both HIGH); the architect's Codex review APPROVE. Phone screenshots, line shown and gone, looked at by the architect.
- On the architect's word, folded two review points into one push: a held card's stale version is no longer written just before its next one (test asserts one write); the `streamsEndedUnread` doc names the stall rule. Known limit put in the PR body: on a link whose queue never empties, a card waits until its end.
- Relayed by the architect (01:46), from codev-cloud main: stalled readers on one tunnel do not starve another stream (a fresh 1 MiB read completes in 0.2–0.3 s with 1–12 readers stalled; session window 2.3–4.1 MiB of 4). So what held this stream under ~80 KB/s is still unknown: the tunnel client's pipe on the machine (event loop, or the WebSocket send buffer while a terminal is busy) or the machine's uplink. Nothing Tower logs today tells these apart; proposed as a follow-up after #2512: a numbers-only diagnostic on the cut and stall WARN lines (ws.bufferedAmount, H2 session/stream windows, proxyRes buffered, event-loop delay), about 85 lines over tunnel-client.ts, tower-tunnel.ts and stream.ts plus a test. Not built.
- 01:58 UTC: the human approved the merge (merge-batch item main-441, relayed by the architect); PR #2512 merged by porch's merge task.
