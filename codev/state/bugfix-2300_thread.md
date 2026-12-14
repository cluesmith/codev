# bugfix-2300: `afx send --interrupt` and what is on the screen after its Ctrl+C

## Investigate

- **Reproduced at the route, on recorded Claude Code screens** (no Claude Code started): with `/config` or
  `/rewind` open, or a permission dialog up, the unfixed Tower writes Ctrl+C, the message and Enter, answers
  "delivered" and marks the row so. With `--force` it writes all three into the account dialog, where Enter ends
  the session. Eight of the new cases fail before the fix.
- **Root cause**: the interrupt is one locked write decided on one look taken *before* the Ctrl+C
  (`tower-routes.ts`, the `interrupt` branch). That look knows only the screens a person answers (first run, the
  account dialog, another choice dialog), not a panel or a permission dialog, and nothing looks again after the
  Ctrl+C, which is what changes the screen. The row is claimed `delivered` before anything is written. `--force`
  skips even the one look.
- **One hold of the terminal's lock, not two.** `afx interrupt` (#2290) writes its Esc and its Enter in two holds.
  Two such holds here would let a second interrupt's Ctrl+C go straight after the first one's, and two in a row
  make an idle Claude Code exit. So the Ctrl+C, the look and the message stay one submission.
- **A consequence of the rule as the issue words it**: an app Tower has no profile for (anything but Claude Code,
  codex and agy) has no input box Tower can read, so it gets the Ctrl+C and the message is held `no-profile`.
  Until now `--interrupt` was the one way to write to such an app. Told to the architect.
- The render gate and `composer.ts` are not changed: a sibling (#2310) works on those.
