/**
 * #2037: `codev doctor`'s Windows check that the codex lane's sandbox can read the workspace. The
 * section only runs when the platform seam is `win32`; the read itself is pinned in
 * consult/__tests__/bugfix-2037-codex-sandbox-read.test.ts, so this pins the report.
 */

import { describe, it, expect } from 'vitest';
import { describeCodexSandboxCheck } from '../commands/doctor.js';

const byHand = 'node codex.js sandbox -P :read-only -- cmd /c type README.md';

describe('describeCodexSandboxCheck', () => {
  it('passes when the read works, naming the selection', () => {
    expect(describeCodexSandboxCheck({ kind: 'default', mode: 'unelevated' }, { ok: true, file: 'README.md' }, byHand))
      .toEqual({ status: 'ok', version: 'sandbox mechanism reads under windows sandbox unelevated (codev default) (not a check of a codex review)' });
  });

  it('warns with the setting and the command to run when the read is refused', () => {
    const result = describeCodexSandboxCheck(
      { kind: 'user', source: 'C:\\u\\.codex\\config.toml' },
      { ok: false, kind: 'denied', file: 'README.md', detail: '"rejected: blocked by policy"' },
      byHand,
    );
    expect(result.status).toBe('warn');
    expect(result.version).toBe('sandbox mechanism refused a read under windows sandbox from your Codex config: "rejected: blocked by policy"');
    expect(result.note).toContain('Your Codex config (C:\\u\\.codex\\config.toml) selects the Windows sandbox');
    expect(result.note).toContain(`Check with: ${byHand}`);
  });

  it('says the default was already applied when it is refused, with the same words as the lane', () => {
    const result = describeCodexSandboxCheck(
      { kind: 'default', mode: 'unelevated' },
      { ok: false, kind: 'denied', file: 'README.md', detail: '"rejected: blocked by policy"' },
      null,
    );
    expect(result.note).toContain('The lane already selected the Windows sandbox "unelevated" (codev default), and Codex still refused');
    expect(result.note).toContain('issues/2037');
  });

  it('warns without blaming the sandbox when the read could not run', () => {
    const result = describeCodexSandboxCheck(
      { kind: 'default', mode: 'unelevated' },
      { ok: false, kind: 'could-not-run', file: null, detail: 'no file at C:\\ws to read' },
      null,
    );
    expect(result).toEqual({
      status: 'warn',
      version: 'sandboxed read did not run: no file at C:\\ws to read',
      note: 'Codex reviews may not be able to read files.',
    });
  });
});
