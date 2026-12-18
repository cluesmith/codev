# air-2452 thread — afx machine quota

## 2026-12-18 — implement

What was asked (issue #2452): `afx machine quota [--tower <tower>] [--json]`, a new peer read
`quota` under the existing `read` capability, carrying per harness the reader's state and
`nextTryAt`, and per account `accountKey`, `current`, `asOf` and its groups and windows; never an
account's label or plan, never a reader's reason.

Decisions made while building, none of them beyond the issue:

- **The read has no workspaces, so it is one page.** The paging in `peer/reads.ts` is built around
  workspaces. Rather than bend it, `pageRead` answers `quota` whole with `next: null`, the wire
  (`contract.ts`) refuses a quota answer with a cursor and a quota query with a `workspace` or a
  `page`, and the local route refuses `?workspace=` with it. `afx machine quota` takes no
  `--workspace`.
- **Bounds chosen so one page always fits.** At most 4 harnesses, 3 accounts each, 4 groups, 6
  windows, a label or group name of 48 bytes. A read at every bound, labels of quote marks (two
  JSON bytes each), measures 60 693 bytes, under the 65 536 cap; a test holds it. 64-byte labels
  came to about 71 KB, so the label bound is 48 (real labels are about 25 bytes). Anything left out
  is counted in `unlisted`; the current account is sorted first so it is the last to go.
- **accountKey is worked out in the readers**, where the provider's id is: the first 16 hex digits
  of SHA-256 over a fixed prefix, the harness and the id. Claude: the credential's `accountUuid`.
  Codex: `session_meta`'s `creator_account_id`. Gemini: null (agy's answer names no account). It is
  a new optional field on `MachineQuotaAccount`, so `/api/machine/usage` carries it too; no page reads it.
- **An older Tower** answers a quota query `malformed`; the asker words it: "devvm does not know the
  quota read: its Codev is older than this Tower's. Upgrade Codev on devvm and restart its Tower,
  then ask again: afx machine quota --tower devvm".
- Under a test without a fixture usage home, the Tower's quota source answers each harness
  `unreadable` and reads nothing, as the usage read does (it says null there).

Wording of the `read` grant widened in: `afx peer grant --read` and `afx peer revoke --read` help,
the grant refusal that lists `--read (…)`, `READ_CAPABILITY_WORDS` (what `afx peer grant`, `revoke`,
`grants`, `list` and the Tower page's Peers panel print as "may read …"), the coordinator's allow
confirmation, the afx skill (four copies, both trees) and the command reference (both trees). The
shared sentence "may message every architect here and read this Tower" is unchanged.

Expect conflicts with builder-air-2449 (it changes the allow confirmation, the `--read-decisions`
help lines next to mine, `peer-reads.ts` and `reads.ts`): merge main in before the gate.

Tests: made-up readings only (`helpers/peer-read-fixtures.ts`), no provider, no sign-in files, no
live Tower.

## 2026-12-18 — PR #2456 opened, consultation, at the gate

- Build and the full unit suite passed under `porch done` (implement phase).
- CMAP: codex COMMENT (two doc slips: the skill said every read takes `--workspace`; a blank line
  broke the quota row out of the reference table), claude COMMENT (two test `PeerReadSources`
  literals lacked `quota`, a type error CI cannot see since tests are outside `tsc`; "on that
  Tower" in the local `off` words; no guard that the harness bound holds every harness; the empty
  list line untested; this cycle's release notes still said `--read` (machine and agents)). All
  fixed. Not changed: `afx machine quota --workspace a` already gets the friendly refusal.
- Worth the architect's eye: a peer holding `read` can now let a due provider reading start here,
  as the issue asks, within each reader's spacing and the peer query limit.
- #2455 (air-2449) is open, not merged; a merge preview shows conflicts in about 20 shared files.
  Main gets merged in once it lands.

## 2026-12-18 — main merged in (#2455 from air-2449)

- 20 files conflicted, all of them where both builders added a source member, a fixture, a rule
  or a sentence side by side; each kept both. Both grant wordings kept: `--read` names quota
  shares, `--read-decisions` names "your answers on them", and the coordinator's allow
  confirmation now reads "…read this Tower, your answers on the Attention page and each harness's
  quota shares included. [y/N]".
- 2449's new `peer-reads-2449.test.ts` built read sources without `quota`; given one.
- Skill hashes regenerated for the combined skill. Build passes; the issue-2452 suite,
  peer-reads-2449, peer-discovery, the skill-history test and the related peer and quota
  suites pass.

## 2026-12-18 — approved; last entry before the merge

- The owner approved PR #2456 (on head d708a8ab9) through the Attention page; the architect relayed
  it and held the merge until #2454 (air-2448) landed.
- Main merged in again after #2454: only the generated skill-hashes file conflicted, regenerated.
  Head 1527f8858 was green on all 11 checks at the first run.
- Flaky test seen once on the earlier merged head: apps/web StuckSession.test.tsx, "unfolds that
  agent's terminal under its card…" (no terminal mounted yet when it checked; issue 2442). It passed
  on re-run, locally and in the full web suite; no web code in this PR. Named in the PR body.
- Merging on porch's merge task once `codev check pr` says CLEAR on its head.
