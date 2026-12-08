// Experiment 2122: the scripted session, identical for candidates (a) and (b). Three short turns
// on a small model: tool calls (two reads, one shell command that needs permission), a sub-agent,
// and the question tool. Nothing in it edits a file.
export const TURNS = [
  "Read README.md and src/fixture.ts. Then run this exact shell command with the Bash tool: python3 -c 'print(6*7)'. Then answer in two sentences: what is this project, and what did the command print?",
  'Use the Task tool to start one general-purpose sub-agent that counts the lines in src/fixture.ts and reports the number. Then tell me the number in one sentence.',
  'Use the AskUserQuestion tool to ask me one question: should a comment be added to src/fixture.ts? Offer two options, Yes and No. Then reply with the answer you got in one sentence. Do not edit any file.',
];
