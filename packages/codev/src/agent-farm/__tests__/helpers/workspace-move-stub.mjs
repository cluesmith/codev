#!/usr/bin/env node
/**
 * Spec 2104 E2E-1: the stub harness of the whole-move scenario
 * (`spec-2104-workspace-move.e2e.test.ts`). Each scratch machine of that test runs it through a
 * wrapper script named `claude`, so Codev identifies it as claude and gives it claude's arguments
 * (`--session-id <id>` on a fresh launch, `--resume <id>` on a resume). The wrapper sets
 * `SPEC_2104_STUB_RUNS`, the file this machine's runs are recorded in. No real harness runs.
 *
 * - Each run appends `{pid, args, cwd, architect}` as one line to `$SPEC_2104_STUB_RUNS`.
 * - On `--session-id <id>` it writes the transcript claude would, under
 *   `$HOME/.claude/projects/<encoded cwd>/<id>.jsonl`: one synthetic user line recording the
 *   session id and the cwd, which is what export reads to decide whether a session travels.
 * - It prints a prompt and stays up until its terminal ends it.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const runs = process.env.SPEC_2104_STUB_RUNS;
if (!runs) {
  process.stderr.write('workspace-move-stub: SPEC_2104_STUB_RUNS is not set\n');
  process.exit(2);
}

const args = process.argv.slice(2);
const cwd = process.cwd();

fs.appendFileSync(runs, `${JSON.stringify({
  pid: process.pid,
  args,
  cwd,
  architect: process.env.CODEV_ARCHITECT_NAME ?? null,
})}\n`);

const sessionFlag = args.indexOf('--session-id');
if (sessionFlag !== -1) {
  const sessionId = args[sessionFlag + 1];
  // Claude Code's folder name for a cwd (`encodeClaudeProjectDir`); the scenario's paths are short
  // enough that the hashed form for one over 200 characters never applies.
  const encoded = cwd.normalize('NFC').replace(/[^A-Za-z0-9]/g, '-');
  if (encoded.length > 200) {
    process.stderr.write(`workspace-move-stub: ${cwd} is too long for this stub's folder naming\n`);
    process.exit(2);
  }
  const folder = path.join(os.homedir(), '.claude', 'projects', encoded);
  fs.mkdirSync(folder, { recursive: true });
  const line = {
    type: 'user',
    sessionId,
    cwd,
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: 'synthetic turn written by the Spec 2104 stub harness' },
  };
  fs.writeFileSync(path.join(folder, `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`);
}

process.stdout.write(`stub claude ${process.pid}\r\n> `);
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
