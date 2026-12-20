# Spec 2493, iteration 1: answers to review

All points accepted; the spec was changed for each.

## Codex (REQUEST_CHANGES)

1. Missing template sections: added Assumptions, Solution Approaches, Open Questions, Test
   Scenarios, Risks and Mitigation, References; Success Criteria moved to the template's place.
2. `MachineManagerState` shared by three reads: the served state now has its own type,
   `MachineReadManager`, on `MachineStatus.machineManager` only; `/api/status` and
   `/api/machine-manager` carry only the additive `roleFile`, said explicitly.
3. `roleFile` lifecycle: defined as the configured path at this Tower session's latest launch
   attempt (success or failure), null without the setting and before any attempt; reconnect at
   Tower start counts as an attempt.
4. Exact append format: specified byte for byte.
5. Test scenarios: added stopped/failed fullscreen with Start, invalid paths (relative, empty,
   non-string), directory and permission failures, addition over a `~/.codev/roles/` override,
   absent-setting byte-identical role, `roleFile: null` without the setting.
6. Terminal id without a live session: both fields `null`; `lastDataAt` null when not finite.
7. Scope cut candidate: noted; the role file is kept because it is small (one config key, the
   writer, one state field).

## Gemini (REQUEST_CHANGES)

1. Template sections: as Codex 1.
2. Fullscreen chrome: `+ Shell` is hidden in the strip and in the Manager's line; the Machine view
   and the notifications are not mounted (so nothing calls `showTabsPane()`), no toasts; the status
   poll stays.
3. Machine-read type and CLI: as Codex 2; `afx machine` text prints the served state, `--json`
   passes it through.
4. Resume injects no role: specified when the text reaches the harness (a conversation's start),
   that the file is still read and checked on every launch path, and the docs tell the owner to
   `afx manager restart --new-conversation`. `.codex/skills/afx` named among the four skill copies.
5. `roleFile` never in the peer read: stated.
6. Test suggestions (no `+ Shell`, localStorage unchanged; `afx machine --tower` from the Manager
   before and after deny): both taken into Test Scenarios and item 3.
7. Cut `roleFile` from the state: not taken. The original issue asks that `afx manager status`
   show a role file in use, and a failed start must name its file; the lifecycle is now defined.
