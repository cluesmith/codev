/**
 * Spec 2041: the screens the stub Machine Manager harness (`machine-manager-stub.mjs`) can draw, for
 * the readiness tests. Each clears the screen and draws at the top, so it reads the same at any
 * terminal size. Classified with claude's screen profile (the stub runs under a command named
 * `claude`, `claudeNamedStub`):
 *
 * - `trust`: a folder-trust dialog, with no composer: `no-composer-marker`, not ready. Its wording
 *   is not Claude Code's, so the first-run recognizer (Spec 2104 F1) does not name it: it stands
 *   for a screen nothing recognizes, read not ready only past the grace period;
 * - `ready`: an empty composer between two rules, its placeholder dim: clean, ready;
 * - `unreadable`: a composer marker with no rule or status line beneath it: `no-region-end`,
 *   which the classifier cannot read;
 * - `folder-trust`, `onboarding` and `sign-in` (Spec 2104 F1): Claude Code's folder-trust
 *   question, onboarding (theme) screen and sign-in screen, in the wording of their recordings
 *   (`fixtures/first-run/`), so they read not ready at once, naming the screen.
 *
 * `spec-2041-readiness.test.ts` pins each verdict; `spec-2104-first-run-screens.test.ts` pins the
 * screen each of the last three names.
 */

const RULE = '─'.repeat(40);
const CLEAR = '\x1b[2J\x1b[H';

export const STUB_SCREENS = {
  trust: `${CLEAR}Quick safety check: is this a folder you trust?\r\n\r\n  1. Yes, I trust this folder\r\n  2. No, exit\r\n`,
  ready: `${CLEAR}${RULE}\r\n❯ \x1b[2mTry "hello"\x1b[22m\r\n${RULE}\r\n`,
  unreadable: `${CLEAR}› Ask anything\r\n\r\n  a status line no profile knows\r\n`,
  'folder-trust': `${CLEAR}${RULE}\r\n Accessing workspace:\r\n\r\n /tmp/stub/site-manager\r\n\r\n`
    + ' Quick safety check: Is this a project you created or one you trust?\r\n\r\n'
    + ' ❯ Yes, I trust this folder\r\n   No, exit\r\n\r\n Enter to confirm · Esc to cancel\r\n',
  onboarding: `${CLEAR} Let's get started.\r\n\r\n Choose the text style that looks best with your terminal\r\n`
    + ' To change this later, run /theme\r\n\r\n ❯ ✔ Auto (match terminal)\r\n   Dark mode\r\n   Light mode\r\n\r\n'
    + ' Syntax theme: Monokai Extended (ctrl+t to disable)\r\n',
  'sign-in': `${CLEAR}  Login\r\n\r\n  Select login method:\r\n\r\n  ❯ 1. Claude account with subscription · Individual, Team, or Enterprise\r\n`
    + '    2. Anthropic Console account · API usage billing\r\n'
    + '    3. 3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI\r\n\r\n  Esc to cancel\r\n',
};
