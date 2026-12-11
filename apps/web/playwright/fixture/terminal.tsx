/**
 * The dashboard's real Terminal component against a PTY stand-in (`fake-pty-socket.ts`): a fake
 * WebSocket that records every data frame and echoes it like a line editor. Tests read `window.__pty`,
 * and write terminal output, such as a TUI's queries, with `window.__ptyWrite`.
 *
 * Issue #2119 additions:
 * - `?replay=complete`: after its replay (the prompt) the socket sends the `replay-complete` control
 *   frame, as a current Tower does; without it, it behaves like an older Tower that never sends one.
 * - `window.__ptyDrop(ms)`: close the socket as a connection reset does, and refuse reconnects for `ms`.
 * - `__pty.delivered` and `__pty.writes`: when each data frame reached the Terminal, and when the
 *   Terminal wrote into xterm.
 *
 * Issue #2123 additions:
 * - Each connection's replay is the screen so far, the prompt and the line typed (as Tower's snapshot
 *   of a session with no newline yet), not the prompt alone.
 * - `window.__term`: the xterm instance, so a test can read its rows.
 */
import { createRoot } from 'react-dom/client';
import { AgentPane } from '../../src/components/AgentPane.js';
import { Terminal } from '../../src/components/Terminal.js';
import { useConversationSetting } from '../../src/conversation/useConversationSetting.js';
import { installFakePty, ptyDrop, ptyRecord, ptyWrite } from './fake-pty-socket.js';
// The dashboard's styles (its variables and terminal.css), so a screenshot shows the pane's
// notes and toolbar as the dashboard draws them (Issue #2149).
import '../../src/index.css';

/**
 * Spec 2136: the Playwright project `terminal-in-agent-pane` (playwright.config.ts) runs these suites,
 * unchanged, with the Terminal as the dashboard now draws a Claude Code agent's tab: inside AgentPane,
 * the setting read from the stub Tower, which holds it off. The key is in the context's storage.
 */
const TERMINAL_IN_KEY = 'codev.fixture.terminalIn';
const inAgentPane = window.localStorage.getItem(TERMINAL_IN_KEY) === 'agent-pane';

const PATH = '/ws/terminal/fixture';
installFakePty({ replayComplete: new URLSearchParams(window.location.search).get('replay') === 'complete', writesTo: PATH });

Object.assign(window as unknown as Record<string, unknown>, {
  __pty: ptyRecord(PATH),
  __ptyWrite: (text: string) => ptyWrite(PATH, text),
  __ptyDrop: (ms: number) => ptyDrop(PATH, ms),
});

function TerminalInAgentPane() {
  const setting = useConversationSetting();
  return <AgentPane tabId="fixture" terminalId="fixture" harness="claude" pane="right" active setting={setting} wsPath={PATH} />;
}

createRoot(document.getElementById('root')!).render(inAgentPane ? <TerminalInAgentPane /> : <Terminal wsPath={PATH} />);
document.body.dataset.terminalIn = inAgentPane ? 'agent-pane' : 'bare';
