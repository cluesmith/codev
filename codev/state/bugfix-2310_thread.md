# bugfix-2310: the delivery gate reads a command echoed above its panel as typed text

## Investigate

- **Root cause.** `classifyBuffer` (`servers/render-gate.ts`) calls every located box that holds
  normal-intensity text `user-text`. Claude Code echoes a command above the panel it opens (`❯ /config`), and
  the panel's top rule bounds that echo like a box. #2290 taught the conversation view the difference (the cursor is
  in a box that holds text; a panel's last row says what Esc does) in `composer.ts`, after the gate's verdict. So
  the view says "no box" and everything that goes by the gate's `detail` says "a person is typing": the hold reason,
  the owner notice (an architect's is dropped), the served state and #2294's Stuck item.
- **Measured** on every recorded Claude Code screen, chunk by chunk, macOS and Windows:
  - where a person typed, the settled screen always has the cursor shown and in the box;
  - 20 chunks of one recording are half-drawn frames over a real draft, the cursor hidden and elsewhere. So the
    gate may use the cursor only while it is shown. The footer holds either way;
  - no panel reads as an empty box, and nothing here changes which screens are empty;
  - a permission prompt has the same fault while the turn's prompt is still on screen above it.
- **What a panel is called.** `no-composer-marker`, as `/rewind` already is: "no input box". No new code: #2214's
  words, the notice, the state and the Stuck item already go by it, and older CLIs know it.
