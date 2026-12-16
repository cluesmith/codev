# air-2403 thread — a terminal's socket through Codev Cloud's tunnel, by the tunnel's stamp and the Origin

## 2026-12-16 — server part built

The issue changed twice while I started. I built it as it now reads: field `terminalOverTunnel: true` on
each workspace entry, a wrong subprotocol key does not spoil a socket that meets the three conditions,
origins compared parsed, fixed words for a missing and a different Origin, `/ide/` untouched.

What is in it:

- One decision, `decideWebSocketAuthorization(req, pathname, cloudServerUrl)` in `server-utils.ts`, replaces
  `isWebSocketAllowed` (its only production caller was the upgrade handler). It has a fixed reason for each
  refusal, in the style of `decideForwardAuthorization`, which I did not touch. Order: Host; a right key in
  the subprotocol admits any route; then, only on the two terminal routes and only with the tunnel's
  marker: stamped `codev-tower-key` (constant time), a connected registration, a readable server address,
  an Origin that is present, an Origin equal to the server's origin (both parsed as http(s) origins).
- The registered address is read from the live tunnel client (`TunnelClient.connectedServerUrl()`, null
  unless connected; `connectedCloudServerUrl()` in tower-tunnel.ts), not from cloud-config.json. A config
  edited on disk widens nothing: a new server address means a new client, connected to that server only.
  It is passed into `setupUpgradeHandler` as a required argument, so every caller must say what it uses.
- `TUNNEL_PROXY_HEADER` and `isOverTunnel` moved from tunnel-client.ts to server-utils.ts. tunnel-client
  re-exports them, so no importer changed. The reason: the decision needs the marker check, and importing
  tunnel-client from server-utils would make an import cycle (tunnel-client already imports server-utils).
- The two terminal route patterns are now constants in server-utils.ts. The decision and the handler's
  routing both use them, so they cannot drift apart.
- Refusal log line: `WS upgrade 401 <path> — <reason>`. It holds no key and no header value.
- `withTerminalOverTunnel` in machine-decisions.ts puts the field on `GET /api/machine/decisions` (this
  Tower's own read) only. It is not on the read sent to another Tower, the same as `requests` and `stuck`.
  `decisionsApi` is not raised.

Showing that each check matters (the architect asked for this): I ran the decision tests against nine
versions of the rule, each with one check taken out (Host, marker, route, stamped key, registration,
address, Origin missing, Origin compare, wrong-key-spoils). Each version failed at least one test. Without
their line, the registration, address and missing-Origin checks still refuse, but in the wrong words: the
rule fails closed either way, and the tests pin the words. The end-to-end test also fails against the old
rule (11 of 16).

Not done yet: the page part (DecisionsPanel's Open). It waits for #2401's inline session. The architect
will say when 2401 has merged; I take main then, build that part, and only then open the PR.
