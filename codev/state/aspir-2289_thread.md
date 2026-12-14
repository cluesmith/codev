# aspir-2289: conversation view, explain a shell command

## 2026-12-14, specify

- The owner's request, prescribed by the architect in the issue. Built now: the press, and any configured
  OpenAI-compatible endpoint. With the owner: press or automatic, and which provider and key.
- No real provider call from me or the tests without the architect's word. Stub endpoints only.
- **Narrowed one prescribed point**: "read from the usual config files" became the machine config only
  (`tower.explainCommands` in `~/.codev/config.json`). A project's file arrives with a clone, and this
  block names an endpoint and a file whose contents are sent as the key, so a repository could have
  sent any private file out on the first press.
- The view draws Claude Code agents only, so "every harness whose commands the view draws" is: agent
  tabs and the Machine Manager's pane, and three tools that hold a shell command (`Bash`, `PowerShell`,
  `Monitor`), with or without a description.
- Provider facts come from its own pages, not from listings: third-party pages disagreed on the model
  id's spelling, and the API reference leaves the base URL as a placeholder (the serving quickstart has
  it). The model reasons at `"high"` unless told otherwise and cannot be told not to, hence the optional
  `reasoningEffort` and a token limit with room for thinking.
- A command that looks like it holds a credential is refused whole, not masked.
- The architect confirmed both choices (the machine-level file only; refuse a command that looks like it
  holds a credential, with a simple documented test, and never log the refused text).
- Review round: codex COMMENT, claude REQUEST_CHANGES, all answered in the spec. The one that mattered:
  "machine config" as the other `tower` settings read it also inherits the framework cache's config, and
  a project's `framework.source` chooses that cache. So the block is read from `~/.codev/config.json`
  itself and nothing else.

## Plan (14 Dec)

- Five phases, from the contract outwards: shared types and the credential table, the service, the route
  and the stream's flag, the button, then real Towers with documentation and screenshots.
- Review round: codex COMMENT, claude COMMENT. Taken: who logs an unreadable config and only once, when
  the button is offered (a malformed block yes, an unreadable file no), one owner of the config read (the
  route), one home for the tool names, the slow-pattern test over all thirteen shapes, key rotation and
  memory-before-BUSY tests, `USERPROFILE` beside `HOME`. Phase 4 stays one phase, in two commits.
- Measured: the slowest credential pattern takes 45 ms on a 16 KB command made for it.

## Phase 1, shared contract (14 Dec)

- The ten credential shapes moved, unchanged, from the box's `neverKept.ts` to codev-types
  (`credential-shapes.ts`); the box's own test file passes with no edit.
- A refusal's type is a union: `CONFIG_INVALID` always carries `setting`, `PROVIDER_REFUSED` always
  `providerStatus`, and no other code carries either.
- Page sizes before any change (minified, then gzipped): the view's chunk 113.06 kB / 35.06, its CSS
  11.56 / 2.83, the main bundle 1,347.63 / 402.12, the pane's script 1,280.44 / 382.85, its CSS
  84.19 / 14.73. Phase 4 compares with these.
- Flaky tests met (both a 5 s limit on a busy machine; both pass alone and in the run
  before; left running, to be named in the review):
  - `packages/codev/src/__tests__/spec-1229-pr-state.test.ts`, "any other failure is not checked:
    unavailable, with the first stderr line": got "timed out after 5s".
  - `packages/codev/src/agent-farm/__tests__/spec-2093-agy-quota.test.ts`, "another failure keeps the last
    reading, with the first line of agy's error, capped": the test's own 5 s timeout.

## Phase 2, the service (14 Dec), built ahead of porch on the architect's word

- `servers/conversation/explain/`: `config.ts`, `secrets.ts`, `provider.ts`, `explainer.ts`; one stub
  provider in `__tests__/helpers/explain-provider-stub.ts`. Not reachable yet (phase 3). 137 unit tests.
- The outcome type is the wire's own reply or refusal, so a route cannot pass on what it never gets.
- Two details of the guard settled while building, written into R5.2: an option's value may stand on a line
  continued with `\` but not on the next command's line; and a quoted value starting with another quote is
  the `"'$TOKEN'"` idiom, a reference.
- Tower's three patterns take under 1 ms on the worst 16 KB found; the box's "Assigned secret" 42 ms.
- The guard also catches a key after a colon (`-H "X-Api-Key: …"`), a form the spec had missed: a secret
  name, a colon, then 8 characters or more with a digit among them. The architect's decision on my
  question, 14:54 UTC. The digit lets prose by (`git commit -m "auth token: rotation"`).

## Phase 3, the route and the stream's flag (14 Dec)

- `POST api/conversation-view/explain` at the root and under every workspace; `explainCommands: true` in a
  supported `hello` when the block is there, malformed or not. `tower.ts` holds the one reader of the
  owner's file and the one explainer.
- The framework cache's part of SC3 is shown twice: on a scratch Tower, and in a unit test that first
  shows the other `tower` settings' loader does inherit the block from that cache.
- On a scratch Tower (9 tests): every code, the file changed while Tower runs, both 30-second time limits,
  and the key found in no response, output or state file after all of it.

## Porch's checks, in order after the work (14 Dec)

- Phase 1's checks passed on the third run. The second ran out its 30 minutes on a busy machine: every
  failure listed was a test over its own 5 s limit, but one, which passes alone and in the third run
  (`packages/codev/src/commands/porch/__tests__/bugfix-1853-check-output.test.ts`, "prints the end of the
  output, where the failure is, and the path to the full log"; it failed in 115 ms, so not on a limit).
- Full-suite runs now take turns across builders (the architect's rule).
- Phase 4 (the page, its tests and scenarios) and phase 5 (the real-Tower suites, the documentation) are
  drafted, not yet in the tree and never run.
- Phase 2's checks passed on the first run (build 77 s, tests 1,049 s), with main merged in first: main
  had only PR 2292, which fixes the output-order fault `bugfix-1853-check-output.test.ts` can fail on. So
  that test is not listed as flaky here. My one failure of it fits that fault but is not proof: the run was
  stopped at its time limit before vitest printed the assertion.
- Phase 4 was run first in a scratch copy of `apps/web`, so the tree stayed still while porch checked: types
  clean, the conversation folder's 625 unit tests pass, the 11 new browser scenarios pass in Chromium, and
  the button, an explanation and a failure were looked at, at 390 and 1280 px. Found there: a closed `Bash`
  line shows the command and not its Description, so a test must look for the call by its command.
- Local unit runs of `apps/web` on Node 26 need `NODE_OPTIONS=--no-experimental-webstorage` (known; CI is on
  an older Node).
- Phase 3's checks passed on the first run (build 66 s, tests 1,166 s).
- A fault in phase 4's draft, found by reading its diff and not by any of its tests: a new session on the same
  stream (an agent's `/clear`) turned the button off, because the page forgot what `hello` had said and a new
  session brings no `hello`. Fixed, with a test that fails on the old draft. Builders clear their context at
  every phase, so it would have been met daily.
- Phase 5's two suites type-check; they have not been run.

## Phase 4, the button (14 Dec)

- In the tree in two commits: the component with its unit tests, then the stub Tower and the browser
  scenarios. Both type-checks clean, the conversation folder's 625 unit tests pass, and the 11 new browser
  scenarios pass in Chromium, this time with the fix for a new session on the same stream in.
- Not run yet: the new scenarios in Firefox and WebKit, and the other browser specs. The browser workflow
  runs them on the branch before the `pr` gate.
- Beyond the plan's words: the page stops waiting after 40 s (Tower's own 30 s and 10 more) and says
  "Tower did not answer."
- Phase 4's checks passed on the first run (build 46 s, tests 745 s), with the longer test limits for a
  busy machine: one commit of PR 2297's is cherry-picked here for that, and leaves this branch's diff when
  2297 merges. GitHub's runs keep the usual limits.
- Page sizes, before this project and after phase 4 (minified kB, then gzipped, both builds measured the
  same way): the view's chunk 113.06 / 34.98 to 114.35 / 35.39; its CSS 11.56 / 2.83 to 11.77 / 2.87; the
  main bundle 1,347.63 / 400.91 to 1,349.48 / 401.63; the pane's script 1,280.44 / 381.66 to
  1,283.54 / 382.98; its CSS 84.19 / 14.59 to 84.40 / 14.63.

## Phase 5, real Towers, documentation, screenshots (14 Dec)

- The set-up was followed from the written documentation alone on a scratch Tower (its own blocks, word for
  word; the endpoint a stub). It found a gap: nothing said that the conversation view is off until turned on,
  nor that commands are behind "N steps hidden" lines. Both are in the documentation now.
- `spec-2289-explain.test.ts`: 5 of 5 on the first run. The whole conversation suite with it: 126 passed, 20
  skipped, the first-paint budget (SC1.8) included.
- The Machine Manager suite's new scenario failed at both widths: a race in the test. It opened the last
  "steps hidden" line before the command had been read, and that line was the reply's thinking. It now ticks
  "Tool calls" under View options instead.
- The owner's direction, relayed by the architect: be robust to no model being defined, and design for other
  models, starting with Inkling. Both were the design already (no block: no button, a refusal with its code,
  nothing logged; endpoint, model and key file are settings, and no source file names a model). Added: a test
  that an absent block logs nothing, and in the documentation, that any OpenAI-compatible model can be asked
  and that an endpoint needing no key still needs the file. A second kind of API is not built; the room for it
  is one file (`explain/provider.ts`) and one optional setting.
- With that fix the whole Machine Manager suite passes, 18 of 18.
- main merged in before porch's checks. It brought the fix for #2291: the machine's settings no longer inherit
  the framework cache. The unit test that showed the inheritance is gone with it; a scratch Tower still shows
  that neither a project's files nor that cache can set this block. Comments, the architecture text and the
  spec's two mentions say so now. The block keeps a reader of its own: the shared one fails for a fault in any
  other section, and quotes a file that is not JSON.
- Added on the owner's word: `apiKeyName`, optional, beside `apiKeyFile`, for a key that already stands in a file
  of `NAME=value` lines and is not to be copied. Read at each call; only that line's value is used; a value that
  would need expanding is refused, not sent as it stands. Porch's first run for this phase was stopped for it.
- The first real call, through a scratch Tower's own route: refused by the provider, HTTP 403. One call, no retry.
  The way to a provider's refusal and its one line is shown for real; a real explanation is not, yet.
- Porch's check for this phase: one failure in 17,473 tests, `bugfix-1871-cloud-identity.test.ts`, which waits
  for the system to report a file change and is slow to hear of it on a busy machine. Not this branch's. Its fix
  from `builder/aspir-2294` (that test file only) is cherry-picked here on the architect's word, and main merged
  in again before the next run.

## Review (14 Dec)

- The whole diff against main was read again before the PR: one comment reflowed, nothing else changed. No
  address in it but this machine, reserved example names, and the documentation's two providers.
- The real-Tower browser suites had last run before `apiKeyName` and the last two merges of main, so the browser
  workflow (those suites, and the page's scenarios in Firefox and WebKit) and the Windows workflow are dispatched
  on the branch, on `79c1a18e1`. Their results go in the PR.
- Two lessons written: a setting that can send a local file's contents out is read from the owner's file only;
  a set-up guide is followed word for word before it is called done.
- PR 2316 is open. First round: Codex asks for changes, Claude approves. Codex found a real fault in
  `apiKeyName`: a key in quotes that holds the other kind of quote was refused. Fixed, with two small points of
  Claude's (an empty explanation, a name used as a pattern); each has a test that failed before its fix.
- The real path has now been seen. The owner accepted the provider's serving terms, and two small calls were allowed
  and made, through a scratch Tower's own route: both answered, in 4.6 s and 3.8 s, the second naming the text in
  the command that was meant to steer it. A repeat came from memory in 4 ms. The earlier 403 was those terms; the
  documentation now says they must be accepted first.
- Both browser runs passed, but the pane's Explain scenario needed its retry in both, at phone width. The cause was
  the test: it took an earlier run's row for its own (the two widths share a conversation). Reproduced here, fixed,
  and shown by forcing the order: the old test fails, the new one passes. The gate waited for this on purpose.
- `spec-823-builder-attribution` needs a retry on main as well (#2321); not this branch's.
- main merged in again; nothing of it conflicted.
- CI's Tower integration job then failed on `peer-surfaces.e2e.test.ts`, not this branch's code: it dismissed a
  message while Tower was trying to send it, and took the designed "look again" for a failure. Fixed here on the
  architect's word, test code only; forced, the old file fails its three tests and the new one passes.

## Verify (14 Dec)

- The owner approved the PR. main was merged in once more, with no conflict; on the merged tree the type checks, the
  guard against tests that write a new executable, this feature's unit tests (Tower and page), the scratch-Tower
  e2e (10 of 10) and the Explain browser scenarios (11 of 11) passed.
- Shown running: the head's own build (its build stamp names the head) on two scratch Towers, each with its own
  home, state and socket folders, in a browser at 390 and 1280 px, with a stub model. What was seen: Explain under
  a command shows the model's reading and the note under it; asked again after reopening the call, after a reload
  and from a second workspace, the model was called once; a provider's refusal is one line with its status, and
  the key it echoed is nowhere; a command holding a key is not sent; with no block there is no button, and the
  block written into the owner's file brings it after a reload, with no restart. 5 of 5, first run.
- No real model was called for this step: the real path was seen before the gate.
