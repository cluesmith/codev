# bugfix-2119 thread

## Investigate (2026-12-08)

Reproduced both faults against a scratch Tower (own home, state dir and ports; live Tower untouched),
with a Playwright probe that reads the real xterm instance and a TCP proxy that resets the link.

- **Replay timer.** First replay byte → first paint: 625 ms median (3 reloads), 514 ms after a
  reconnect. Root cause: `apps/web/src/components/Terminal.tsx` holds data frames in `initialPhase`
  until a 500 ms timer started at the first frame fires; nothing tells it the replay has ended.
  Tower already brackets a non-empty replay with `pause`/`resume` (#1047, `tower-websocket.ts`),
  but sends nothing for an empty replay and the web client ignores both frames.
- **Silent drop.** 53 keys typed with a 3 s reset from key 10: 24 never reached the shell, no sign
  on screen. Root cause: `term.onData` returns when the socket is not open. Two more paths drop the
  same way: the phone IME bridge's emit (returns false) and `VirtualKeyboard`'s `sendRawKey`.

Plan: a new `replay-complete` control frame, sent after every replay (empty or not) by both WS
attach sites; the client flushes on it, the 500 ms timer stays as the fallback for an older Tower.
A dropped-key count over the terminal fed by all three input paths, cleared by the next delivered
key; nothing is held or resent, nothing stored on the device.

Side observation (not this issue): after a reset, the delta-resume replay re-wrote the in-progress
line once (`$ pack my bo$ pack my bo…`). To look at during the fix.

## Fix (2026-12-08)

- Server: `replay-complete` added to `ControlMessage`; sent after every attach replay (empty or not)
  by `tower-websocket.ts` and the standalone `pty-manager.ts`. VS Code's adapter ignores unknown
  control types, so it is unaffected.
- Client: `Terminal.tsx` flushes on the frame and cancels the timer; the 500 ms timer stays as the
  fallback for an older Tower. Dropped keys are counted from xterm's `onData`, the IME bridge's emit
  and the virtual Esc/Tab, shown top-left ("N keys not sent: disconnected"), cleared by the next
  delivered key. Terminal replies (DA/CPR/DECRPM) neither count nor clear.
- Local note: on Node 26 the web vitest suite fails before any test body (Node's own `localStorage`
  global shadows jsdom's); `NODE_OPTIONS=--no-experimental-webstorage` restores it. CI runs Node 22.
