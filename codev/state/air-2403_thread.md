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

## 2026-12-17 — main taken (2401 merged), page part built

Merged origin/main at 8190e9854 (with 2401, 2402, 2417, 2424). The merge was clean and nothing merged
used the old check. No shipped-skill hash test asked for regeneration.

Page part, as the issue's "What Open does with it":

- `StuckCard` (workspace-views) has an optional `openHref`: Open as a link in a new tab, used only when
  there is no `onOpen`, and only for a running session. It has a style rule so the link looks like the
  button. Noted in `docs/workspace-views.md`.
- `decisionsList` carries each workspace's `terminalOverTunnel` onto its stuck rows (false for the
  Machine Manager's and from an older Tower). `reportShapes` accepts the field only as `true` or absent.
- `DecisionsPanel` decides on its own. A page with a served key (`window.__CODEV_TOWER_KEY__`, via the new
  `servedWebKey()`) opens inline. Any other page opens inline when the row has the field, and otherwise
  Open is a link to `?tab=<tabId>` under `workspaceBase` (`stuckDashboardTarget` in targets.ts). The
  Machine Manager's card is unchanged.
- `Terminal` offers only the served key on its socket, never a stored one. Every page Tower serves
  carries its key (`injectWebKey`; the architect checked this too). So only a dev page or another
  origin's page loses a stored key there, as the issue intends.
- #2401's landing-page unit tests now give the page its served key, which the real landing page always has.
  Without it, those tests had become the host-page case, where Open is a link.
- Rides along, at the architect's request for the host: `fetchConversationSetting(base?)` and an
  exported `settingOf` in `apps/web/src/conversation/api.ts`. No behaviour change without a base.

Browser block "Issue 2403" in `spec-2294-stuck.test.ts`, at 390 px and 1440 px: served page with and
without the field (inline, the terminal works, a key typed reaches the agent); the landing page with its
key script taken out (inline with the field, its socket offers no key; a link without it, no socket);
another Tower's key left in storage throughout; and Tower's own workspace page at Tower's own address
(the terminal shows the agent's dialog and a key typed reaches it). The harness has no Codev Cloud
tunnel, so a keyless page's socket is refused there. That is right: the tunnel admission itself is
covered by the end-to-end test through the real `TunnelClient`.

Found by looking at the screenshots, not by the test: the link form of Open drew as an empty blue box on
the landing page. The Machine view colours every link (`.codev-machine a`), and the card's rule had the
same specificity, so the stylesheet order decided. It is now scoped under the card
(`.decisions-card a.decisions-submit-btn`), and the browser test checks that the link's text and background
colours equal a real `decisions-submit-btn` button's in the same place. Both widths pass. The screenshots
are in `codev/reviews/air-2403/`, phone first.

## 2026-12-17 — PR #2433, CI found two faults of mine

- porch's tests check runs only the codev package's suite, and I had run only a subset of the web app's
  tests. CI's web job failed 22 tests in `Terminal.clipboard`, `Terminal.image-paste-opt-out` and
  `Terminal.auto-focus`: their `lib/api.js` mocks gave `getWebKey`, which `Terminal` no longer imports,
  and not `servedWebKey`, so `Terminal` threw. The mocks now give `servedWebKey`, and all 18 Terminal
  test files pass. The other tests that mock `getWebKey` don't render `Terminal` and still use it.
- The dashboard run failed `spec-2041-pane`. Its fixture page stands in for the landing page that hosts
  the Machine Manager pane, but Playwright serves it, not Tower, so it had no served key. It relied on
  the key that visiting `/` leaves in storage, which a terminal socket no longer offers. The real
  landing page is served with its key, so the fixture now copies its stored key into
  `window.__CODEV_TOWER_KEY__` before the bundle loads, as Tower's page has it. The test process still
  never reads a key.
- Lesson: a change to what a shared component imports needs the whole suite of the package that owns
  it (here apps/web's), not only the codev package that porch checks.

## 2026-12-17 — gate approved; merging

CI was green on b5a026f8b (dashboard, Windows, every PR check). The `pr` gate was requested on 43dba3ac0,
which is that head plus porch's records. The owner approved PR #2433 at 22:32 UTC, through the
architect. Approval recorded with porch. Next: porch's final record, `codev check pr` CLEAR on the head
it names, then a merge commit of exactly that head.
