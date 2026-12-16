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

- **The account's coordinator, asked once at connect** (Spec 2125). When your Codev Cloud account names one of your Towers its coordinator, `afx tower connect` on another machine asks whether that coordinator may message every architect there and read it. A yes turns remote messaging on and adds the grants, with no `afx peer on` or `afx peer grant` to follow; Enter is a no. The grant follows the role, not a Tower name: it moves with the role to another Tower or a replaced machine, and is bound to the registration you said yes under, so a re-registered machine is asked again. Run off a terminal, connect never assumes: `--allow-coordinator` (with `--a-human-explicitly-approved-this`) or `--deny-coordinator` answers it, and without either connect grants nothing and exits non-zero. The question is a person's: agents are told never to answer it or pass either option. Against a Codev Cloud that does not name a coordinator, connect asks nothing and no reminder shows.
- **The coordinator question on the Attention tab** (Spec 2388). Until a person answers it on this Tower, the Attention tab of Tower's page asks it first, above everything else: may your account's coordinator message every architect here and read this Tower? Allow asks you to confirm, naming what it turns on; Deny records the no. It works the same on the Tower's page through Codev Cloud. A Deny is undone with `afx peer coordinator allow`.
- **Reading another of your Towers with `afx`.** `afx machine --tower <tower>` prints another Tower's machine report as `afx machine` prints this one's, and the new `afx machine agents` and `afx machine decisions` read any of your Towers' agents (builders waiting at a gate first) and open decisions, locally or with `--tower`. Reads travel over the same vouched route as messages and carry a fixed set of fields: never terminal contents, transcripts, message bodies, or file contents beyond a decision's question and ruling. Long reads arrive in pages and are joined.
- **Grants with capabilities.** `afx peer grant` gains `--read` (machine and agents), `--read-decisions` (decisions), `--architects` (every architect on the Tower) and `--coordinator` (the role instead of a Tower); `afx peer revoke` takes the same, and `--read` alone removes only that capability. `afx peer coordinator` shows who holds the role and what it may do here, `afx peer coordinator allow` asks the connect question again, and `afx peer coordinator deny` removes its grants. `afx peer show` says what you may read there, and `afx peer log` records every read, in and out, with its size and never its content.
- **Upgrading a connected machine.** Nothing turns itself on. A Tower connected before this release accepts nothing new from the coordinator, and shows a reminder (`afx tower status`, `afx peer list`, `afx peer coordinator`, `codev doctor`, the Peers panel) until a person answers, on the Attention tab of that Tower's page (also through Codev Cloud) or with `afx peer coordinator allow`. Existing grants keep their meaning. Restart Tower after upgrading so the new routes are there: until then the new commands say the running Tower is older than the CLI.

## Polish

<!-- Small vscode items as bullets:
       - **<Headline>** (#<issue>, PR #<pr>). <One short paragraph of context.>
     Move out to its own ## section if the entry grows past ~3 sentences. -->

## Other fixes (dashboard, porch, infrastructure)

<!-- Non-vscode work that ships in the npm release. Same bullet shape as Polish. -->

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
