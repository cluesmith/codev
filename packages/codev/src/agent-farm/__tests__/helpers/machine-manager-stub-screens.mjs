/**
 * Spec 2041: the screens the stub Machine Manager harness (`machine-manager-stub.mjs`) can draw, for
 * the readiness tests. Each clears the screen and draws at the top, so it reads the same at any
 * terminal size. Classified with claude's screen profile (the stub runs under a command named
 * `claude`, `claudeNamedStub`):
 *
 * - `trust`: a folder-trust dialog, with no composer: `no-composer-marker`, not ready;
 * - `ready`: an empty composer between two rules, its placeholder dim: clean, ready;
 * - `unreadable`: a composer marker with no rule or status line beneath it: `no-region-end`,
 *   which the classifier cannot read.
 *
 * `spec-2041-readiness.test.ts` pins each verdict.
 */

const RULE = '─'.repeat(40);
const CLEAR = '\x1b[2J\x1b[H';

export const STUB_SCREENS = {
  trust: `${CLEAR}Quick safety check: is this a folder you trust?\r\n\r\n  1. Yes, I trust this folder\r\n  2. No, exit\r\n`,
  ready: `${CLEAR}${RULE}\r\n❯ \x1b[2mTry "hello"\x1b[22m\r\n${RULE}\r\n`,
  unreadable: `${CLEAR}› Ask anything\r\n\r\n  a status line no profile knows\r\n`,
};
