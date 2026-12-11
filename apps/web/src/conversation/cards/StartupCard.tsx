/**
 * The start-up card (Spec 2136, R3.9, R10.3): the session has no record yet (Claude Code at a trust or
 * sign-in screen, or not started), so there is nothing to draw; what Claude Code asks as it starts is
 * answered in the terminal.
 */

import { OpenTerminalButton } from '../OpenTerminal.js';

export const STARTUP_TEXT =
  'No conversation yet. If Claude Code is asking something as it starts (trusting this folder, signing in), answer it in the terminal.';

export function StartupCard() {
  return (
    <article className="cv-item cv-look-quiet cv-card" aria-label="No conversation yet" data-kind="startup" data-item-id="startup">
      <p className="cv-card-text">{STARTUP_TEXT}</p>
      <OpenTerminalButton />
    </article>
  );
}
