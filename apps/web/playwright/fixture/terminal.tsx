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
 */
import { createRoot } from 'react-dom/client';
import { Terminal } from '../../src/components/Terminal.js';
import { installFakePty, ptyDrop, ptyRecord, ptyWrite } from './fake-pty-socket.js';

const PATH = '/ws/terminal/fixture';
installFakePty({ replayComplete: new URLSearchParams(window.location.search).get('replay') === 'complete', writesTo: PATH });

Object.assign(window as unknown as Record<string, unknown>, {
  __pty: ptyRecord(PATH),
  __ptyWrite: (text: string) => ptyWrite(PATH, text),
  __ptyDrop: (ms: number) => ptyDrop(PATH, ms),
});

createRoot(document.getElementById('root')!).render(<Terminal wsPath={PATH} />);
