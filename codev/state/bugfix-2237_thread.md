# bugfix-2237 thread — prompt drift, five edits

## Investigate (2026-12-12)

All five old strings reproduced by a repo-wide grep; outside history (specs, plans, reviews,
state threads, versioned fixtures) they sit only where the issue says:

1. `## Quick Start` (4 lines): `codev-skeleton/templates/{CLAUDE,AGENTS}.md` and the
   `codev/templates/` mirrors. Changing a root-doc template means regenerating
   `packages/codev/src/lib/shipped-root-doc-hashes.ts` (`generate-skill-hashes`); the
   `shipped root-doc history` test in `air-1985-update-older-root-docs.test.ts` fails
   otherwise. The `root-doc-templates/` fixtures are tagged releases (v1.1.0, v3.1.5, v3.3.4);
   the current template is not a release, so no new fixture.
2. `(the interim rule; its full form is #2167)`: both roles in both trees, plus the
   assertion in `spec-1229-merge-last-text.test.ts`.
3. `afx send` hot fact: only in `codev/resources/arch-critical.md` (the skeleton's is a
   starter with placeholders, so no mirror). `arch.md` already carries every detail the
   new fact drops, in Core Components › 7. Message Delivery (2b, 2c, 3, 5). One surprise:
   the prescribed pointer says "Agent Farm Internals", but the gate lives under Core
   Components, and Agent Farm Internals says nothing of it. Keeping the issue's text verbatim
   and adding a one-line cross-reference at the top of Agent Farm Internals, so the pointer
   (and the hot map's "inter-agent messaging → Agent Farm Internals" entry) lands somewhere.
4. Integration-review `CRITICAL` line: both trees.
5. Root `CLAUDE.md` / `AGENTS.md` consultation sentence: line 147 of both, twins identical.

Scope: a few dozen lines of prose, one regenerated hash list, two test updates. BUGFIX fits.
