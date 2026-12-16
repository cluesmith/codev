# Codex record fixtures (Spec 2410)

Written by hand from Codex's public format, not captured from a real session: no person's conversation is
in them. The format is the one Spec 2410 read in Codex's source at commit `93fa3c4` (release 0.178.0):

- the line envelope (`timestamp`, `type`, `payload`), the head (`session_meta`) and the kinds of line, event and
  item: Codex's protocol types (`codex-rs/protocol/src/`);
- what is written to the record, and the paginated history mode: `codex-rs/rollout/src/recorder.rs`,
  `codex-rs/rollout/src/policy.rs` and `codex-rs/history/src/lib.rs`;
- the legacy tools' names (`shell`, `exec_command`, `local_shell`, `apply_patch`, `update_plan`) and their
  arguments were not seen verbatim; a name or field that differs changes only which card is drawn (spec,
  Assumptions). `exec_command`'s command is read from `cmd` as well as `command`.

Where a real record differs, the real-session check (spec R13) and the format check (R9.3) say so.

Every line keeps fields the view must never pass (R6.6): a working directory, the model, instructions, git
details, reasoning text and summaries, image data and paths, `text_elements`, token usage, a compaction's
summary, environment context and `AGENTS.md` text in `response_item` messages. Each is marked `SECRET` or is
the path `/home/owner/secret-project`, so a test can prove none leaves Tower.

| file | session | what it is |
|---|---|---|
| `paginated.jsonl` | `…c0de` | a paginated record: a prompt with an image, thinking, commentary, a failed command, a file change (add, update, delete), two MCP calls (one failed), a web search, a plan, a compaction, an interrupt, a final answer; and between them lines that are skipped: `turn_context`, `token_count`, `task_started`/`task_complete`, an unknown event, an unknown item kind, an unknown line type, `compacted`, a `turn_aborted` not an interrupt, and a legacy `response_item` call |
| `legacy.jsonl` | `…01e9` | the same conversation as a legacy record (no `history_mode`): `user_message` with images, reasoning, answers, `shell`, `apply_patch` (custom tool), `update_plan`, a tool by name with array output, `local_shell_call`, `exec_command`; skipped: `response_item` messages of every role and reasoning, `patch_apply_end`, `web_search_end`, an `item_completed`, `token_count`, an unknown line type without a timestamp, `compacted`, a `turn_aborted` not an interrupt |
| `misfit-not-session-meta.jsonl` | `…01e9` | the first line is not `session_meta` |
| `misfit-other-session.jsonl` | `…01e9` | the head names the paginated record's session |
| `misfit-unknown-mode.jsonl` | `…c0de` | the head names a history mode the view does not know |
| `misfit-usermessage-no-content.jsonl` | `…c0de` | a `UserMessage` item without `content` |
| `misfit-function-call-no-call-id.jsonl` | `…01e9` | a `function_call` without `call_id` |

The refusals of a record's location (archived, compressed, links, other names) are made in a temporary Codex
home by `codex-location.test.ts`, with real links, rather than kept here.
