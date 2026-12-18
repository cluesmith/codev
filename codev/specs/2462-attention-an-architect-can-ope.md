# Specification: Architect-owned Attention follow-ups

## Problem Statement

An architect can promise the owner an update later, but it cannot start a tracked thread for that promise. The promise lives in the architect's notes; the owner cannot see who owes what or when, and the architect gets no reminder.

## Current State

Attention tracks requests started by the owner and sent to the workspace's main architect. Track takes a request out of the owner's open list until a new answer arrives, and tells the Machine Manager to follow it. That is not a suitable stand-in for “I will check the migration on Friday and report back.” A decision item is not suitable either: items ask for the owner's word. Today the local machine Attention read includes requests with their threads; the peer read does not include requests.

## Desired State

- **Open:** `afx attention follow --title "<title>" --owes "<what, and to whom>" [--due <time>] [--file <first text>]` prints a new `followup.` id with eight lowercase hex characters. The workspace architect's name is recorded as the opener. Builders, the Machine Manager and plain shells cannot open one. The title and obligation are required nonblank plain text; the title is one line. Use a date and time with an explicit UTC offset or `Z` for `--due`, normalized to UTC: e.g. `2026-12-18T17:00:00Z`. A past time is allowed and is due on the next sweep. Invalid fields or an unreadable/blank supplied file leave no follow-up. With no file, it starts with no news.
- **Track:** Active follow-ups appear in the existing Tracking list next to tracked requests, using the list's existing type sizes. Show the title, the architect's name with “follows up,” what is owed, the due time if any (marked overdue once it is past), and the time of the latest news if any. Use the existing thread view and reply and Done controls; no new list, input or page instructions. It has no item kind or word line and never contributes to the owner's open list or waiting count.
- **News:** The opener uses `afx attention answer <followup-id> --file <file>`, with no question number. Every successful addition is appended, even without a corresponding owner message, and remains visible without making the owner responsible for replying. Latest news means the opener's latest post (the optional first text counts), not when the owner last wrote. The owner can reply using the existing thread input. Their words go to the opener's inbox, not to `main` by default; like a request reply, saving its entry and its inbox message is one operation and repeating the same press does not send it twice. An opener who is registered but has no terminal receives held inbox messages as usual. If the opener's registration is gone, a new owner reply is refused as it is for a request without a recipient; the owner can still end the follow-up.
- **End:** The opener can run `afx attention done <followup-id>`. The owner can press Done in the thread; their first successful Done queues one `DONE <followup-id>` line to the opener. Done is idempotent, and a racing addition is either recorded before Done or refused after it. The thread stays available in history after Done, but accepts no new posts.
- **Remind:** Tower queues `DUE <followup-id>: <title>` once when an active follow-up reaches its due instant. It catches overdue work after restart. The guarantee is one durable inbox entry, not an immediate terminal write: the ordinary inbox and render gate decide when the architect actually receives it. If Done wins before enqueue, nothing is queued; Done does not recall a message already queued. No due time means no reminder. The Machine Manager gets neither tracking nor completion notices about a follow-up.
- **Read:** `afx attention requests` lists active follow-ups for its workspace alongside requests, `afx attention tracked` lists them across running workspaces, `afx attention show <id>` shows the thread (including after Done), and `afx attention history` lists ended follow-ups. The local and peer `afx machine attention [--tower <tower>] --json` read adds `workspaces[].followups[]`: each entry is exactly `id`, `architect`, `title`, `owes`, `dueAt`, `openedAt`, `latestNewsAt`. Timestamps are ISO 8601 UTC; `dueAt` and `latestNewsAt` are null when absent. Only active follow-ups are listed, with no thread text or `qa`; human-readable machine output labels them as the architect's follow-up. Local request reads are unchanged, and peers still receive no requests. A reading Tower without this feature can omit the new field; absence is not evidence of an empty list.
- **Draw the line:** A follow-up is an architect's commitment, not a way to ask the owner for a word. If the owner's word is needed, open an item. Reserve `followup.` for these threads: lint reports any item heading whose parsed id starts with it, and new requests stay in their separate `request.` namespace.

## Success Criteria

- [ ] The architect opens a follow-up with and without first text; two further news entries both remain, and no write moves it into the owner's open list or changes its count.
- [ ] Unauthorized terminal roles cannot open one; a sibling architect cannot post news or end the opener's follow-up; an item using the reserved prefix is reported by lint.
- [ ] An owner reply is delivered via the inbox to the opener; either side can end the thread, an owner Done sends only one notice, and the ended entry is listed in history with its thread readable.
- [ ] With a stand-in clock and database reopen modeling Tower restart, an active due follow-up produces one inbox entry, never a second; a follow-up ended before due produces none.
- [ ] The existing Tracking view shows one request and two follow-ups, one overdue, with no horizontal scrolling, at phone width first and then desktop; save both pictures for the PR gate. Total owner waiting is unchanged.
- [ ] Both machine reads expose exactly the agreed follow-up metadata and no thread; the gate compares the before/after shapes in one block and names the page's thread path.
- [ ] Both framework trees document the feature in the decision protocol, architect role, `afx` skill and command reference. At the gate, report the schema versions and old-build behavior if storage changes.

## Constraints

- Keep existing item, request and Machine Manager behavior. Reuse the authenticated workspace Attention surface; architect commands use the established local terminal identity convention and Tower verifies the workspace registration and ownership. This is not a new security boundary between processes with the same local account and Tower key. The peer read retains its existing read permission and paging limits; it never exposes the thread or writes back.
- Follow-up lifecycle does not depend on a decisions file or write to it. Metadata, posts and notice state survive a Tower restart. Existing databases migrate additively; an older build must not turn follow-ups into requests or open items. It does not schedule new follow-up notices. Inbox entries already queued are ordinary messages.
- Use the existing limits on message-sized text and bound single-line title and obligation metadata so one follow-up fits the peer read. Done retains the record. Workspace stop is not completion; workspace removal keeps the history and must not leave a scheduler targeting a removed workspace. Workspace movement must not cause reminders from a copy before cutover.
- Trial verification runs under isolated agent-farm and shellper storage on a non-live Tower port, without IDE or live agent terminals. No new dependency or minimum tool version is required.

## Assumptions

The opener's identity, like existing request recipients, is the registered architect name within the workspace, not a particular terminal or session. Due dates are absolute instants, not natural-language or recurring dates. Tower can enqueue a reminder only while running; the browser can still mark an active follow-up overdue independently of prompt availability.

## Solution Approaches

### Approach 1: A distinct tracked topic (recommended)

Give follow-ups their own lifecycle and append-only conversation. Adapt that topic to the existing Attention lists, history, thread controls and inbox. This adds a narrow storage/read surface and makes the separation from owner waiting states and the peer data boundary explicit.

### Approach 2: A new flavor of owner request

Seed a request on the architect's behalf and treat it as permanently tracked. This reuses request storage and view data, but normal requests infer turns from question/answer pairs, notify the Manager when tracked, and return to the open list on a new answer. Hooking every transition to special-case follow-ups risks unintended owner waiting, leaking a thread, or misreading new rows on downgrade.

## Open Questions

No blocking questions remain. The architect confirmed the standalone metadata-only machine read rather than adding tracked requests to the peer read.

## Test Scenarios

- Open as a named sibling architect; verify plain shell, builder and Manager refusals, ID format, workspace isolation, optional first post and invalid input.
- Add two independent news posts and read them in order; reply as owner and repeat the same submission. Check the inbox recipient and latest-news time, including with no live terminal, and unchanged wait counts.
- End separately as opener and as owner. Repeat Done, try replying and posting afterwards, and check history and inbox counts. A due tick racing Done must have one consistent winner.
- Move the stand-in clock from before due to after due, reopen the store before and after enqueue, and check active, undated and already-ended follow-ups. Check transaction failure leaves a reminder eligible for a later pass.
- Verify the two viewport sizes in Playwright, including long titles/obligations wrapping inside Tracking. Compare local and peer serializations against the exact allowed fields using synthetic thread text that must not appear on the wire.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| Follow-up starts waiting on the owner or tells the Manager | Medium | High | Keep it out of request buckets and the Manager's comparator; assert unchanged counts and notices. |
| Restart loses or duplicates a reminder | Medium | High | Commit the due claim and inbox record together, with Done checked in that transaction. |
| Peer read leaks a post or exceeds paging bounds | Medium | High | Project fixed metadata only and use existing bounded peer read mechanics, with continuation tests. |
| An old build mistakes new data for requests or items | Low | High | Store follow-ups separately; exercise compatibility using scratch databases. |

## References

- Issue #2462
- Specs 2209 (Attention), 2269 (owner requests), 2299 (Tracking), 2303 and 2338 (history), 2125 (peer reads)
