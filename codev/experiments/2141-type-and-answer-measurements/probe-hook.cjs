// Spec 2141 measurement: notes which of Claude Code's hooks ran, for which tool, in which permission
// mode (never the tool's input), one JSON line each in <workspace>/.hook-log. It prints nothing, so it
// decides nothing, unless <workspace>/.hook-answer names this PermissionRequest's tool: then it waits
// that file's `holdMs` and prints its decision.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ws = process.env.CLAUDE_PROJECT_DIR;
const note = (line) => fs.appendFileSync(path.join(ws, '.hook-log'), `${JSON.stringify({ at: Date.now(), ...line })}\n`);
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => { input += data; });
process.stdin.on('end', () => {
  const event = JSON.parse(input);
  note({
    hook: event.hook_event_name,
    tool: event.tool_name,
    notification: event.notification_type,
    mode: event.permission_mode,
    suggestions: Array.isArray(event.permission_suggestions) ? event.permission_suggestions.length : null,
    fields: Object.keys(event).sort(),
  });
  const file = path.join(ws, '.hook-answer');
  if (event.hook_event_name !== 'PermissionRequest' || !fs.existsSync(file)) return;
  const answer = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (answer.tool !== event.tool_name) return;
  setTimeout(() => {
    const decision = answer.deny !== undefined
      ? { behavior: 'deny', message: answer.deny }
      : { behavior: 'allow', updatedInput: { ...event.tool_input, answers: Object.fromEntries(event.tool_input.questions.map((q) => [q.question, answer.label])) } };
    note({ hook: 'answered', tool: event.tool_name });
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
  }, answer.holdMs);
});
