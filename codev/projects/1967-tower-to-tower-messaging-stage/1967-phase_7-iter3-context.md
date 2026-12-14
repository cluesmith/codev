### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 7 is well tested, but peer state is not scoped to the active cloud registration.
- claude: APPROVE — Phase 7 is complete and faithful to the contract — all three cloud calls in one module, the call budget, report retries, cached listing with former names, and own-name adoption are implemented and directly tested; only minor nits remain.

### Builder Response to Iteration 1
# Phase 7, iteration 1: response to review

codex asked for changes (HIGH confidence). claude approved (HIGH), with four non-blocking
notes. codex's point is taken and fixed, as are claude's notes 1 and 3. Notes 2 and 4 are
answered below. Nothing is disputed.

## codex: peer state is not scoped to the active cloud registration

**Taken.** After this Tower registers again under another account, another Tower id or another
cloud, three things were still the previous registration's:

- the cached listing and its former names, on disk;
- the relay evidence, in memory;
- the listing's call budget.

So `afx peer list` could show the previous account's Towers, and the grant routes could resolve
a name against them. Neither spec says what a registration change does to the peer list. But a
list fetched for one registration is not another's, so I treated this as a defect, not a choice.
The cloud's same-account rule still refuses any relay across accounts, so nothing could cross
accounts. The Tower was showing and resolving the wrong list.

Changed:

- **The scope.** `peer_settings.listing_scope` (added to v21, which no shipped build has run)
  records the registration a listing was fetched under: the cloud's server URL, trailing slashes
  stripped, and this Tower's id (`listingScope` in `peer/peer-list.ts`). The API key is not part
  of it. A new key for the same Tower on the same cloud, as `afx tower connect --reauth` gives,
  keeps the list.
- **The store.** `writeListing` takes the scope (`fetchedFor`, required). A listing for another
  scope starts the former names afresh. `forgetListingUnlessFor(db, scope)` drops the Towers, the
  former names and the listing's fields in one transaction, unless they are the scope's. Grants
  are a human's decision and stay, as does the switch.
- **`PeerList`.** Every read goes through `scoped()` first: `relay`, `relayStated`, `cached`,
  `refresh`, `resolve` and `noteAuthOk`. It drops what was fetched or noted under another
  registration, and logs INFO once when it drops a list. With no registration nothing is
  dropped, since nothing can be sent until there is one. The check after the call (iteration 0's
  late fix) now also drops the previous registration's list.
- **The routes.** Every peer request calls `scopeToRegistration()` before its handler, so the
  grant routes and `GET /api/peer/limits`, which read the cache directly, never see another
  registration's list.
- **The budget.** The cloud client counts the listing budget per registration (origin and key).

Tests:

- `peer-list.test.ts`:
  - **codex's case:** cache account A with its relay noted available, then register as account
    B on a cloud that refuses. The list is empty and the former names are gone. The relay is
    `unknown` and not stated. `devvm` is refused as never listed, with the cloud unreachable.
  - The same Tower on the same cloud keeps its list, whatever its key and however its URL ends.
  - A change of cloud alone drops the list. The new cloud's budget is its own: it is called
    within 10 s of the old one's call.
  - A registration change during a call drops the previous list, and keeps nothing.
- `peer-routes-wiring.test.ts`, through the production wiring. A list cached under another
  registration shows no Towers and no cloud limits. A grant naming one of its Towers is refused
  `UNKNOWN_TOWER`, and the existing grant stays.
- `peer-storage-migration.test.ts`: `forgetListingUnlessFor` and the fresh start of the former
  names, with grants and switch left alone.
- The self-check test now uses a client that answers another Tower's list under an unchanged
  registration, so the cached list standing is still what it proves.

## claude, note 1: `relayStated()` reads every Tower row

**Taken.** `relayStated()` and `relay()` now read `readListingRelay`: the settings row only, no
Tower rows. `readListing` builds its result from the same row reader.

## claude, note 2: a malformed `server_url` gives a 500

**Not changed.** A `server_url` that is not a URL is a broken `cloud-config.json`, which Tower
never writes. The route fails loudly: a 500 whose log line names the cause ("cloud-config.json's
server_url is not a URL"), as the project's fail-fast rule asks. Reporting it as "no relay"
would hide the real fault behind a true-sounding state. `afx peer limits`, `afx peer grants` and
the switch keep working, as claude notes.

## claude, note 3: two wordings

**Taken.** `hasPendingSwitchReport()` now says it is true while a call is in flight as well as
while a retry waits. The test is renamed "makes one call at a time, and after one in flight
sends only the newest change, not each one in between".

## claude, note 4: `retryable` on an over-cap listing is never read

**Not changed.** No listing call reads `retryable`: the listing has no retry loop, only its call
budget. It is filled in for every failure so the two route classifiers return one shape, and the
value is right for the case. Phase 8's holding loop may read it.


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — Registration scoping is improved, but an in-flight listing can still populate a new cloud registration with the previous cloud’s peers.
- claude: APPROVE — Phase 7 is complete and the iteration-1 registration-scoping defect is properly fixed in storage, reads, routes and the call budget, with unit and production-wiring tests; only minor non-blocking notes remain.

### Builder Response to Iteration 2
# Phase 7, iteration 2: response to review

codex asked for changes (HIGH confidence). claude approved (HIGH), with four non-blocking
notes. codex's point is taken and fixed. It is also claude's note 1. Claude's notes 2 and 3 are
taken too. Note 4 is answered below. Nothing is disputed.

## codex: an in-flight listing can fill a new cloud registration with the old cloud's peers

**Taken.** Two gaps let an answer cross from one registration to the next:

- **The shared call.** `CloudClient.listTowers` shared a call in flight with any caller,
  whatever the registration.
- **The check after the call.** `PeerList.refresh` checked only `self.towerId` once the call
  returned.

So if the cloud changed while a call was out, and the Tower id stayed the same, the old cloud's
list was written under the new cloud's scope.

Changed:

- **The shared call.** A call in flight is shared only with callers under the same
  registration: the route URL and the key. A call made under another registration starts its
  own. When the first call settles, it no longer clears the second's place.
- **The check after the call.** `refresh` records `listingScope(registration)` before the call
  and compares it with the scope read once the call returns. The check now comes before the
  answer is read at all, so a failure under the old registration notes nothing against the new
  one. Before, an old cloud's bodyless 404 would have been taken as "no relay" for the new
  registration.
- **What a changed registration returns.** The answer is not used, and `refresh` reports a new
  problem, `registration-changed`, not `bad-listing`. The cloud's list was not malformed, and
  saying so would send the human to the wrong log line.
  - The CLI says: "This Tower's Codev Cloud registration changed while its peer list was
    fetched. List again: afx peer list".
  - A send's refusal names it among the reasons the list is stale.
  - The `self.towerId` check stays for its own case: a cloud that answers with another Tower's
    list under an unchanged registration.

Tests:

- `peer-list.test.ts`:
  - **codex's case.** A second stand-in has a Tower with the same id and key. The cloud
    changes while the first call is out. The answer is `registration-changed`, nothing is
    cached and no former name is kept. The next refresh is the second cloud's own (`studio`),
    within its own budget.
  - A failure under the previous registration (the old cloud's bodyless 404) leaves the new
    one's relay `unknown`.
  - The Tower-id change during a call now expects `registration-changed` and its INFO line.
- `peer-cloud-client.test.ts`: two callers under one registration share a call, and a third
  under another gets its own. Each gets its own answer.
- `peer-cloud-wiring.test.ts`: the registration written for another Tower during a call is now
  `registration-changed`, and the config is untouched as before.

## claude, note 1: the check after the call compares only `self.towerId`

**Taken.** This is codex's point above: the full scope is compared now.

## claude, note 2: with no registration, the previous list is still shown

**Taken, as a decision.** With no registration, nothing is dropped. A Tower reconnected to the
same account finds its former names again, and nothing can be sent until it has a
registration. The display no longer leaves that implicit. With the cloud not connected, or the
registration removed, the note now says the Towers shown are from its last list, and when:
"This Tower is not connected to Codev Cloud; the Towers above are from its last list, at
<time>. Connect it with: afx tower connect". The next registration under another scope drops
the list before anything reads it.

## claude, note 3: `scoped()` writes on every read

**Taken.** `forgetListingUnlessFor` now reads the one settings row first. When the scope is this
registration's, or there is none, it returns with no transaction and no write statement. Only
a scope that differs opens the transaction. This relies on an invariant stated in its doc: a
cached Tower or name exists only with a scope. `writeListing` sets the scope, and the drop
clears all three together.

## claude, note 4: `problemOf`'s throw for `malformed` is unreachable

**Not changed.** By design it is reachable only if the cloud answers the listing in a way the
contract does not allow, and then the fail-fast rule wants it loud.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
