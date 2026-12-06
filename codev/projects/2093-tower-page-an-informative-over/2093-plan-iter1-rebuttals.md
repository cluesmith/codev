# Plan 2093, iteration 1: responses to review

Both reviewers asked for changes. I checked each point against the code before acting, and all
of them held. All are accepted and none is disputed. The changes are in the plan and, where a
requirement moved, in the spec.

## Codex

| Point | Response |
|---|---|
| No 1 h hold after an unrecognised Claude answer | **Changed.** Phase 3's policy now holds an hour after a `changed` answer, sets `nextTryAt` and keeps the last good reading, with a fake-clock test. R7b already required it; the plan had dropped it. |
| Browser scenarios 16–17 not covered | **Changed.** Phase 2 adds them as Playwright criteria. Scenario 16 uses `page.route` on the usage read to cover a first failure, a later failure that keeps the last answer, and a 404. Scenario 17 uses the existing Codev Cloud prefix stand-in (`e2e/prefix-stand-in.ts`). A `siteReads.test.ts` case covers the read's schedule. |
| Root `pnpm test` runs only `@cluesmith/codev` | **Changed.** Verified: the root script is `pnpm --filter @cluesmith/codev test`. Every phase's acceptance now also requires `pnpm --filter @cluesmith/codev-web test`. |

## Claude

| Point | Response |
|---|---|
| 1. The Playwright Tower is not "under test", so the stub URL is ignored and a local run could reach the real Keychain and endpoint | **Changed. This was the serious one.** Verified: `isUnderTest()` is `VITEST`, `CODEV_TEST_ISOLATION` or `NODE_ENV=test`. The Playwright webServers set none of them, and the default config's Tower runs with the real `HOME`. Fixes, in the spec (R11) and the plan: <br>(a) The quota and token readers key on `CODEV_TOWER_USAGE_HOME`'s **presence**. When it is set, the Keychain is never read, and the endpoint override is honoured only for a loopback host. <br>(b) Every Playwright Tower sets that variable, and a new test fails if a Tower webServer lacks it. <br>(c) The 2093 browser suite gets its own Tower with `CODEV_TEST_ISOLATION=1` and stub CLIs through `CODEV_TOWER_HARNESS_PATH`. It is not `NODE_ENV=test`, which switches the database to `test.db`, as you noted. |
| 2. Gemini's check seam: `checkHarness` throws for an unknown name | **Changed.** Verified (`harness-checks.ts`). `lib/` stays unchanged. `site-status.ts` gets `SITE_HARNESSES`, and its check port sends `'gemini'` to a new `checkGeminiHarness` in `servers/quota/`. `lib/` imports nothing from `commands/`, so the check lives in servers. `spec-2041-machine-tab.test.ts:108` is named. Also noted, here and in the spec's R8: `resolveAgyBin()` runs a read-only `agy --version` for an untrusted PATH candidate. That is now stated as the only agy command the refresher can cause. |
| 3. The agy verdict is unreachable from the usage home | **Changed.** Verified all three traps. The new `readAgyAuthVerdict(cacheDir, agyBinPath)` takes the directory from the usage-home helper and skips `agyAuthCacheDisabled()` and the TTL. It keeps the `agyBinPath` check, and the plan says the fixture must write the stub's path. |
| 4. `USER via` has no single seam | **Changed.** Verified: `formatMessageForTarget` has six call sites. The count moves to one seam: an observer on `enqueue()` in `db/mailbox.ts`, the persist-first step every accepted local message passes exactly once. The invariant is stated, and a throwing observer cannot refuse a message. R4 says "persisted". |
| In-progress block untested | **Changed.** It is a criterion in `spec-2093-owner-input.test.ts`. |
| Timers not `unref()`ed | **Changed.** The sampler, quota, block and token timers are `unref()`ed, with tests. |
| Token leak through `execFile`'s `err.stdout` | **Changed.** There is a test with a failing `security` stub that prints credential-shaped stdout. |
| Self-agreeing hash test | **Changed.** It pins literal hex constants, including one path with a decomposed accent to prove the NFC step. |
| Stub server at the config's module scope | **Changed.** The stub server is a webServer entry, so Playwright starts, waits on and tears it down. |
| Unnamed tests and files that will break | **Changed.** The plan now names `machineLine.test.ts`, `SiteView.test.tsx`, `SiteViewBoundaries.test.tsx`, `SiteParts.tsx` and `site.css`. |
| Phase 4's dependency | **Changed.** It depends on Phase 2 (`site-usage.ts`) and Phase 3 (the first phase to serve a `usage` object). |
| Scenario 17 status; scenario 16 uncovered | **Changed.** The amendment note now says scenarios 12 and 17 are amended (the same answer through the tunnel and the prefix), not dropped. Both are covered in Phase 2. |
