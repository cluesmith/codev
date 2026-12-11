// The decisions file a workspace starts from (Issue #1840). `afx attention init` writes
// it; section 4 of resources/decision-protocol.md shows it, and a test pins the two equal.

export const DECISIONS_FILE_TEMPLATE = `# Attention: what waits on the owner — all architects (hub: main)

Rule inline: one word on the line under an item's **Your word:** line, or in the Attention tab.
Newest first. Only main edits this file; architects send items with \`afx send architect:main 'DECISION …'\`.

_Status: 0 open._
_Zone: UTC_

## Open

## Ruled
`;

// The starter word list `afx attention init` writes when none exists (Issue #2071).
// `afx attention lint` flags each entry in an item; the project adds rows as the owner
// flags words.
export const DECISION_WORDS_TEMPLATE = `# Words to keep out of Attention items

\`afx attention lint\` flags each entry below in an item, outside code, link targets and the
owner's own quoted words (\`**You asked\` lines). An entry is a word or phrase, matched on word
boundaries whatever its case, or a regular expression written as \`/…/\` (also matched whatever
its case). Add a row when the owner flags a word.

| Do not write | Write instead |
| --- | --- |
| builder | the coding agent |
| worktree | the work on X |
| gate | the approval |
| /phase \\d+/ | what that phase builds |
`;
