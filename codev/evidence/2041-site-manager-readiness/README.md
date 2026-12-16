# Spec 2041 — reading the Site Manager's readiness from its screen

Tower decides whether its Site Manager has reached a ready prompt by asking the render gate's own
classifier (`classifyBuffer` over the `SessionScreen` mirror, with the harness's gate profile),
which is the same reading mail delivery relies on. This directory holds how the readiness
fixtures were recorded and how the cold-start times behind the 45 s grace period were measured.

All runs: real harnesses under node-pty at 110x32 (the geometry of the committed gate fixtures),
`claude 2.1.334` and `codex-cli 0.167.0`, driven by [`capture.mjs`](capture.mjs). No Tower, no
shellper, nothing under `~/.agent-farm` touched. **Nothing is typed into a harness:** a
folder-trust or sign-in screen is recorded as shown, never answered, so no harness config is
written.

## The fixtures

In `packages/codev/src/agent-farm/__tests__/fixtures/site-manager-readiness/`, named
`<harness>-<screen>.<reading>.txt`; `spec-2041-readiness.test.ts` reads each through the
production `readScreenReadiness` and expects `<reading>`.

| Fixture | How it was recorded | Classifier verdict | Reading |
|---|---|---|---|
| `claude-prompt.ready.txt` | claude in a trusted directory | clean | ready |
| `claude-trust.not-ready.txt` | claude in a fresh untrusted directory: its folder-trust dialog | `no-composer-marker` | not ready |
| `claude-firstrun.not-ready.txt` | claude with an empty `HOME`: its first-run theme picker, before sign-in | `no-composer-marker` | not ready |
| `codex-signin.not-ready.txt` | codex with an empty `CODEX_HOME`: its sign-in screen | `no-composer-marker` | not ready |
| `codex-prompt.ready.txt` | codex in a fresh directory, `-c check_for_update_on_startup=false`: its ready prompt | clean (`no-region-end` until #1858) | ready (unreadable until #1858) |
| `codex-update.unreadable.txt` | codex in a fresh directory, update check on: its "Update available" dialog | `no-region-end` | unreadable |
| `codex-update-80x24.unreadable.txt` | the same dialog at 80x24, the size Tower starts sessions at | `no-region-end` | unreadable |

A screen the classifier cannot read at all is *unknown*, never *not ready* (the architect's
ruling in phase 4): the Site Manager is reported running, readiness not known, with the reason the
classifier gave, and no notification is raised. codex 0.167's ready prompt is such a screen: its
status line (`GPT-6-Astra medium · <cwd>`) matches none of codex's region-end patterns, so the
classifier finds the composer but not where it ends. That drift is #1858, its own BUGFIX; until it
landed a codex Site Manager read *running (readiness not known)*, and mail to it was held. #1858
made the codex profile's model-name match case-blind; this capture now reads clean, and its
fixture was renamed from `codex-prompt.unreadable.txt` to `codex-prompt.ready.txt`.

codex's "Update available" dialog also classifies `no-region-end`, so a codex launch that stops on
it reads unknown too, rather than not ready.

**codex 0.167 shows no folder-trust prompt in a fresh non-git directory.** There was no codex
trust screen to record; its sign-in screen stands for codex's not-ready case.

### Sanitizing

Raw captures carry the working directory (in claude's and codex's status lines, and in claude's
encoded project path) and the account tier. Each was replaced by a placeholder of the **same
length**, so every cursor move in the stream still lands where it did: the worktree path by
`~/site-manager-home` padded with `x`, its encoded form by `-site-manager-readiness-fixture-`
padded with `x`, and the plan name by `Basic`. codex repaints its status line in fragments, so
the user name and the directory names in it were also replaced word by word, each by `x`s of its
length. Each fixture was checked to contain none of the user name, the email, `/Users/`, the plan
name or the directory names, and was rendered again to confirm the screen still reads as recorded.

## codex's update dialog, and the update-check setting

When a newer codex exists, codex 0.167.0 opens on an "Update available" dialog whose selected
option is `› 1. Update now`. Its `›` is also codex's composer marker, and nothing below it matches
a region end, so the classifier reads the dialog `no-region-end` at 80x24, 110x32 and 120x36
alike. The Site Manager therefore reads it as *unknown*, never as *not ready*, and nothing is
ever typed into it.

`-c check_for_update_on_startup=false` was meant to keep an unwatched codex Site Manager from
meeting the dialog. The A/B on 0.167.0 at 80x24, nothing typed, did not prove it:

| Launch | Dialog shown |
|---|---|
| without the setting | 2 of 2 |
| with the setting | 2 of 2 |

An identical command earlier the same day had shown no dialog (3 of 3), so the setting's effect
depends on state this check cannot see. No launch argument was added: the architect's condition
was a proven setting.

**Do not drive a codex launch on a machine whose codex must not change.** Choosing "Update now"
runs `npm install -g @openai/codex`, and launching codex can also start its managed app-server
daemon's self-updater. A driver must never send a key to a screen it has not positively
identified (the thread's phase 4 incident).

## An attach that resizes the session behind Tower's mirror

[`resize-desync.mjs`](resize-desync.mjs) runs one real claude under a PTY at 80x24 and feeds its
output to two mirrors. The PTY is then resized to 120x36, as an attach from a larger terminal does.
One mirror follows the resize; the other stays at 80x24, as Tower's did before phase 4. It then
takes one turn: the text is typed only into a composer the following mirror reads as clean, and
Enter is sent only after the text echoed. claude 2.1.334:

| Moment | Following mirror | Stale mirror |
|---|---|---|
| ready at 80x24 | clean | clean |
| idle after the resize | clean | clean |
| after one turn (4 samples over 3 s) | clean | `busy:no-region-end` |

So the render gate held mail from the first turn after an attach, while readiness, which is read
at the idle prompt, still read ready. Since phase 4, `afx manager attach` and `afx attach` resize
through Tower (`POST /api/terminals/:id/resize`), and Tower resizes its mirror with the session.

## Cold start, and the grace period

Time from launching a new harness process to the first clean prompt (claude) or the first painted
composer (codex, whose prompt never classifies clean while #1858 is open), three runs each. Every
run is a fresh process (for codex, in a fresh directory); the machine's file caches were warm, as
they are for any start after the first since boot:

| Harness | Screen reached | Runs (ms) |
|---|---|---|
| claude, trusted directory | clean prompt | 407, 412, 408 |
| claude, untrusted directory | first output (its trust dialog) | ≈ 203 |
| codex, fresh directory, update check off | composer | 410, 412, 411 |
| codex, fresh directory, update check on | "Update available" dialog | 407 – 513 |

Both harnesses reach their prompt in about 0.4 s. A first launch after boot, with cold caches, was
not measured; it would have to be some hundred times slower to come near the plan's grace period
of 45 s, which therefore holds with far more than the 50 % margin the plan asks for. A slow boot
that reaches its prompt raises no notification, and a Site Manager stopped on a trust or sign-in
screen is reported within a minute of starting.

## Reproducing

From the repo root, after `pnpm build` so `packages/codev/dist` is current:

```bash
NODE_PATH=$PWD/packages/codev/node_modules \
  node codev/evidence/2041-site-manager-readiness/capture.mjs claude "$(mktemp -d)" /tmp/claude-trust.raw
NODE_PATH=$PWD/packages/codev/node_modules \
  node codev/evidence/2041-site-manager-readiness/capture.mjs codex "$(mktemp -d)" /tmp/codex-prompt.raw 30 \
  -- -c check_for_update_on_startup=false
```

Pass `HOME=<empty dir>` (claude) or `CODEX_HOME=<empty dir>` (codex) as a `KEY=VALUE` argument to
record the first-run and sign-in screens. Each run prints one JSON line: the time to first output,
to the first painted composer, to the first clean prompt (null if never) and the last verdict.
Read a raw capture before committing it, and sanitize it as above.
