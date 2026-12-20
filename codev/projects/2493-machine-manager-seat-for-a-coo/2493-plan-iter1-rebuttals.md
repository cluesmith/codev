# Plan 2493, iteration 1: answers to review

All points accepted.

- Role heading format (both): the plan now uses the spec's exact format, no path in the heading.
- Reconnect (both): the spec is amended. Reconnect at Tower start is not a launch; a running Manager
  is kept, reconnected without an auto-restart (today's handling for any restart-option error), and
  the log line names the path; its next launch fails `failed`. `_roleFile` is module-level, set
  before writing, copied by `setState`, cleared by `initialStatus()`. Tests pin each path.
- `lastDataAt` finite conversion and a non-finite test (Codex): added.
- Start pressed in the Playwright stopped case (Codex): added.
- Machine-read refusal compared for both architect and Manager after deny (Codex): added; phase 4
  noted as depending on phase 2.
- Fullscreen DOM (Gemini): flag on `<body>`, page `.header` hidden by class, toast container too;
  `MachinePane` in fullscreen reads no shells and does not hold the terminal.
- File and function names (Gemini): `machine-status.ts` in types, `readMachineStatus`; `activityAt`
  taken from the served state, not from `agentStateOf`.
