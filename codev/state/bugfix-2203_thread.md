# bugfix-2203 — Terminal toolbar: remove the "Option-drag to select" hint

## Investigate (2026-12-10)

**Reproduced.** On unchanged code, `reconnect-and-osc52.spec.ts`'s "tracks the mouse" check passes in
Chromium: once the fake PTY writes `\x1b[?1002h` the toolbar reads "Option-drag to select" left of
the refresh button. The jsdom test `Terminal.osc52.test.tsx` passes the same way.

**Where it comes from** (all added by #2149, in PR #2187, bugfix-2179):
- `apps/web/src/components/Terminal.tsx`: a `selectHint` state, a `term.onWriteParsed` watcher that
  sets it from `term.modes.mouseTrackingMode` (its only purpose is that state), its
  `trackingDisposable.dispose()` in cleanup, and the `selectHint` prop on `TerminalControls`, which
  renders `<span className="terminal-select-hint">`.
- `apps/web/src/components/terminal.css`: the `.terminal-select-hint` rule.

**Stays:** `macOptionClickForcesSelection: true` (Option-drag selects), and `selectKey` /
`nativeSelectKey`, which still feeds `handleOsc52` for the refused-copy note in `osc52.ts`.

**Docs:** neither `codev/` nor `codev-skeleton/` (nor `docs/`, READMEs, CHANGELOGs) mentions the
toolbar hint; the #2149 commits touched no docs. So the issue's docs item changes nothing.

**Scope:** a few dozen lines of deletion plus test updates. Fits BUGFIX.
