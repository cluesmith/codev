# bugfix-2219: Tower e2e tests can pick the same port

## Investigate (2026-12-11)

`startTower()` (`__tests__/helpers/tower-test-utils.ts`), given no port, takes the first port from
14100 up that nothing answers on, and starts the Tower that binds it later. vitest runs three e2e
files at once, each in a process with its own sandbox and its own local key, so two files starting
together pick the same port. The Tower that loses the bind exits. `startTower()` does not see it:
it returns when *anything* answers on the port. From there the losing test talks to the other
file's Tower: 401 (other key) while that Tower runs, ECONNREFUSED once that file stops it.

The range 14100 to 14199 also overlaps fixed ports other e2e files own (14107, 14150 to 14190), so
a scan could take one of those too.

The two-Tower harness had both halves of the fix already: ports from the OS (`freeLoopbackPorts`),
and a wait for the line its own process prints once it holds the port (`boundByItsOwnProcess`). The
fix moves both into `startTower()`, so every caller gets them, and adds the key check.

No other e2e helper scans for a port. The product's `findAvailablePort` in `utils/shell.ts` has no
caller outside its own unit test.

Reproduced, 3 of 3 runs: `bugfix-2161-body-refusal`, `spec-2104-import-route` and
`spec-2136-setting` (all `startTower()` with no port) started together. Every run had the exact
`opening a shell: 401`; two of them failed all three files.
