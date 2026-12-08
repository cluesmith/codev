# Documentation quotes, fetched 2026-12-08

Verbatim, from the live pages (HTTP 200, no redirects), for question 2 (sign-in and terms) and for
the hook and SDK fields the prototype relies on. Section headings are the nearest heading on the
page. The consumer terms were fetched through a tool that caps quotes from that site at 125
characters, so those are fragments of one sentence.

## Agent SDK overview: https://code.claude.com/docs/en/agent-sdk/overview

- (Compare the Agent SDK to other Claude tools) "A library that runs the Claude Code binary, with
  Claude Code's capabilities, such as built-in tools, permissions, sessions, and hooks."
- (same) "To drive the same agent loop from a language other than Python or TypeScript, run the CLI
  as a subprocess with the `-p` flag and `--output-format json`."
- (Get started, note) "Unless previously approved, Anthropic does not allow third party developers
  to offer claude.ai login or rate limits for their products, including agents built on the Claude
  Agent SDK."
- (same note) "Use the API key authentication methods described in the Quickstart instead."
- (License and terms) "Use of the Claude Agent SDK is governed by Anthropic's Commercial Terms of
  Service, including when you use it to power products and services that you make available to
  your own customers and end users, …"

## Legal and compliance: https://code.claude.com/docs/en/legal-and-compliance

- (Legal agreements > License) "Your use of Claude Code is subject to:" … "Consumer Terms of
  Service - for Free, Pro, Max, and Ultra users"
- (Can customers offer Claude Code in their products?) "Unless we've mutually agreed otherwise,
  preinstalling or running Claude Code in your products or services (e.g. in hosted sandboxes or
  other agent infrastructure) requires agreeing to our Commercial Terms of Service and complying
  with the conditions below:"
- (same) "The Claude Code binary must not be modified. Claude Code must be installed and run as
  published by Anthropic, and customers may not remove, disable, or restrict any authentication
  method built into it (including methods that permit signing in with a Claude account or the
  user's own API key)."
- (same) "Customers may not pay for, resell, or intermediate Claude usage on their end users'
  behalf. Each end user must authenticate with their own Anthropic API key, Claude subscription
  plan credentials, or 3P inference provider credential (…)."
- (Usage policy > Authentication and credential use) "**OAuth authentication** is intended
  exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription
  plans and is designed to support ordinary use of Claude Code and other native Anthropic
  applications."
- (same) "**Developers** building products or services that interact with Claude's capabilities,
  including those using the Agent SDK, should use API key authentication through Claude Console or
  a supported cloud provider."
- (same) "Anthropic does not permit third-party developers to offer Claude.ai login into their own
  applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of
  their users."
- (same) "Moreover, developers may not collect, store, or intermediate Claude.ai credentials or
  session tokens — sign-in to a Claude account must complete through Anthropic's own flow."
- (same) "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with
  their own Claude subscription, including where a platform hosts Claude Code as described under
  *Can customers offer Claude Code in their products?* above."
- (Usage policy > Acceptable use) "Advertised usage limits for Pro, Max, and Ultra plans assume
  ordinary, individual usage of Claude Code and the Agent SDK."

## Run Claude Code programmatically: https://code.claude.com/docs/en/headless

- (Start faster with bare mode) "In bare mode, Claude Code never reads OAuth credentials or the
  system keychain." … "Set `ANTHROPIC_API_KEY` before running it, because bare mode doesn't use
  your subscription login:" (so outside bare mode, `-p` does use the subscription login)
- (Stream responses) "Use `--output-format stream-json` with `--verbose` and
  `--include-partial-messages` to receive tokens as they're generated."
- `--input-format stream-json` is not defined on the page; it is only mentioned in passing (Background
  tasks at exit).
- (Auto-approve tools) "In a Manual mode `claude -p` run, a call that needs approval is denied
  unless something approves it, such as a `PermissionRequest` hook or a `--permission-prompt-tool`."
- (Turn off permission prompts in unattended runs) "Without the flag or the
  `permissions.denyInsteadOfPrompting` setting, your run waits for that host to answer each
  permission request."

## Hooks reference: https://code.claude.com/docs/en/hooks

- (Common input fields) `transcript_path`: "Path to conversation JSON. The transcript file is
  written asynchronously and may lag the in-memory conversation, so it may not yet include the
  current turn's most recent messages when a hook fires."
- (same) "Hooks that need the final assistant text of the current turn should use
  `last_assistant_message` on Stop and SubagentStop instead of reading the transcript."
- (Decision control, PermissionRequest) `"hookSpecificOutput": { "hookEventName":
  "PermissionRequest", "decision": { "behavior": "allow", "updatedInput": { "command": "npm run
  lint" } } }`
- (Decision control) "`PreToolUse`: `updatedInput` directly under `hookSpecificOutput` replaces a
  tool's arguments before it runs." PreToolUse decision fields: "`permissionDecision`
  (allow/deny/ask/defer), `permissionDecisionReason`".
- Not verified verbatim (the page is ~300 kB and the fetch summarised part of it): that answering
  AskUserQuestion from a hook needs `permissionDecision: "allow"` with `updatedInput` holding the
  answers. Tested functionally instead (Results, question 3).
- No statement found on whether the transcript file's format is stable.

## Agent SDK, approvals and user input: https://code.claude.com/docs/en/agent-sdk/user-input

- "Claude calls the `AskUserQuestion` tool. This triggers your `canUseTool` callback with
  `toolName` set to `AskUserQuestion`."
- "Build the `answers` object as a record where each key is the `question` text and each value is
  the selected option's `label`:"
- TypeScript return: `{ behavior: "allow", updatedInput: { questions: input.questions, answers:
  {...} } }`

## Consumer Terms of Service: https://www.anthropic.com/legal/consumer-terms

- (3. Use of our Services, item 7; two fragments of one sentence) "Except when you are accessing
  our Services via an Anthropic API Key or where we otherwise explicitly permit it," … "to access
  the Services through automated or non-human means, whether through a bot, script, or otherwise."
- (2. Account creation and access) "You may not share your Account login information, Anthropic
  API key, or Account credentials with anyone else."
