# air-2226 thread

Issue #2226: dashboard tags, one conversation icon, and (added by the owner the same day) the
terminal as the default for every tab.

## 2026-12-11

- Tags: one helper, `launchTag` (sdk), used by the architect tab strip, the single-architect
  toolbar, builder rows and the VS Code tree. It gives nothing for `default` and for unrecorded, so
  only a profile, a one-off or an unreadable record carries a tag. Hover titles keep the full words.
  `afx status` is unchanged (its docs still say `unrecorded`, which is right for the CLI).
- One switch: the header's two-button "Conversation | Terminal" and the terminal-strip control are
  replaced by one icon button in the agent pane, at the right end of the terminal's controls, at the
  same place in both views. A browser scenario watches it on every frame across flips at 1280×800 and
  390×844. Turning the view off, and Try again, live in its long-press / right-click panel. The
  conversation header keeps its stream words and the one "View options" button.
- 15:40 UTC, first priority from the owner: the default changed under him. Cause: `readTabMode`
  returned `conversation` for a tab with no stored choice, so turning the setting on showed every
  Claude Code tab's conversation on every device. Now a tab with no stored choice is `terminal`; a
  flip stores `conversation` for that tab on that device. Turning the view off writes `terminal` for
  every flipped tab on open pages, so a later flip elsewhere changes no other tab here. Left as is: a
  device closed while the view was turned off and on again still remembers its own earlier flip.
- A failed setting read or write is marked only on the icon of the tab that asked (or a tab already
  flipped), so a tab nobody touched shows nothing new.
- Tests that assumed the old default now flip the tabs they need: drivers take `flipped: true` per
  tab and seed that device's storage (`rememberFlipped`), the rest stay unflipped and are asserted to
  show the terminal.
- apps/web vitest needs `NODE_OPTIONS=--no-experimental-webstorage` on Node 26 (native webstorage
  shadows jsdom's localStorage). Environment only; CI's Node is unaffected.
- PR #2228. The first dashboard-e2e.yml run failed only on the new one-icon scenario in Firefox at
  phone width: Playwright's Firefox holds no finger down, and its mouse under touch emulation started
  no press. The scenario now sends a held finger's pointer events there; Chromium keeps a real touch.
  The second run was green. A pre-existing flake, spec-823 builder attribution (a route callback
  still fetching when the page closes), passed on retry and is named in the PR body.
- 18:04 UTC: the owner approved the pr gate (ruling main-237), relayed by architect main. Merging
  with --merge once porch's merge task names the head and checks are green.
