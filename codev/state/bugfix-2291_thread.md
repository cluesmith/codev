# bugfix-2291: machine-level settings can come from a project's framework cache

## Investigate

Reproduced under a temporary home with two workspaces, one naming a synced framework source whose
`config.json` sets `tower.quotaCalls`, `shell.machineManager` and more.

Two faults in the same few lines, and the second hides the first in the shipped build:

1. `loadMachineLayers()` (`lib/config.ts`) asks `getFrameworkCacheDir()` (`lib/skeleton.ts`) for "the"
   cache directory. That is one module-level variable, set by whichever workspace resolved a framework
   file last. It serves both the machine's settings and every `loadConfig(workspace)`, so a workspace's
   own config depends on call order too, not only the machine's.
2. The lookup that fills that variable calls `require('node:crypto')`. The package is ESM, so in the
   built code `require` is not defined, the call throws, and a `catch` around the whole lookup turns
   that into "no cache". Vitest supplies a `require`, so tests never saw it. In every shipped build
   since Spec 618, `afx`, `porch`, `consult` and Tower have therefore ignored `codev sync`'s cache
   altogether: files and config. Only `codev team …` set the directory explicitly.

So nobody was bitten by (1) in a release, but only because (2) broke the feature. Fixing either alone
is wrong: (2) alone would make the leak real.

Who read machine settings through the cache layer: the Machine Manager's start (command, harness,
enabled), the mailbox's harness lookup for it, machine shells, `tower.quotaCalls`, `tower.reportTime`,
`machineManager.workspacesDir`, the retired-name checks (Tower's start and `codev doctor`). Six more
machine-wide reads go through `loadConfig(homedir())`: mailbox retention and escalation, peer limits
(three places) and peer record retention. None relied on the cache: every one is documented as
`~/.codev/config.json`, and in a shipped build the cache never reached them.

The broken lookup dates from Spec 618's review follow-up (March 2026), first released in 3.0.0-rc.7, so
every 3.x release and 4.0.0 has it. The architect's word on the report: carry on, both faults in one PR.

## Fix

- `getFrameworkCacheDir(workspace)` answers for the workspace asked about, from that workspace's own
  files, every time. The shared variable, its setter and `codev team`'s explicit wiring are gone. It
  reads `framework` from the same files `codev sync` does (home, project, local); before, the lookup
  read only the project's, so a source named in either other file was synced and then never used.
- Machine settings: the defaults and `~/.codev/config.json`, nothing else. The six
  `loadConfig(homedir())` reads now use `loadMachineLayers()`. Not `loadMachineConfig()`: that one also
  refuses a bad `tower.*` value, and the mailbox's fallback on any refusal is 30 days' retention, so a
  typo elsewhere in the file could have pruned mail someone had set to keep longer.
- A framework's `config.json` cannot say which framework or ref the workspace uses; its `framework`
  section is dropped. Otherwise `codev sync` and the lookup could disagree about the ref.

Why the tests never saw it: Vitest supplies `require`, and the tests that covered the cache set the
directory by hand through the setter. Now a CLI test syncs a framework with the built `codev` and reads
it back in plain node, and a unit test refuses any bare `require` in the package's source. That scan
found one more, `checkDatabaseAvailability` in `db/errors.ts` (the same shape, no callers); fixed.

Trial Tower (temporary home, own port, stub Machine Manager): the workspace naming the framework
started its architect on the framework's command, the other on its own, and the machine's message
limits and Machine Manager stayed as they were, though the framework's config set both.

## Review

PR #2301. Codex and Claude both approve, no blocking findings. Taken from Claude's notes: the bare
`require` scan covers every ES module package in the repo, and the `codev sync` docs say how a project
opts out of a framework named in `~/.codev/config.json`. Left: the lookup is not remembered, so it reads
up to three small files each time. That is the point of the fix; if it ever shows in a profile, pass the
answer down rather than bring back a shared variable.

## Gate

The owner approved the `pr` gate on 14 December, relayed by the architect. Every check was green on
`ac6188146`, the last commit that changes code, with the dashboard browser suite among them; what follows
it is porch's records and this log. Still to do at the merge: read main's checks on the merge commit.
