# Plan: Explain a shell command in the conversation view

**Specification**: [codev/specs/2289-conversation-view-explain-a-sh.md](../specs/2289-conversation-view-explain-a-sh.md)

## Executive Summary

The spec's chosen approach: Tower asks a configured model on a person's press, and remembers the answer
in memory. The work goes from the contract outwards: the shared types and credential table; the part of
Tower that reads the configuration and asks the model; the route and the stream's flag; the page's
button; then the whole thing on real scratch Towers, with its documentation and screenshots.

Three choices shape the code.

- **One folder in Tower**, `servers/conversation/explain/`, holds everything that touches the
  configuration, the key or the provider. Its one entry point returns an outcome that has no field for
  a key, an endpoint or a provider's words, so the route and the log cannot leak what they never get.
- **The page gets the button through a context**, as Open terminal does. The tool renderers know a
  function that explains a command, or null. No component learns about configuration.
- **Every test's provider is a stub on this machine** (`127.0.0.1`, a free port), from one helper.
  Every test Tower has a scratch `HOME`, so the configuration it reads is the test's own.

No dependency, database table, migration or process is added.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "shared_contract", "title": "Shared wire contract and credential table"},
    {"id": "explain_service", "title": "Tower asks the configured model"},
    {"id": "explain_route", "title": "The route and the stream's flag"},
    {"id": "page_control", "title": "The Explain button on the page"},
    {"id": "real_towers_and_docs", "title": "Real-Tower proof, documentation and screenshots"}
  ]
}
```

## Phase Breakdown

### Phase 1: Shared wire contract and credential table

**Dependencies**: None

#### Objective

Tower and the page share one definition of the request, the reply, every refusal, the stream's new flag,
and the ten credential shapes the typing box already uses. Nothing a person sees changes.

#### Files to Create / Modify

| File | Change |
|---|---|
| `packages/types/src/conversation-explain.ts` (new) | `ConversationExplainRequest`, `ConversationExplainReply`, `ConversationExplainErrorCode` (the twelve codes of R2.2), `ConversationExplainError` (with `setting` and `providerStatus`), `ConversationExplainSetting`; the bounds the page's words quote: `EXPLAIN_COMMAND_MAX_BYTES` (16,384), `EXPLAIN_TIMEOUT_MS` (30,000) |
| `packages/types/src/credential-shapes.ts` (new) | `CredentialShape`, `CREDENTIAL_SHAPES` (the ten rows and the rule for where a prefix may start, moved as they are), `credentialShapeIn(text)`: the name of the first shape found, or null |
| `packages/types/src/conversation.ts` | `ConversationHelloEvent` gains `explainCommands?: true` |
| `packages/types/src/index.ts` | The new exports |
| `packages/types/type-tests/conversation.type-test.ts` | An exhaustive map over the codes; a `hello` with and without the flag |
| `apps/web/src/conversation/input/neverKept.ts` | Uses the shared table; keeps the leading-space rule and its exports (`NEVER_KEPT_SHAPES`, `neverKept`), which `history.ts`, the browser scenarios and the tests import |

#### Deliverables

- [ ] The types, the table and the flag, exported from codev-types
- [ ] The box reading the shared table

#### Acceptance Criteria

- [ ] `apps/web/__tests__/conversation/input/neverKept.test.ts` passes with no change to it (the half of
      SC8 about the box)
- [ ] `check-types` and `check-types:tests` pass in `packages/types`, and `check-types` in `apps/web`

#### Test Plan

The box's existing tests are the test of the move: each of the ten shapes has a match and a near miss
there. The type test fails to compile if a code is added without being handled.

### Phase 2: Tower asks the configured model

**Dependencies**: Phase 1

#### Objective

Given a command, Tower can read the owner's configuration, refuse what must not leave, ask the model
once, and answer with an explanation or one of the spec's codes. It is not yet reachable.

#### Files to Create / Modify

All new, in `packages/codev/src/agent-farm/servers/conversation/explain/` unless given whole:

| File | Holds |
|---|---|
| `config.ts` | `readExplainConfig(file)`: `absent`, `unreadable`, `invalid` (the setting and what is wrong, with no value) or `ready` (R1.1 to R1.6). It reads the one file it is given and nothing else; only `ENOENT` is absent. It does not use `lib/config.ts`'s `readJsonFile`, which answers null for a file it may not open and quotes the parse error for one that is not JSON, or `loadMachineConfig`, which merges the framework cache. It logs nothing: its caller does (phase 3). `readExplainKey(path)`: R1.4's checks, the file's kind and size before its content. |
| `secrets.ts` | `looksSecret(command)`: the shape's name or null: the shared ten, then Assigned, Option and In a URL (R5.2) |
| `provider.ts` | The fixed system message; `askProvider(config, key, command, ports)`: R3.1's request, R3.3's check of the answer, the byte limit on the body while it is read |
| `explainer.ts` | `Explainer.explain(config, command)`: the secret check, memory (R7), joining a call in flight, the limit of four, the key file, the call, and one log line (R5.3). The configuration is handed to it, already read; it never reads that file. `stop()` aborts every call (R4.4). Ports: `fetch`, clock, log |
| `__tests__/config.test.ts`, `__tests__/secrets.test.ts`, `__tests__/provider.test.ts`, `__tests__/explainer.test.ts` | Below |
| `packages/codev/src/agent-farm/__tests__/helpers/explain-provider-stub.ts` | The one stub provider: an HTTP server on `127.0.0.1` and a free port, which keeps each request's headers and body and answers as scripted: an answer, a status, an error body that echoes the key, a redirect, a hang, a hang after the headers, a body over the limit, a cut answer, no `finish_reason` |
| `packages/codev/src/lib/config.ts` | `tower.explainCommands` in `CodevConfig`'s type, its comment saying who reads it and from where. No behaviour change |

Details to hold to:

- **No value in an error.** `fetch` puts the whole bad header in its error's message, and JSON parse
  errors quote the text. So the key is checked before it is used, no caught error's message is logged
  or returned, and of a network failure only its `code` is logged, when it is upper-case letters, digits
  and underscores (`ENOTFOUND`).
- **Redirects** are not followed (`redirect: 'manual'`), so the key and the command go to the
  configured host only. A 3xx is `PROVIDER_REFUSED` with its status.
- **One signal** for the whole call: the 30 seconds and Tower's shutdown, the body's reading included.
- **In flight and memory** are keyed by a hash of the endpoint, model, effort and command, so memory
  holds explanations and not commands. The entry is made before the first `await`, so two requests in
  one tick share a call. It is removed when the call ends, however it ends.
- **The patterns** run on Tower's one thread, so none may be slow on a 16 KB command made to be. Tower's
  three put no unbounded run before a secret name; the option's name is read backwards from it. The
  slowest of all thirteen is one of the ten (Assigned secret): a trial on this plan's worst inputs took
  45 ms, so they move unchanged.

#### Deliverables

- [ ] The service, its four files and the stub provider
- [ ] Unit tests for each

#### Acceptance Criteria

- [ ] Each code that the service can give is produced by a named test
- [ ] The marker key is in no outcome and no log line after a success and after every failure, the
      echoing endpoint and a key pasted into `apiKeyFile` included
- [ ] Build and tests pass

#### Test Plan

Unit tests, in the default suite (`vitest run`), with files in a temporary directory:

- `config.test.ts`: each rule of R1.1 and R1.4, its setting named, the bad value absent from the problem;
  `null` and absent; a file that is not JSON, and one that cannot be read (a directory in its place,
  since permissions do not bind every test user); `http:` to the three local names and refused to others.
- `secrets.test.ts`: for each of the three shapes, matches and near misses (`$API_KEY`, `--token "$T"`,
  `--password-file /x`, `MAX_TOKENS=…`, a value of 7 and of 8 characters, a URL with a port and an `@`
  later); one command for each of the ten; strings joined at run time, as the box's test does, so no line
  looks like a credential. Commands of 16 KB made to be slow finish within a second over all thirteen
  shapes (`token=` repeated is the worst for the ten).
- `provider.test.ts`, against the stub: exactly R3.1's fields, `reasoning_effort` only when set; quotes,
  line breaks and instructions in a command arrive inside the user message's JSON with the system message
  unchanged (SC6); every answer R3.3 accepts and refuses; redirect not followed (the stub's second path is
  not called); a hang before and after the headers is `PROVIDER_TIMEOUT` (a short timeout given as a
  port); a closed port is `PROVIDER_UNREACHABLE`.
- `explainer.test.ts`: two asks at once and a later one make one call; a changed model asks again; a
  failure is not kept; the 501st answer drops the least lately used; a fifth command is `BUSY` while a
  same-command ask joins, and a place is free after a failure; a secret calls nothing and logs the shape's
  name only; an answer in memory needs no key file, and is given while all four places are taken; a key file
  changed between two commands sends the new key with the second (R1.4); `stop()` aborts.

### Phase 3: The route and the stream's flag

**Dependencies**: Phase 2

#### Objective

A page of Tower can ask for an explanation over HTTP, and is told at each stream's start whether to offer
it. Each request and each `hello` reads the configuration as it is then.

#### Files to Create / Modify

| File | Change |
|---|---|
| `packages/codev/src/agent-farm/servers/conversation/explain/route.ts` (new) | `handleConversationExplain`: reads the configuration once per request, since R2.2 settles the block before the body, then R2.2's order up to the service, then the outcome as a status and JSON. Uses `readBody` and `refuseOversizedBody` (128 KB), as the setting's route does |
| `packages/codev/src/agent-farm/servers/conversation/tower.ts` | Tower's one `Explainer`, made on first use; one `explainConfig()` over `~/.codev/config.json`, which the route and both sets of streams (the workspaces' and the Machine Manager's) read through; stopped in `stopConversationView()` |
| `packages/codev/src/agent-farm/servers/conversation/stream.ts` | `ConversationDeps` gains `explainOffered?: () => boolean`, asked at each supported `hello`; without it there is no flag, so the in-process stream tests read no configuration |
| `packages/codev/src/agent-farm/servers/tower-routes.ts` | `api/conversation-view/explain` at the root (every method listed, so others answer 405 and not 404, as for the setting) and under a workspace's base |
| `packages/codev/src/agent-farm/servers/conversation/explain/__tests__/route.test.ts` (new) | The order of refusals |
| `packages/codev/src/agent-farm/servers/conversation/__tests__/stream.test.ts` | The flag, present and absent |
| `packages/codev/src/agent-farm/servers/conversation/__tests__/tower-machine.test.ts` | The machine's streams are given the flag's reader too |
| `packages/codev/src/agent-farm/__tests__/spec-2289-explain.e2e.test.ts` (new) | The route on a scratch Tower |

**When the button is offered.** `explainOffered()` is true for a block that is usable *or* malformed, and
false for an absent block and for a file that cannot be read or is not JSON (R1.6). A malformed block
must still draw the button: its press is how the person learns which setting is wrong.

**Who logs a bad configuration.** `explainConfig()` in `tower.ts`, the one reader in front of both users.
A file that cannot be read is logged once, at `WARN`, and again only after a reading in between has
succeeded; it is read at every `hello`, so without that Tower would log at every page load. A malformed
block is logged by the route, at the press, with the setting and what is wrong. Neither line holds a value
or an error's own message.

Codev Cloud needs no change: its tunnel refuses only `api/tunnel`, `api/ide`, `api/shutdown` and
`api/agent-lifecycle` (`tunnel-client.ts`), so a phone reaches this route as it does the setting's.

#### Deliverables

- [ ] The route at both places, and the flag on both kinds of stream
- [ ] A bad configuration's log lines
- [ ] The service stopped with Tower

#### Acceptance Criteria

- [ ] SC3's route half, SC4 without a page, SC6, SC7's Tower half and SC8, on a scratch Tower
- [ ] SC2's Tower half: the same command from two workspaces and the root, and twice at once, is one call
- [ ] Build and tests pass

#### Test Plan

- `route.test.ts`, over an in-process server: for each neighbouring pair in R2.2's order, a request that
  fails both gives the earlier code; the exact JSON of each refusal; a body of another shape, one key too
  many, and white space only.
- `spec-2289-explain.e2e.test.ts` (run with `vitest.e2e.config.ts`; CI runs it in the Tower integration
  job): `startTower` with a scratch `HOME` (and `USERPROFILE`, which is the
  home directory on Windows), state and socket directories and a free port, as
  `spec-2136-setting.e2e.test.ts` does. The configuration is written, changed and removed while Tower
  runs (R1.5); a stream opened on a malformed block has the flag, and on a file that is not JSON has not,
  with one log line for several streams and requests. The same block in a workspace's `.codev/config.json`, its `config.local.json` and a
  framework cache's `config.json` still answers `NOT_CONFIGURED`; for the cache, the workspace names a
  `framework.source` whose cache directory is already under the scratch `HOME`, so nothing is fetched. (That the
  block comes from one file is already so by construction, `readExplainConfig` being given its path. If
  the cache's part proves hard to set up here, a unit test of `explainConfig()` shows it instead.)
  After successes and every failure, the marker key is searched for in every response's headers and body,
  Tower's output and every file under its state directory; a marker in the command is searched for in the
  last two.

### Phase 4: The Explain button on the page

**Dependencies**: Phase 3

#### Objective

A person presses Explain under a shell command and reads the explanation, or one line saying why there is
none.

#### Files to Create / Modify

| File | Change |
|---|---|
| `apps/web/src/conversation/explain/Explain.tsx` (new) | `ExplainContext` (`(command) => Promise<ExplainResult>`, or null: not offered) and the `Explain` component: the three tools' names and the whole rule for showing the button (R6.1), so it draws nothing for any other tool, an empty command or no context; R6.2's five states; `aria-disabled` while asking, so the focus stays; the explanation through `ClippedPlain` |
| `apps/web/src/conversation/explain/words.ts` (new) | R6.3's line for every code, as an exhaustive map |
| `apps/web/src/conversation/api.ts` | `explainCommand(command)`: the request, its reply checked, a refusal as its line; anything outside the contract is "Tower did not answer." |
| `apps/web/src/conversation/streams.ts` | `FeedSnapshot.explainCommands`, set by each supported `hello` (so a reconnect adds or removes the button) |
| `apps/web/src/conversation/ConversationList.tsx`, `ConversationView.tsx` | The list takes `explain` as a prop and provides the context, beside Open terminal's; the view gives it when the snapshot says so |
| `apps/web/src/conversation/tools/Bash.tsx`, `tools/Generic.tsx` | One line each, `<Explain item={item} />`, under Command and under Input |
| `apps/web/src/conversation/conversation.css` | The explanation, its note and the failure line; the button is a `.cv-control`, which is already 44 px high on touch |
| `apps/web/playwright/fixture/stub-tower.ts` | `explainCommands` in its `hello` and the route, scripted through `__stub/explain`, counting its calls |
| `apps/web/playwright/conversation/explain.scenarios.ts`, `apps/web/playwright/conversation-explain.spec.ts` (new) | The browser scenarios |
| `apps/web/playwright.config.ts`, `.github/workflows/dashboard-e2e.yml` | The new spec in both lists of conversation specs (Firefox and WebKit too) |
| `apps/web/__tests__/conversation/explain.test.tsx` (new), `__tests__/conversation/streams.test.ts` | Below |

Three things need no code. An opened call's body is unmounted when it closes (`Foldable`), so the
component's own state gives R6.5. The list is already a polite log region. `apiUrl` already gives the root
route on the Machine Manager's page and the workspace's elsewhere.

The phase is committed in two steps: the component with its unit tests, then the stub Tower and the
browser scenarios.

A command Tower cut on its way to the page shows its cut mark and, being over the cap, is answered by
`COMMAND_TOO_LONG`; the page needs no rule of its own for it.

#### Deliverables

- [ ] The button, its states and its words, in agents' tabs and on the Machine Manager's pane (the pane
      draws the same view)
- [ ] Unit tests and browser scenarios

#### Acceptance Criteria

- [ ] SC5 but for the pane, SC7's page half, SC12, and SC3's "no button"
- [ ] R6.6: the button keeps its place and the focus through every state, at 390 px and 1280 px
- [ ] The view's chunk and the pane's bundle are measured before and after; the growth is written in the
      review
- [ ] `check-types`, unit tests and browser tests pass in `apps/web`

#### Test Plan

- `explain.test.tsx`: which calls have the button (`Bash` with and without a Description, `PowerShell`,
  `Monitor` with `command`; not `Monitor` with `ws`, an empty command, another tool with a `command`, or
  any call with no context); every state; hidden and shown again with no second request; a press while
  asking does nothing; every code's line is its own; an answer holding markdown and HTML is shown as
  typed; a network failure and an answer outside the contract.
- `streams.test.ts`: the flag set, and cleared by a later `hello` without it.
- `explain.scenarios.ts` at both widths, on the stub Tower: ask, read, hide, show, close and reopen the
  call, reload; a failure and its retry; keyboard only; the button's box does not move and is at least
  44 px high on touch; a reader scrolled to the middle keeps their place when an entry arrives while an
  explanation is open; no sideways scroll; opening and expanding everything makes no request (SC12).

### Phase 5: Real-Tower proof, documentation and screenshots

**Dependencies**: Phase 4

#### Objective

What the issue promises is shown on real scratch Towers in a browser, and a person can set it up from the
documentation alone.

#### Files to Create / Modify

| File | Change |
|---|---|
| `packages/codev/src/agent-farm/__tests__/e2e/spec-2289-explain.test.ts` (new) | Agents' tabs on the conversation suite's main Tower; the stub provider started by the test; the block written to that Tower's scratch `HOME` and removed after |
| `packages/codev/src/agent-farm/__tests__/e2e/spec-2245-machine-conversation.test.ts` | One scenario on the Machine Manager's pane: a `Bash` call added to the stand-in's record, explained through the root route |
| `packages/codev/playwright.config.ts` | The new file in `CONVERSATION_SUITE`, so the default suite leaves it out and the nightly workflow's conversation step runs it |
| `codev/resources/commands/agent-farm.md`, `codev-skeleton/resources/commands/agent-farm.md` | A section beside `tower.quotaCalls`: SC10's points, the same text in both |
| `codev/resources/arch.md` | The Conversation View section (where the parts are, what leaves, what is kept) and both route tables |
| `codev/reviews/2289-conversation-view-explain-a-sh/` (new) | The screenshots |

#### Deliverables

- [ ] The real-Tower scenarios
- [ ] The documentation in both trees, and the architecture document
- [ ] Six screenshots: the button, an explanation and a failure, at 390 px and then 1280 px

#### Acceptance Criteria

- [ ] SC1, SC2 (after reopening, after a reload and from a second workspace, the stub counts one call),
      SC3 in a browser, SC4 with the page's content and requests included, SC5's pane, SC10, SC11
- [ ] The whole conversation suite still passes with the new file in it (its SC1.8 is the first-paint
      budget)
- [ ] I have set the feature up on a scratch Tower by following only the written documentation

#### Test Plan

The Playwright suites on scratch Towers: own `HOME`, `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR` and
port, which their configurations make and remove, and which refuse port 4100 and the live directories. No
real harness runs: agents are echo stubs, and the Machine Manager the scripted stand-in. Screenshots come
from the new scenarios when a directory is named in the environment, as the existing ones do. Before the
gate, `dashboard-e2e.yml` is dispatched on the branch, and the Windows workflow, since the key file is
found by a path.

## Which test shows each criterion

| Criterion | Shown by |
|---|---|
| SC1 | `e2e/spec-2289-explain.test.ts` |
| SC2 | `e2e/spec-2289-explain.test.ts` (a person's way); `spec-2289-explain.e2e.test.ts` (two at once) |
| SC3 | `spec-2289-explain.e2e.test.ts` (route, project files, cache); `e2e/spec-2289-explain.test.ts` (no button) |
| SC4 | `spec-2289-explain.e2e.test.ts` (responses, output, state files); `e2e/spec-2289-explain.test.ts` (page) |
| SC5 | `explain.test.tsx`; `e2e/spec-2245-machine-conversation.test.ts` (the pane) |
| SC6 | `provider.test.ts`; once through the whole Tower in `spec-2289-explain.e2e.test.ts` |
| SC7 | `route.test.ts`, `spec-2289-explain.e2e.test.ts` (each code); `explain.test.tsx` (each line) |
| SC8 | `secrets.test.ts`; `spec-2289-explain.e2e.test.ts` (nothing called); `neverKept.test.ts`, unchanged |
| SC9 | The one stub helper, and every test Tower's scratch `HOME`; checked again by reading the diff for any other address |
| SC10 | Read against the spec's list, and the set-up done from it |
| SC11 | The six files in the review's folder |
| SC12 | `explain.scenarios.ts`, by the stub's count |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| The key reaches a log line through an error's message | Medium | High | No caught message is ever used; the marker search after every failure (SC4) |
| A test reads the real `~/.codev/config.json`, or calls a real provider | Low | High | The file's path is an argument in unit tests; every test Tower has a scratch `HOME`; the only provider in a test is the helper's, on `127.0.0.1` |
| A credential pattern is slow on a crafted 16 KB command and holds Tower's one thread | Low | Medium | Patterns built to be linear; a test with the worst inputs found |
| Ten shapes change for the typing box as they move | Low | Medium | Its tests pass with no edit |
| The conversation suite's other scenarios see the new button | Low | Low | The block is written only for the new file's run and removed after; the suite runs one file at a time |
| The text an explanation adds moves the reader | Medium | Low | The button is above what it adds; scenarios hold its place and the reader's |

What is atomic and what survives a restart: nothing is written to disk. An answer enters memory whole or
not at all, and a restart empties it.

## Documentation Updates

`codev/resources/commands/agent-farm.md` and its `codev-skeleton/` copy (a person's way in), and
`codev/resources/arch.md` (where the parts are). `CHANGELOG.md` is left alone: the conversation view's
changes since 4.0 are not in it, and the release's notes are written from the PRs.
