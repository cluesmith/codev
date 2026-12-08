#!/usr/bin/env node
// Experiment 2122, the owner's trial: deliver four sample afx messages to the trial Tower's
// architect (port 14321 only), through Tower's real send route (mailbox, render gate,
// per-terminal lock), as builders' messages arrive in real use. The senders and their news are
// invented. Each message ends "No reply needed", but the architect may still answer or act.
//
//   node <worktree>/codev/experiments/2122-chat-wrapper/trial/send-sample-mail.mjs
import fs from 'node:fs';
import path from 'node:path';

const PORT = 14321;
const RUN = fs.realpathSync(`/tmp/c2122-${PORT}`);
if (!fs.readFileSync(path.join(RUN, '.owner'), 'utf8').startsWith(`experiment-2122 scratch tower, port ${PORT}`)) {
  throw new Error(`${RUN} is not the trial Tower's folder`);
}
const { ws } = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();

const MESSAGES = [
  {
    from: 'builder-spir-7',
    message: [
      'PR #4101 ready for review.',
      'Phase 3 of 3 committed: the export panel, its tests and the docs page.',
      'Checks are green on the head commit. The review file lists two flaky tests under Flaky Tests:',
      'export-panel.e2e (a timing assertion on a slow runner) and csv-writer (locale-dependent dates).',
      'Both pass on rerun and both predate this change.',
      'No reply needed.',
    ].join('\n'),
  },
  {
    from: 'builder-bugfix-12',
    message: [
      'Project 12: pr gate ready for approval.',
      'Problem: the date picker dropped the time zone on save, so an event set for 09:00 in Lisbon',
      'showed as 10:00 for a viewer in Berlin.',
      'Root cause: the form serialised local time without an offset.',
      'Fix: send ISO strings with the offset; the server already parses them.',
      'Testing: two new unit tests and one browser check at phone width.',
      'No reply needed.',
    ].join('\n'),
  },
  {
    from: 'builder-air-3',
    message: [
      'Blocked on the import job: it fails part-way through a large upload.',
      'Options I see: batch the rows in pages, or ask the provider for a higher limit.',
      'I will wait for your word before choosing.',
      'No reply needed for now.',
    ].join('\n'),
  },
  {
    from: 'builder-spir-9',
    message: [
      'Spec 9: spec-approval ready.',
      'The spec covers offline drafts for the notes view: what is kept on the device, for how long,',
      'and what happens when two devices edit the same note while offline (the later save wins,',
      'and the earlier one is kept as a recoverable version for 30 days).',
      'Two open questions are listed at the end for the owner: whether drafts sync across',
      'accounts on a shared device, and whether attachments count towards the offline quota.',
      'No reply needed.',
    ].join('\n'),
  },
];

for (const m of MESSAGES) {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'codev-tower-key': KEY },
    body: JSON.stringify({ to: 'architect', message: m.message, from: m.from, workspace: ws }),
  });
  const reply = await res.json().catch(() => ({}));
  const verdict = reply.delivered ? 'delivered' : reply.ok ? `held${reply.reason ? ` (${reply.reason})` : ''}: delivers when the prompt is clear` : `refused (${res.status})`;
  console.log(`${m.from}: ${verdict}`);
  await new Promise((r) => setTimeout(r, 3000));
}
