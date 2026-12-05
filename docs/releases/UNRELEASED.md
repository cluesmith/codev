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

## Review pull request changes in the VS Code sidebar

The Pull Requests view in the VS Code extension now expands each pull request into its changed files and opens read-only diffs in the editor (#2008, PR #2028). The diff compares the pull request's head commit with the point where it branched from its base, which is what the forge shows. Codev fetches that commit into a hidden ref in your checkout and removes it once the pull request leaves the open list: nothing is checked out, no branch is created and `git status` is unchanged, so pull requests from forks are safe to open. File-to-file keyboard navigation and sidebar follow work as they do for builder diffs. Commenting from the editor is not part of this change.

## A calmer sidebar, and Tower terminals that keep up while agents work

Every agent tool call used to make every open Codev window refetch and redraw its whole sidebar (#2036, PR #2040). In the web Codev IDE that kept the progress bar and the sync badge lit, and each event stalled Tower for about 200 ms, which showed up as lag when typing in Tower terminals. Tower now signals at once only when an agent's state actually changes, and at most once every 30 seconds per workspace when only its last-active time moved. It also reuses an overview it has just built for up to one second, so a burst of windows asking at once shares one build. The extension ignores events for other workspaces, redraws only when something on screen would change, refetches only the workspace an event names, and refreshes an expanded builder row's file list only when the files changed. An agent's last-active time can now be up to about 30 seconds old in a client, and the backlog's age column up to 10 minutes.

## Polish

<!-- Small vscode items as bullets:
       - **<Headline>** (#<issue>, PR #<pr>). <One short paragraph of context.>
     Move out to its own ## section if the entry grows past ~3 sentences. -->

## Other fixes (dashboard, porch, infrastructure)

<!-- Non-vscode work that ships in the npm release. Same bullet shape as Polish. -->

- **A Codex review that cannot read the workspace now fails instead of passing** (#2037, PR #2039). On native Windows with no sandbox selected in the Codex config, the Codex reviewer could not run any command, said so with a `COMMENT` verdict, and porch counted that as a completed review. The Codex lane now selects the `unelevated` Windows sandbox when you have chosen none (your own selection wins), and on every platform a code review whose commands were all refused fails the consultation and writes no review file, so the phase cannot advance on it. On Windows a code review that ran no command at all fails the same way; on macOS and Linux one sandboxed read decides. Each run prints `[CODEX] commands: N ran, M rejected`, and `codev doctor` checks the sandbox on Windows. Verified on a Windows machine: under the default the reviewer reads files and a write is refused.

## Breaking changes

None.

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
