# Unreleased

<!--
  TEMPLATE — copy to docs/releases/UNRELEASED.md at the start of each release cycle:

      cp docs/releases/UNRELEASED.template.md docs/releases/UNRELEASED.md

  Edit UNRELEASED.md across the cycle (the working copy). NEVER edit this
  template directly — it's the cold-start structure, untouched between cycles.

  Per-PR architect workflow (on the docs/vscode-changelog branch):
    1. cd worktrees/changelog                       # no fetch / no rebase — branches diverge by design
    2. Add the CHANGELOG entry to apps/vscode/CHANGELOG.md under [Unreleased]
       (add the [Unreleased] heading if it's missing — post-release state removes it)
    3. Add the matching release-notes entry to UNRELEASED.md under the right section:
         substantive change → its own ## section
         small vscode item  → Polish
         non-vscode change  → Other fixes
    4. Commit both files together; plain `git push` (fast-forward, no force)

  Why no rebase, ever: main moves with code merges, docs/vscode-changelog moves
  with changelog/release-notes entries — neither branch touches the other's
  files, so they diverge by design and reconcile at release time via merge.
  Rebasing rewrites commit hashes and forces force-pushes for zero real benefit.

  At release time:
    1. Rename the title to `# vX.Y.Z <Codename>` and add `Released: YYYY-MM-DD`
    2. Replace this entire comment block with the release Summary paragraph
       (one paragraph framing what shipped — lead with the biggest story)
    3. Fill in the Contributors section at the bottom
    4. git mv docs/releases/UNRELEASED.md docs/releases/vX.Y.Z-<codename>.md
    5. Commit, plain push, merge to main alongside the version bump
    6. Re-cp the template back to UNRELEASED.md to start the next cycle
-->

## Your account's coordinator, and reading your other Towers

- **Connecting a Tower gives your account's coordinator its access** (Specs 2125, 2402). When your Codev Cloud account names one of your Towers its coordinator, every other Tower you connect lets it message every architect and the Machine Manager there and read that Tower (its machine report, agents, quota shares and open decisions). Nothing is asked and no option is needed, at a terminal or off one: `afx tower connect` says it in one line, naming the coordinator and the command that turns it off. A coordinator named later, or moved to another Tower, has the same at once, with nothing done on your machines; when the account names none, nobody has it. Each request is still admitted on its own statement from Codev Cloud (the role, and your own account): never another owner's coordinator, never one of your ordinary Towers without a grant a person made, and messages still go through each Tower's mailbox and prompt gate.
- **Turning it off for one machine.** `afx peer coordinator deny`, `afx tower connect --deny-coordinator`, or **Turn off for this machine** on the Peers panel, which asks once and works through Codev Cloud's address too. Anyone may turn it off, an agent included. The no is to the role, not to a Tower: it holds across restarts, upgrades and `--reauth`, and when the role moves or is taken away and given again. Turning it back on is a person's decision, at that machine: `afx peer coordinator allow` asks to confirm (off a terminal, it needs `--a-human-explicitly-approved-this`). A new registration (another account, or a new Tower id) is a new connect and starts from the yes again. `afx peer coordinator`, `afx peer grants`, `afx peer list`, `afx tower status` and the Peers panel say what the coordinator may do here and why: by connecting to Codev Cloud, as set at this machine, or turned off at this machine.
- **The risk, plainly.** Whoever can sign in to your Codev Cloud account, or runs the service, chooses the account's coordinator, and so reaches every architect and Machine Manager on every connected Tower. The signed-in session can already open each connected Tower's page.
- **Reading another of your Towers with `afx`.** `afx machine --tower <tower>` prints another Tower's machine report as `afx machine` prints this one's, and the new `afx machine agents` and `afx machine decisions` read any of your Towers' agents (builders waiting at a gate first) and open decisions, locally or with `--tower`. Reads travel over the same vouched route as messages and carry a fixed set of fields: never terminal contents, transcripts, message bodies, or file contents beyond a decision's question and ruling. Long reads arrive in pages and are joined.
- **Grants with capabilities.** `afx peer grant` gains `--read` (machine, agents and quota shares), `--read-decisions` (decisions), `--architects` (every architect on the Tower) and `--coordinator` (the role instead of a Tower); `afx peer revoke` takes the same, and `--read` alone removes only that capability. Narrowing the coordinator holds: `afx peer revoke --coordinator --read-decisions` keeps the rest of what it had by connecting, and revoking everything turns it off. `afx peer show` says what you may read there, and `afx peer log` records every read, in and out, with its size and never its content.
- **Upgrading a Tower that is already connected.** It changes when it runs this version, with no command and nothing printed at that moment; `afx tower status` and the Peers panel show the coordinator's sentence, and nothing goes on the Attention tab. Two things change, each with the command that turns it off:
  - When your account names a coordinator, it may now message every architect and the Machine Manager on every connected Tower and read it, unless a person said no on that machine or turned remote messaging off. To turn it off for a machine: `afx peer coordinator deny`.
  - A remote-messaging switch nobody ever touched now reads on, so a Tower grant a person made before ever turning messaging on starts to count. To turn it off: `afx peer off`. A switch a person turned off stays off. One case has no record to keep: `afx peer off` run under 4.0.0 on a switch nobody had touched wrote nothing (the switch already read off), so that switch now reads on too. Running `afx peer off` once after the upgrade records it.

  Restart Tower after upgrading so the new routes are there: until then the new commands say the running Tower is older than the CLI.

## Writing to the Machine Manager on another of your Towers

- **`afx send afx://<tower>/manager "…"`** (Issue #2105). An architect, or the Machine Manager, on one of your Towers can now write to the Machine Manager on another, and get its answer back. The message goes through that Tower's mailbox and prompt gate like any other, with the REMOTE header naming the sender and a last line that is the reply command. The Machine Manager may write to architects and Machine Managers on your other Towers, never to builders there. A builder that tries is told to ask its architect. `afx peer show <tower>` lists `afx://<tower>/manager` when you may write to it.
- **A grant of its own.** `afx peer grant <tower> manager [--hold]` lets that Tower write to the Machine Manager here, and `afx peer revoke <tower> manager` takes it back. No other grant covers the Machine Manager, `--all` and every grant made before this version included. `afx peer grants` shows it as `manager (the Machine Manager)`.
- **Your account's coordinator** reaches it without a new step. Connecting gives it the Machine Manager beside every architect. Where a person already said yes, or granted the coordinator every architect or everything here, the upgrade stores one grant more, `manager`, in the same mode and dated as that choice (global.db 36 → 37), so nobody is asked again. Anything narrower is unchanged, and a no stays a no. `afx peer revoke --coordinator manager` removes it alone; `afx peer revoke --coordinator --architects` leaves it in place.
- **Both Towers need this version.** A Tower of this version writing to an older one is refused with `peer-too-old`: "<tower> runs a Codev too old to carry the Machine Manager's address. Update Codev on <tower>; nothing was delivered." Nothing goes to an architect instead. An older Tower refuses before sending, in its own words. Update Codev on it and restart its Tower.
- **Going back a version** after the upgrade, while a `manager` grant is stored: the Codev before this one cannot read it. Its `afx peer grants`, `afx peer list`, `afx peer coordinator` and `afx peer off` answer `INTERNAL_ERROR`, and the Peers panel does not load. Messages from your other Towers go unanswered, and their senders hold them and try again. Tower runs otherwise, and nothing is lost. Go forward again, or remove those grants before going back (`afx peer revoke --coordinator manager`, `afx peer revoke <tower> manager`).

## Polish

<!-- Small vscode items as bullets:
       - **<Headline>** (#<issue>, PR #<pr>). <One short paragraph of context.>
     Move out to its own ## section if the entry grows past ~3 sentences. -->

## Other fixes (dashboard, porch, infrastructure)

<!-- Non-vscode work that ships in the npm release. Same bullet shape as Polish. -->

## Breaking changes

- **A connected Tower lets your account's coordinator in after the upgrade, and an untouched remote-messaging switch reads on.** See *Upgrading a Tower that is already connected* above for what changes and the two commands that turn each off (`afx peer coordinator deny`, `afx peer off`).

## Install

```bash
npm install -g @cluesmith/codev@X.Y.Z
afx tower stop && afx tower start
```

The VS Code extension ships separately via the Marketplace — `Codev` extension by `cluesmith.codev`, version `X.Y.Z`.

## Contributors

<!-- Filled at release time. Use the topic-first voice from prior release notes:
       - **<Name> (@<handle>)** — <topic>: <what they did across which PRs>.
       - Builders working under AIR / BUGFIX / PIR / SPIR protocols across the PRs in this release.
     Source: git log v<prev>..HEAD --merges --pretty=format:"%h %an %s" -->
