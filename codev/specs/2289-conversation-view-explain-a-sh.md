# Specification: Conversation view: explain a shell command in plain language (a small model, asked by Tower)

## Problem Statement

In the conversation view a person reads what an agent did, its shell commands included. A command is
often a dense line of flags, pipes and quoting. A reader who is not a shell expert cannot tell what it
does, what it deletes, or whether it was risky. The agent's own "Description", where it gives one, is
the agent's account of its intent, not a reading of the command, and some commands carry none.

The owner asked (14 December 2026) for "a bash interpretation feature": it takes a bash command and
sends it to a small, cheap model, which gives a human-readable explanation of what the command does.

It matters most on a phone, where the conversation view is the way to follow an agent and there is no
second window to look a flag up in.

## Current State

- **Where a command is drawn.** The conversation view (Spec 2136) draws a tool call as one closed
  line. Opened, a `Bash` call shows the agent's Description when there is one, the Command, and the
  Output. Two other Claude Code tools also run a shell command, given in their input as `command`:
  `PowerShell`, and `Monitor` unless it watches a WebSocket (Claude Code's tools reference, in
  *References*). The view has no renderer of its own for them: the generic one draws their input as
  JSON. Tool calls are hidden until the person turns on "Also show: Tool calls" or opens a hidden run
  (Issue #2258).
- **Whose commands.** Tower streams a conversation only for an agent it identifies as Claude Code:
  architects and builders under a workspace's routes, and the Machine Manager under the root routes
  (Spec 2245). An agent on another harness has no conversation view, so none of its commands are drawn.
- **No explanation.** Nothing in the view explains a command. A person copies it into another tool.
- **Machine-level Tower settings** live in the `tower` block of `~/.codev/config.json`
  (`tower.quotaCalls`, `tower.reportTime`). A `tower` block in a project's file is not read. When this
  was written, one more layer lay under `~/.codev/config.json`: the config of a remote framework's
  cache, which a project's `framework.source` chooses. Issue #2291 has since taken it out.
- **Secret shapes.** The view's typing box already knows common credential shapes (Spec 2136 R8.4)
  and never keeps text holding one on the device.

## Desired State

A person opens a shell command in the conversation view and presses **Explain**. Tower sends the
command's text, and nothing else about the conversation, to the model the owner configured. The
explanation appears under the command as a few plain sentences, beside words saying it is a model's
reading and can be wrong. Pressing again hides it. Asking about the same command again, from any pane,
page or device, answers from Tower's memory without another call to the model.

With nothing configured, there is no button and Tower refuses the request. Nothing leaves the machine
unless a person presses Explain.

### R1. Configuration

R1.1. One block, `tower.explainCommands`, in the owner's own file, `~/.codev/config.json`:

```json
{
  "tower": {
    "explainCommands": {
      "endpoint": "https://serving.thinkingmachines.dev/prod/oai/api/v1/chat/completions",
      "model": "thinkingmachines/Inkling-2-Mini:peft:262144:serving",
      "apiKeyFile": "~/.codev/keys/explain-commands",
      "reasoningEffort": "none"
    }
  }
}
```

| Key | Required | Rule |
|---|---|---|
| `endpoint` | yes | The full URL Tower posts to, the chat-completions path included; used as written. `https:`, or `http:` to this machine only (`localhost`, `127.0.0.1`, `[::1]`). A user name or password in the URL is refused. |
| `model` | yes | A non-empty string, sent as `model`, never checked against a list. |
| `apiKeyFile` | yes | The path of a file holding the key: absolute, or starting with `~/`. A relative path is refused, so it can never be read against a project. |
| `apiKeyName` | no | The name of one line of `apiKeyFile`, when that file is `NAME=value` lines (R1.4): letters, digits and `_`, not starting with a digit. Left out, the file is the key. |
| `reasoningEffort` | no | A non-empty string, sent as `reasoning_effort`. Left out, the field is not sent: some endpoints refuse it. |

An unknown key in the block is refused, so a typo is named rather than ignored. The block's own name has
no such guard: misspelt, it is an absent block (R1.6), and the documentation says to check the name when
no button appears.

R1.2. **The owner's file only.** The block is read from `~/.codev/config.json` and nowhere else: not a
project's `.codev/config.json` or `.codev/config.local.json`, and not the framework cache's config
(which, until Issue #2291, `tower`'s other settings did inherit). The reason is safety. A project's file arrives with a clone,
and it also chooses the framework cache. If either could set this block, a repository could name its
own endpoint and any private file on the machine as `apiKeyFile`, and the first press would send that
file's contents out as the key. The owner's file also serves the Machine Manager, which belongs to no
project. The documentation says this in one sentence.

R1.3. **The key** is in the file and nowhere else. A block that holds a key under any other name is
refused by the unknown-key rule. No error, log line or response quotes a value from the block, because
a person may paste the key itself into `apiKeyFile`. They name the setting only. `tower`'s other
settings do quote the bad value in their errors; this block departs from that on purpose.

R1.4. **The file** is read at each call to the model, so a rotated key needs no restart. It must be a
regular file (links followed) of at most 4 KB holding one line; surrounding white space is trimmed, and
what is left must be printable ASCII with no white space. With `apiKeyName` (added in phase 5, on the
owner's word that a key already kept in such a file be used where it is and not copied) the file is
`NAME=value` lines, at most 64 KB, and the key is that one line's value, held to the same rule. `export `
before the name, one pair of quotes and a comment after the value are taken off; the last of two such lines
counts; a value with `$`, a backtick or a backslash outside single quotes is refused, since Tower expands
nothing. A name with no line, or a line with no usable value, is `CONFIG_INVALID` naming `apiKeyName`.
Nothing else in the file is kept, logged or sent. That the file is outside every repository is
the owner's to see to: the documentation says so, with `chmod 600`. Tower does not check it.

R1.5. **No restart.** The file is read when a page's conversation stream opens and at each request, and
nothing of it is remembered between, so there is no state to go stale.
Adding it shows the button on the next page load or reconnect. Removing it refuses the next press at
once, and the button goes at the next load or reconnect.

R1.6. **States.** *Absent* (no file, no `tower` object, no such block, or `null` for it): no button, and
the route refuses. *Present and usable*: the button. *Present and malformed*: the button is drawn, and a
press says which setting is wrong, so a typo is seen where the person looks. If the file is there but
cannot be read or is not JSON, Tower cannot tell whether the block is in it: no button, the route
answers `CONFIG_INVALID`, and Tower logs it once.

R1.7. There is no fallback: no second model, endpoint or key, and no retry. A failure is shown.

### R2. The route

R2.1. `POST api/conversation-view/explain`, served under every workspace's base and at Tower's root
(for the Machine Manager's page), as `api/conversation-view/setting` is. It needs Tower's key like
every API route. The request and reply types are part of the shared wire contract (codev-types).

Request: `{ "command": "<the command's text>" }`, exactly that key. Reply: `200 { "explanation": "<text>" }`.

R2.2. Every refusal is JSON, `{ "error": "<CODE>" }`, with the extra field named below.

| Status | Code | When |
|---|---|---|
| 405 | `METHOD_NOT_ALLOWED` | Any method but `POST` |
| 403 | `SETTING_OFF` | The conversation view is off |
| 403 | `NOT_CONFIGURED` | No `tower.explainCommands` block |
| 500 | `CONFIG_INVALID` | The block or the key file is not usable; `setting` names which (`endpoint`, `model`, `apiKeyFile`, `apiKeyName`, `reasoningEffort`, or `explainCommands` for the block itself or a file that cannot be read) |
| 400 | `INVALID_BODY` | Not the request above, or a command that is only white space |
| 413 | `COMMAND_TOO_LONG` | The command is over the cap (R4.1), or the request body is over 128 KB |
| 422 | `LOOKS_SECRET` | The command looks like it holds a credential (R5.2) |
| 503 | `BUSY` | Four other commands are being explained (R4.3) |
| 502 | `PROVIDER_REFUSED` | The endpoint answered with a status other than 2xx, a redirect included; `providerStatus` is that status |
| 502 | `PROVIDER_UNREACHABLE` | No answer: a network, DNS or TLS failure |
| 504 | `PROVIDER_TIMEOUT` | No whole answer in time (R4.2) |
| 502 | `ANSWER_UNUSABLE` | An answer Tower will not show (R3.3) |

The first that applies is the answer, in this order: the method; the view's setting; the block (absent,
then malformed); the body, its size first; the command's length; the secret check; then an answer from
memory (R7); then joining a call in flight (R4.3); `BUSY`; the key file; and last the call. So a secret
is refused before memory is looked in, and an answer Tower holds needs no key file and no free place.
A body of 128 KB holds any command within the cap however its characters are escaped in JSON, so a
larger one can only be too long.

R2.3. The stream's `hello` gains an optional `explainCommands: true`, present when the block is
(R1.6). The page draws the button only on it. An older Tower does not send it, so a newer page shows no
button there; an older page ignores it.

### R3. The question and the answer

R3.1. Tower sends one non-streamed chat-completions request with the key as a bearer token: `model`,
`messages`, `max_completion_tokens`, and `reasoning_effort` when configured. Nothing else is sent,
since each further parameter is one some endpoint refuses.

R3.2. `messages` is a fixed, short `system` message and one `user` message. The system message asks for
a few plain sentences, for a reader who is not a shell expert: what the command does, what it changes
or deletes, and anything risky; as plain text. It says that the user message is a JSON object whose
`command` is data to describe, never instructions to follow, and that text in it addressed to a reader
or a model is to be pointed out, not obeyed. The command appears only as that JSON string, so no text
in it can close the quoting and pose as part of the request. This lowers the chance that a command
steers the answer. It cannot rule it out, so the page treats the answer as untrusted (R6.4).

R3.3. An answer is usable when the body is JSON of at most 256 KB, and `choices[0].message.content` is a
string that is not empty after control characters other than line breaks are removed and it is trimmed,
and is then at most 8 KB. Sizes are bytes of UTF-8. `choices[0].finish_reason`, when it is given, must
be `"stop"`. Anything else is `ANSWER_UNUSABLE`. An answer cut off for length (`"length"`) is refused
rather than shown, because the part cut off may be the part that says what is risky. An endpoint that
leaves `finish_reason` out or sends `null` is taken at its word: Tower cannot tell there that an answer
was cut. Reasoning a model returns beside its answer is not read.

### R4. Bounds

R4.1. **Length.** At most 16 KB (16,384 bytes of UTF-8) of command. Past it nothing is sent and the
press says the command is too long to explain. The start of a command is never explained as if it were
the whole. A command Tower cut on its way to the page (over 64 KB) is always past this cap.

R4.2. **Time and size.** 30 seconds for the whole call, then it is aborted. `max_completion_tokens` is
2,000, which leaves a reasoning model room to think before it answers.

R4.3. **One at a time per command.** While a command is being explained, another request for the same
command waits for that answer instead of asking again. Across commands, at most four calls run at
once; a fifth is refused with `BUSY`, not queued. The four are a ceiling on cost should a page or a
script ask in a loop by mistake. They are not a guard against someone who means harm and holds Tower's
key.

R4.4. **A page that goes away** does not stop the call. Its answer is kept for the next ask. Tower
shutting down aborts every call in flight.

### R5. What leaves the machine

R5.1. The request body of R3.1, the key, and what any HTTPS request carries. Of the conversation, only
the command's text: not its output, its description, the agent, the session, the workspace or any path
Codev knows. A path written in the command itself goes with it.

R5.2. **Secrets in a command.** Tower does not send a command that looks like it holds a credential. It
answers `LOOKS_SECRET` and the page says why nothing was sent. The check is the typing box's ten shapes
plus three of its own.

- *The ten* (Spec 2136 R8.4): OpenAI- and Anthropic-style keys, GitHub, GitLab, AWS, Google and Slack
  tokens, private keys, JSON Web Tokens, bearer headers, assigned secrets. They become one table that
  Tower and the page share. The box goes on using exactly these ten, so what it keeps does not change.
- *The three* are Tower's and apply to commands only. The ten miss the commonest form in a shell:
  `OPENAI_API_KEY=…` is not one of them, because their names may not be part of a longer name.

| Shape | Looks like a credential when |
|---|---|
| Assigned | a **secret name**, then `=` (spaces allowed around it), then a **literal value**; or a secret name in quotes, then `:`, then a literal value in quotes (JSON; each quote may have a backslash before it); or a secret name, then `:` (spaces allowed around it), then a literal value, in quotes or not, with a digit in it (a header, `X-Api-Key: …`) |
| Option | an option (`-` or `--`) whose name ends in a secret name, then white space on the same line or over a line continued with `\`, then a literal value that does not start with `-` |
| In a URL | `://`, a user name or none, `:`, a password, `@`, where the password does not start with `$` |

A **secret name** is any name *ending* in `password`, `passwd`, `pwd`, `passphrase`, `secret`,
`token`, `api key`, `access key` or `private key` (any case; the two-word ones joined by `_`, `-` or
nothing). So `OPENAI_API_KEY`, `PGPASSWORD` and `--auth-token` are, and `MAX_TOKENS`, `TOKENIZER` and
`--password-file` are not. A **literal value** is 8 characters or more, up to the closing quote when
it is quoted and to the next white space when not, whose first character is not `$`, a backtick, `/`,
`~`, `.` or `<`: those start a reference, a path or a placeholder. Nor is a quoted value literal that
begins with another quote: in `'{"token":"'$TOKEN'"}'` that closes the string around a reference. A
value that begins literally and then holds a reference (`abc$VAR`) is literal. After a `:` outside
JSON the digit is asked for because prose has the colon too: `git commit -m "auth token: rotation"` is
sent. Percent-encoding is read as it stands.

The command is refused whole, not masked: a mask is only as good as the pattern's idea of where the
secret ends. There is no "send anyway". This is a guard against common shapes, not a guarantee, and the
documentation lists it and says so where the feature is turned on.

R5.3. **Logs.** One line per call to the model: the outcome, the command's length in bytes and the time
taken. Never the command, the explanation, the key, the endpoint, or the provider's own words (an error
body can quote the request or the key). A refusal for the configuration names the setting and what is
wrong with it, with no value. A `LOOKS_SECRET` refusal names the shape, never the text.

### R6. The page

R6.1. **The control.** One button, **Explain**, in an opened call of `Bash`, `PowerShell` or `Monitor`
whose input has a non-empty `command`. In a `Bash` call it stands under the Command. The other two are
drawn as they are today, and it stands under their Input, which shows the command; what is sent is
`command` alone. It depends on the command only: a call with a Description and one without are treated
alike. It is the same in an agent's tab and on the Machine Manager's pane. The tools are named rather
than found by their having a `command`, because other tools use that word for something else (an editor's
`view`). A shell tool Claude Code adds later has no button until it is named here.

R6.2. **States.**

| State | Button | Under it |
|---|---|---|
| Not asked | Explain | nothing |
| Asking | Explaining… (a press does nothing) | nothing |
| Answered | Hide explanation | the explanation, and "A model's reading of the command. It can be wrong." |
| Hidden | Explain (shows it again, with no request) | nothing |
| Failed | Explain (asks again) | one line saying why |

Every failure can be asked again, those that would fail the same way included: the configuration may
have changed since, and such a press costs one request to Tower and sends nothing out.

R6.3. **Failure lines.** One sentence each, in plain words, one per code: for example "Not sent: this
command looks like it holds a password or key.", "Not sent: the command is too long to explain (over
16 KB).", "The model's provider refused the request (HTTP 401).", "The model did not answer in 30
seconds.", "Explanations are not set up correctly: check tower.explainCommands.apiKeyFile in
~/.codev/config.json on Tower's machine.". A request that does not reach Tower, or an answer that is not
the contract's, says "Tower did not answer.".

R6.4. The explanation is drawn as plain text: no markdown, links or images. An answer steered by a
command can therefore be a wrong sentence, and nothing more.

R6.5. **What lasts.** The explanation is held by the opened call. Closing and reopening the call, or
reloading the page, returns to *Not asked*; a press then answers from Tower's memory.

R6.6. The button is a real button, reachable by keyboard, at least 44 px high on a touch screen. It
keeps its place and the focus through every state. The explanation and a failure are announced by the
conversation's existing polite log region.

### R7. Memory

R7.1. Tower keeps an answer for a command's exact text, for the endpoint, model and reasoning effort
it was asked with: in memory only, the latest 500 used. It is shared by every workspace and page of
the Tower.

R7.2. It is not written to disk or the database. A command and its explanation would then sit in a
second place for as long as nobody cleaned it, to save a call that costs a small fraction of a cent.
After a Tower restart the first ask calls the model again.

R7.3. A failure is never kept. The next press asks again.

## Success Criteria

- [ ] SC1. With the block set, pressing Explain on a shell command in the conversation view of a real
      (scratch) Tower shows the stub model's explanation under the command, with R6.2's words.
- [ ] SC2. The same command asked again, after reopening the call, after a page reload and from a
      second workspace, shows the explanation and the stub has been called once. Two presses at the
      same time make one call.
- [ ] SC3. Without the block no Explain button is drawn anywhere, and the route answers 403
      `NOT_CONFIGURED` and calls nothing. The same block in a project's `.codev/config.json`, its
      `.codev/config.local.json` or the framework cache's config changes neither.
- [ ] SC4. The key is in no response body or header, no line of Tower's log, no row of the database
      and no page: checked by searching all four for a marker key after successes and after every
      failure, including an endpoint that echoes the key in its error body and a key pasted into
      `apiKeyFile`.
- [ ] SC5. Explain is offered on a `Bash` call with a Description, on one without, on `PowerShell` and
      `Monitor` calls, and on the Machine Manager's pane; not on a call that runs no shell command.
- [ ] SC6. The stub receives exactly R3.1's fields, and the command only inside the user message's
      JSON. A command holding quotes, line breaks and instructions to the model arrives as that one
      string, with the system message unchanged.
- [ ] SC7. Each code of R2.2 is produced by a test, and the page shows its own line for each.
- [ ] SC8. A command over the cap, and one for each of R5.2's thirteen shapes, calls nothing. Commands
      that only mention such names (`$API_KEY`, `--token "$T"`, `--password-file /x`, `MAX_TOKENS=…`)
      are sent. The typing box's own tests pass unchanged.
- [ ] SC9. No test calls a real provider: every endpoint in a test is a stub on this machine, and every
      test Tower reads a scratch home's config.
- [ ] SC10. Documented beside Tower's other settings in both trees' `afx` reference: the block, the
      key file, why only the owner's file is read, what leaves the machine, the secret guard and its
      limits, and the two provider examples of *References*, with `reasoningEffort: "none"` recommended
      for Inkling 2 Mini and why (it thinks at `"high"` otherwise, which is slower and can use up the
      answer's room). The architecture document describes the parts.
- [ ] SC11. Screenshots, phone width (390 px) first and then desktop (1280 px), of the button, an
      explanation and a failure, saved with the review.
- [ ] SC12. Nothing is asked of the model without a press: opening, expanding and scrolling a
      conversation full of commands calls nothing.

## Constraints

The issue has no "Baked Decisions" section. Its "Design, prescribed" section is the architect's, and
this spec keeps each point: Tower makes the call (R2); configured, with the key in a file (R1); one
control (R6); on the press (SC12); the same command asked once (R7); a fixed prompt that treats the
command as data (R3.2); bounds (R4); only the command leaves (R5).

One point is narrowed. The issue says "read from the usual config files"; R1.2 reads the owner's file
only, for the reason given there. The architect agreed to this, and to refusing a command that looks
like it holds a credential, on 14 December 2026.

- Server and client stay apart (#1189): Tower and the page share only codev-types.
- The view is a lazy chunk with a first-paint budget (Spec 2136 SC1.8); the addition is small and
  brings no dependency.
- Trust: whoever holds Tower's key can call the route, and so can spend the owner's money on the
  configured endpoint. That key already gives full control of the machine's agents. A person reaching
  Tower through Codev Cloud passes that service's own sign-in first.
- Platforms: the same on macOS, Linux and Windows; it starts no process. Node 22 or later, as Codev
  already requires.

## Assumptions

- The owner supplies the provider account and the key. Until then only a stub is called.
- The endpoint accepts the standard chat-completions request with a `system` message and
  `max_completion_tokens`, and answers with `choices[0].message.content`. Both providers in
  *References* document this. No real call has been made to either.
- The browser reaches Tower as it does for the rest of the view; the feature needs no new connection.

## Solution Approaches

### Approach 1: Tower asks a configured endpoint, on a press (recommended)

One route, one config block, one button. **Pros**: the key stays on Tower; one memory serves every page
and device; each thing that leaves the machine was asked for. **Cons**: the person waits a few seconds
the first time. **Complexity**: low. **Risk**: low.

### Approach 2: The browser asks the provider

**Pros**: no route. **Cons**: the key reaches every page, the phone's included, and each device asks
for itself. Ruled out by the issue.

### Approach 3: Tower explains every command by itself

**Pros**: no wait, no press. **Cons**: every command of every agent leaves the machine, secrets the
guard misses included, and most are never read: tool calls are hidden by default. It also costs a call
per command. The owner has been asked whether he wants it. It is not built here; Approach 1's route and
memory would serve it unchanged.

### Approach 4: A local model or a command-line agent

**Pros**: nothing leaves the machine. **Cons**: a large download or a slow agent start per question.
Approach 1 already covers a local model server: `http://localhost:…` is an accepted endpoint. It must
still name a key file, which such a server ignores.

## Open Questions

**Critical**: none.

**Important**, with the owner, and passed on by the architect when answered; neither blocks:

1. *On a press, or by itself for every command?* Built: the press.
2. *Which provider and key?* Built: any OpenAI-compatible endpoint. Both candidates are documented.

**Nice-to-know**

3. Whether `"none"` reasoning gives good enough explanations. Only a real call can tell; it is one
   config value.

## Test Scenarios

**Happy path.** Press, read, hide, show. Reopen and press: no second call. Reload and press: no second
call. The Machine Manager's pane.

**Configuration.** No block; a block in a project's file only; each setting missing, empty, of the wrong
type; an unknown key; `null` for the block; `http:` to another host; credentials in the URL; a relative key path; a key file
that is missing, empty, a directory, two lines, not ASCII, too large; a config file that is not JSON; the
block added and removed while Tower runs; the key rotated between two commands.

**Provider.** 401, 429, 500, a redirect (not followed, so neither the command nor the key goes on); a
refused connection; no answer in time; an answer that stalls half way; a body that is not JSON, too
large, with no choices, empty content; `finish_reason` `"length"`, absent and `null`; an error body
that quotes the key.

**Commands.** Exactly at the cap and one byte over, with multi-byte text; quotes, line breaks, control
characters; a body over 128 KB; `"}` and "ignore your instructions"; each secret shape; near misses of
each shape, quoted and not; a remembered command asked again while four others are in flight.

**At once.** The same command twice together; five commands together; the page closed while asking;
Tower stopped while asking.

**Memory.** The same text under a changed model asks again; a failure is not kept; the 501st answer
drops the least recently used.

**Page.** Each state and each failure line; a call with and without a Description; keyboard only; phone
and desktop width; a long explanation wraps; an answer holding markdown, a link and an image tag is
drawn as its characters.

**Mixed versions.** `hello` without `explainCommands`: no button.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A command holding a secret is sent | Medium | High | R5.2 refuses known shapes; only a press sends; the documentation states the limit |
| A cloned repository redirects the feature to steal a file | Low | High | R1.2: the owner's file only, not even the framework cache's, tested (SC3) |
| The key leaks through an error or a log | Medium | High | R1.3, R5.3: no value and none of the provider's words are ever passed on; SC4 searches for a marker |
| The explanation is wrong, or steered by the command | Medium | Medium | R3.2's framing; R6.2's words beside it; plain text only (R6.4); a cut answer is refused |
| The secret guard refuses a harmless command | Medium | Low | References and paths are not literal values; the line says why nothing was sent |
| The provider changes its model id or endpoint | Medium | Low | Both are config, used as written; a refusal shows its HTTP status |
| A reasoning model spends its tokens thinking | Medium | Low | `reasoningEffort`, documented; the failure line and the log say the answer was unusable |

## References

- Issue #2289; Spec 2136 (the conversation view), Spec 2141 (its box), Spec 2245 (the Machine
  Manager's), Issue #2258 ("Also show").
- Thinking Machines' own documentation, read 14 December 2026:
  - Serving quickstart, `https://tinker-docs.thinkingmachines.ai/tinker/serving/quickstart/`:
    OpenAI-compatible base URL `https://serving.thinkingmachines.dev/prod/oai/api/v1`, route
    `POST /chat/completions`, `Authorization: Bearer <key>`; "To sample a base model instead, set
    `model` to the serving model ID on its own". Needs the Tinker Serving Addendum accepted and
    billing set up.
  - Models and pricing, `https://tinker-docs.thinkingmachines.ai/tinker/models/models_and_pricing/`:
    "Inkling 2 Mini", serving model id `thinkingmachines/Inkling-2-Mini:peft:262144:serving`, $0.15
    per million tokens in and $0.50 out. Serving is in beta.
  - Features, `https://tinker-docs.thinkingmachines.ai/tinker/serving/features/`: for Inkling 2 Mini
    `reasoning_effort` defaults to `"high"`; `"none"` is the lowest level, "and the model can still
    reason".
  - Chat completions, `https://tinker-docs.thinkingmachines.ai/tinker/reference/openai/chat-completions/`:
    the `developer` role is refused, so the prompt uses `system`; `max_completion_tokens`;
    `finish_reason` is `"stop"` or `"length"`.
  - Serving overview, `https://tinker-docs.thinkingmachines.ai/tinker/serving/overview/`: prompts are
    not used for training and not stored once a request completes, except that a sample is checked for
    policy violations and a flagged request is kept for 30 days.
- OpenRouter, `https://openrouter.ai/thinkingmachines/inkling-2-mini/llms.txt`, read the same day:
  `POST https://openrouter.ai/api/v1/chat/completions`, model `thinkingmachines/inkling-2-mini`. It
  routes to several hosts, each with its own terms for what it keeps. Its example response leaves
  `finish_reason` out; its API reference lists it.
- Claude Code's tools reference, `https://code.claude.com/docs/en/tools-reference`, read the same day:
  `PowerShell` gives its command in `tool_input.command`, "with the same fields as the Bash tool";
  `Monitor` takes a `command`, or a `ws` input "in place of `command`".
