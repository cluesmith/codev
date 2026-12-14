/**
 * Parent directory for test socket dirs.
 *
 * POSIX uses a short root, not macOS's per-user temp directory, whose paths are
 * too long for Unix sockets: sun_path max is about 104 bytes. In a vitest run that
 * root is the run's own temp folder, which is removed with the run (#2293): keep a
 * socket dir's prefix to 18 characters, so `<root>/<prefix>XXXXXX/shellper-<uuid>.sock`
 * fits. Playwright's suites resolve /tmp to /private/tmp, which leaves no room for
 * it: they keep /tmp and their own run folder and teardown.
 * Windows uses os.tmpdir(): its sockets are named pipes, with no path-length
 * limit tied to the directory.
 */

import { tmpdir } from 'node:os';

export function socketTempRoot(): string {
  if (process.platform === 'win32') {
    return tmpdir();
  }
  // POSIX: short root for Unix-socket paths (sun_path limit).
  return process.env.VITEST ? tmpdir() : '/tmp';
}
