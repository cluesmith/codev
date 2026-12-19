/**
 * Lines and keys on a terminal's own connection (Spec 2141; R8.6, R8.9, R13.7, detail 6; SC2.17's Tower
 * half, SC2.25): the handler hands `line-hello`, `line` and `key` to the connection's line channel,
 * before the `try` whose `catch` types an undecodable frame into the terminal; they never reach the
 * keyboard input path, so never the size holder.
 *
 * Spec 2245: a connection's scope is the route it came by. The root route is the machine's: its lines
 * go only to the Machine Manager. A workspace's route takes lines only for a workspace's agent. Proved
 * with the real `inputProfileOfTerminal` over stubbed terminal tables, and through the upgrade routes.
 *
 * Spec 2414: the agent's harness gives the input profile the line path reads and writes by: Claude Code's
 * for a Claude Code agent or Machine Manager, Codex's for a Codex architect or builder, and none for a
 * Codex Machine Manager or a shell.
 */

import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SizeHolder } from '../../../terminal/size-holder.js';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { setMachineManagerPresence } from '../machine-manager-presence.js';
import type { WorkspaceTerminals } from '../tower-types.js';
import { handleTerminalWebSocket, setupUpgradeHandler } from '../tower-websocket.js';
import { CLAUDE_INPUT, CODEX_INPUT, type InputProfile } from '../conversation/input/profiles.js';

const { inputProfileOfTerminal, interruptWritten, deliverLine, pressKey, watchHandBack, sessionsById, workspaceTerminals } = vi.hoisted(() => ({
  // Claude Code's profile by default, set in each `beforeEach` (an import is not yet bound here).
  inputProfileOfTerminal: vi.fn((_terminalId: string, _scope?: { kind: 'workspace' | 'machine' }): InputProfile | null => null),
  interruptWritten: vi.fn((_terminalId: string): void => undefined),
  deliverLine: vi.fn(async (): Promise<string> => 'written'),
  pressKey: vi.fn(async (): Promise<{ status: string }> => ({ status: 'written' })),
  watchHandBack: vi.fn(async (): Promise<unknown> => null),
  /** The terminal table, for the upgrade routes and the real `inputProfileOfTerminal` (Spec 2245). */
  sessionsById: new Map<string, unknown>(),
  workspaceTerminals: new Map<string, unknown>(),
}));

vi.mock('../tower-terminals.js', () => ({
  getTerminalManager: () => ({ getSession: (id: string) => sessionsById.get(id) }),
  getWorkspaceTerminals: () => workspaceTerminals,
  isStartupReconcileSettled: () => true,
  whenStartupReconcileSettled: () => Promise.resolve(),
  logTerminal: vi.fn(),
}));
vi.mock('../tower-utils.js', () => ({ normalizeWorkspacePath: (p: string) => p }));
vi.mock('../conversation/tower.js', () => ({ inputProfileOfTerminal, interruptWritten }));
vi.mock('../conversation/input/deliver-line.js', async (importActual) => ({
  ...await importActual<typeof import('../conversation/input/deliver-line.js')>(),
  deliverLine,
}));
vi.mock('../conversation/input/keys.js', () => ({ pressKey, watchHandBack }));
// The upgrade routes' key check is not under test here.
vi.mock('../../utils/server-utils.js', async (importActual) => ({
  ...(await importActual<typeof import('../../utils/server-utils.js')>()),
  decideWebSocketAuthorization: () => ({ allowed: true, via: 'subprotocol' }),
}));

function makeWs(): any {
  const ws = new EventEmitter() as any;
  ws.readyState = 1;
  ws.OPEN = 1;
  ws.send = vi.fn();
  return ws;
}

function makeSession(): any {
  const session: any = {
    id: 'term-7',
    attach: vi.fn(() => []),
    attachResume: vi.fn(() => []),
    detach: vi.fn(),
    write: vi.fn(),
    handleUserInput: vi.fn(),
    ringBuffer: { currentSeq: 0 },
    screenBufferType: null,
    bytesWritten: 0,
    replaySnapshot: vi.fn(async () => ({ ok: false, reason: 'no-mirror' })),
    cols: 80,
    rows: 24,
    requestRedraw: vi.fn(async () => 'drew'),
    screenRebuilt: false,
    pendingSize: null,
  };
  session.resize = vi.fn((cols: number, rows: number) => {
    session.cols = cols;
    session.rows = rows;
    return true;
  });
  Object.defineProperty(session, 'settledSize', { get: () => ({ cols: session.cols, rows: session.rows }) });
  session.sizes = new SizeHolder(session, { log: () => {} });
  return session;
}

const control = (msg: unknown): Buffer => Buffer.concat([Buffer.from([0x00]), Buffer.from(JSON.stringify(msg), 'utf8')]);
const data = (text: string): Buffer => Buffer.concat([Buffer.from([0x01]), Buffer.from(text, 'utf8')]);

/** Control frames sent on `ws`, decoded, in order. */
function controlFrames(ws: any): Array<{ type: string; payload: any }> {
  return ws.send.mock.calls
    .map((call: unknown[]) => call[0] as Buffer)
    .filter((buf: Buffer) => buf[0] === 0x00)
    .map((buf: Buffer) => JSON.parse(buf.subarray(1).toString('utf8')));
}

const lineResults = (ws: any): unknown[] => controlFrames(ws).filter(f => f.type === 'line-result').map(f => f.payload);
const keyResults = (ws: any): unknown[] => controlFrames(ws).filter(f => f.type === 'key-result').map(f => f.payload);

async function open(session: any): Promise<any> {
  const ws = makeWs();
  await handleTerminalWebSocket(ws, session, { headers: {}, url: '/?kind=dashboard' } as http.IncomingMessage);
  return ws;
}

/** Let the channel's queued answers go out. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe('lines on the terminal\'s connection (Spec 2141)', () => {
  beforeEach(() => {
    inputProfileOfTerminal.mockReset().mockReturnValue(CLAUDE_INPUT);
    interruptWritten.mockReset();
    deliverLine.mockReset().mockResolvedValue('written');
    pressKey.mockReset().mockResolvedValue({ status: 'written' });
    watchHandBack.mockReset().mockResolvedValue(null);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers line-hello with input-ready before the pong of the ping after it (R8.9)', async () => {
    const ws = await open(makeSession());
    ws.send.mockClear();
    ws.emit('message', control({ type: 'line-hello', payload: {} }));
    ws.emit('message', control({ type: 'ping', payload: {} }));
    expect(controlFrames(ws).map(f => f.type)).toEqual(['input-ready', 'pong']);
  });

  it('delivers a line to a Claude Code terminal and answers it; it is never typed as input', async () => {
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', control({ type: 'line', payload: { id: 1, text: 'hello there' } }));
    await flush();
    // A connection opened with no scope is a workspace's, as before Spec 2245.
    expect(inputProfileOfTerminal).toHaveBeenCalledWith('term-7', { kind: 'workspace' });
    expect(deliverLine).toHaveBeenCalledTimes(1);
    // The terminal reaches the line path as itself read with Claude Code's input profile (Spec 2414).
    expect(deliverLine.mock.calls[0]).toMatchObject([{ id: session.id, input: CLAUDE_INPUT }, 'hello there', {}]);
    expect(lineResults(ws)).toEqual([{ id: 1, status: 'written' }]);
    expect(session.handleUserInput).not.toHaveBeenCalled();
    expect(session.write).not.toHaveBeenCalled();
  });

  it('a line to a terminal with no input profile: rejected, nothing delivered, nothing typed (detail 6)', async () => {
    inputProfileOfTerminal.mockReturnValue(null);
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', control({ type: 'line', payload: { id: 1, text: 'hello' } }));
    await flush();
    expect(lineResults(ws)).toEqual([{ id: 1, status: 'rejected' }]);
    expect(deliverLine).not.toHaveBeenCalled();
    expect(session.handleUserInput).not.toHaveBeenCalled();
  });

  it.each([
    ['no payload', { type: 'line' }],
    ['a null payload', { type: 'line', payload: null }],
    ['an id that is not a number', { type: 'line', payload: { id: 'one', text: 'hello' } }],
    ['text that is not a string', { type: 'line', payload: { id: 2, text: { nested: true } } }],
  ])('a malformed line (%s) is rejected and types nothing', async (_why, msg) => {
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', control(msg));
    await flush();
    expect(lineResults(ws)).toHaveLength(1);
    expect(lineResults(ws)[0]).toMatchObject({ status: 'rejected' });
    expect(deliverLine).not.toHaveBeenCalled();
    expect(session.handleUserInput).not.toHaveBeenCalled();
    expect(session.write).not.toHaveBeenCalled();
  });

  it.each([
    ['before its first byte', false, 'rejected'],
    ['after its first byte', true, 'dropped'],
  ])('a delivery that throws %s: answered once, nothing typed, no unhandled rejection', async (_when, wrote, status) => {
    deliverLine.mockImplementation((async (_session: unknown, _text: string, options: { progress: { wrote: boolean } }) => {
      options.progress.wrote = wrote;
      throw new Error('fault in the delivery');
    }) as never);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const session = makeSession();
      const ws = await open(session);
      ws.emit('message', control({ type: 'line', payload: { id: 3, text: '{"type":"line"}' } }));
      await flush();
      await new Promise(resolve => setImmediate(resolve));
      expect(lineResults(ws)).toEqual([{ id: 3, status }]);
      expect(session.handleUserInput).not.toHaveBeenCalled();
      expect(session.write).not.toHaveBeenCalled();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a line, written or refused, takes no size and changes nothing the size holder reports (Spec 2202)', async () => {
    const session = makeSession();
    const holder = await open(session);
    const phone = await open(session);
    holder.emit('message', control({ type: 'resize', payload: { cols: 177, rows: 60 } }));
    phone.emit('message', control({ type: 'resize', payload: { cols: 40, rows: 30 } }));
    const before = session.sizes.viewersReport();
    const input = vi.spyOn(session.sizes, 'input');
    phone.emit('message', control({ type: 'line-hello', payload: {} }));
    phone.emit('message', control({ type: 'line', payload: { id: 1, text: 'from the phone' } }));
    inputProfileOfTerminal.mockReturnValue(null);
    phone.emit('message', control({ type: 'line', payload: { id: 2, text: 'refused' } }));
    await flush();
    expect(lineResults(phone)).toEqual([
      { id: 1, status: 'written' },
      { id: 2, status: 'rejected' },
    ]);
    expect(input).not.toHaveBeenCalled();
    expect(session.sizes.viewersReport()).toEqual(before);
    expect([session.cols, session.rows]).toEqual([177, 60]);
  });

  it('a key (Stop) to a Claude Code terminal is pressed and answered; never typed, never the size holder\'s (SC2.17)', async () => {
    const session = makeSession();
    const holder = await open(session);
    const phone = await open(session);
    holder.emit('message', control({ type: 'resize', payload: { cols: 177, rows: 60 } }));
    const before = session.sizes.viewersReport();
    const input = vi.spyOn(session.sizes, 'input');
    phone.emit('message', control({ type: 'key', payload: { id: 1, key: 'escape' } }));
    phone.emit('message', control({ type: 'key', payload: { id: 2, key: 'clear-composer' } }));
    await flush();
    expect(pressKey.mock.calls.map(call => (call as unknown[])[1])).toEqual(['escape', 'clear-composer']);
    expect(keyResults(phone)).toEqual([{ id: 1, status: 'written' }, { id: 2, status: 'written' }]);
    expect(watchHandBack).toHaveBeenCalledTimes(1);
    expect(session.handleUserInput).not.toHaveBeenCalled();
    expect(session.write).not.toHaveBeenCalled();
    expect(input).not.toHaveBeenCalled();
    expect(session.sizes.viewersReport()).toEqual(before);
    expect([session.cols, session.rows]).toEqual([177, 60]);
  });

  it('a key to a terminal with no input profile: rejected, nothing pressed (detail 6)', async () => {
    inputProfileOfTerminal.mockReturnValue(null);
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', control({ type: 'key', payload: { id: 1, key: 'escape' } }));
    await flush();
    expect(keyResults(ws)).toEqual([{ id: 1, status: 'rejected' }]);
    expect(pressKey).not.toHaveBeenCalled();
  });

  it('the connection closing ends a Stop\'s watch', async () => {
    let stopped: (() => boolean) | undefined;
    watchHandBack.mockImplementation((async (_session: unknown, _last: unknown, options: { stopped: () => boolean }) => {
      stopped = options.stopped;
      return null;
    }) as never);
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', control({ type: 'key', payload: { id: 1, key: 'escape' } }));
    await flush();
    expect(stopped?.()).toBe(false);
    ws.emit('close');
    expect(stopped?.()).toBe(true);
  });

  it('a Stop written arms the interrupt watch for this terminal; Clear it does not (R7.5)', async () => {
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', control({ type: 'key', payload: { id: 1, key: 'escape' } }));
    ws.emit('message', control({ type: 'key', payload: { id: 2, key: 'clear-composer' } }));
    await flush();
    expect(interruptWritten.mock.calls).toEqual([['term-7']]);
  });

  it('a lone Esc or Ctrl+C from a window is typed, then arms the interrupt watch; other keys only typed (R7.5)', async () => {
    const session = makeSession();
    session.handleUserInput.mockImplementation(() => expect(interruptWritten).not.toHaveBeenCalled());
    const ws = await open(session);
    ws.emit('message', data('\x1b'));
    expect(session.handleUserInput).toHaveBeenLastCalledWith('\x1b');
    expect(interruptWritten.mock.calls).toEqual([['term-7']]);
    session.handleUserInput.mockImplementation(() => undefined);
    ws.emit('message', data('\x03'));
    expect(interruptWritten).toHaveBeenCalledTimes(2);
    for (const other of ['\x1b[A', '\x1b\x1b', 'q', '\x03\x03', '\r']) ws.emit('message', data(other));
    expect(interruptWritten).toHaveBeenCalledTimes(2);
    expect(session.handleUserInput).toHaveBeenCalledTimes(7);
  });

  it('other frames keep their handling: keys are typed, a ping is answered', async () => {
    const session = makeSession();
    const ws = await open(session);
    ws.emit('message', data('typed'));
    ws.emit('message', control({ type: 'ping', payload: {} }));
    expect(session.handleUserInput).toHaveBeenCalledWith('typed');
    expect(controlFrames(ws).at(-1)).toEqual({ type: 'pong', payload: {} });
  });
});

describe('a connection\'s scope is its route (Spec 2245)', () => {
  const WS = '/test/workspace';

  /** A session double as the terminal table holds it: `makeSession` with an id, a command and a directory. */
  function tableSession(id: string, command: string, cwd: string): any {
    return Object.assign(makeSession(), { id, command, launchArgs: [], cwd });
  }

  /** Send one line on `ws` and answer its result. */
  async function lineResult(ws: any): Promise<unknown> {
    ws.emit('message', control({ type: 'line', payload: { id: 1, text: 'hello' } }));
    await flush();
    return lineResults(ws).at(-1);
  }

  async function openScoped(session: any, scope: { kind: 'workspace' | 'machine' }): Promise<any> {
    const ws = makeWs();
    await handleTerminalWebSocket(ws, session, { headers: {}, url: '/?kind=dashboard' } as http.IncomingMessage, scope);
    return ws;
  }

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import('../conversation/tower.js')>('../conversation/tower.js');
    inputProfileOfTerminal.mockReset().mockImplementation(actual.inputProfileOfTerminal);
    deliverLine.mockReset().mockResolvedValue('written');
    sessionsById.clear();
    workspaceTerminals.clear();
    const entry: WorkspaceTerminals = {
      architects: new Map([['main', 'term-arch']]),
      builders: new Map([['builder-codex', 'term-codex']]),
      shells: new Map([['shell-1', 'term-shell']]),
      fileTabs: new Map(),
    };
    workspaceTerminals.set(WS, entry);
    sessionsById.set('term-arch', tableSession('term-arch', 'claude', WS));
    sessionsById.set('term-shell', tableSession('term-shell', 'bash', WS));
    sessionsById.set('term-codex', tableSession('term-codex', 'codex', WS));
    sessionsById.set('term-mm', tableSession('term-mm', 'claude', '/home/owner/machine-manager'));
    setMachineManagerPresence({
      terminalId: () => 'term-mm',
      state: () => ({ state: 'running', reason: null, harness: 'claude', terminalId: 'term-mm' }) as unknown as MachineManagerState,
    });
  });

  afterEach(async () => {
    setMachineManagerPresence(null);
    const actual = await vi.importActual<typeof import('../conversation/tower.js')>('../conversation/tower.js');
    actual.stopConversationView();
  });

  it('the Machine Manager on Claude Code takes a line over a machine connection', async () => {
    expect(await lineResult(await openScoped(sessionsById.get('term-mm'), { kind: 'machine' }))).toEqual({ id: 1, status: 'written' });
    expect(deliverLine).toHaveBeenCalledTimes(1);
  });

  it('the Machine Manager on Codex, which Codex\'s definition does not serve, refuses a line over a machine connection (Spec 2414 R1.2)', async () => {
    const codex = tableSession('term-mm', 'codex', '/home/owner/machine-manager');
    sessionsById.set('term-mm', codex);
    expect(await lineResult(await openScoped(codex, { kind: 'machine' }))).toEqual({ id: 1, status: 'rejected' });
    expect(deliverLine).not.toHaveBeenCalled();
  });

  it('a machine connection to a workspace\'s Claude Code agent, or a shell, refuses a line', async () => {
    for (const id of ['term-arch', 'term-shell']) {
      const session = sessionsById.get(id);
      expect(await lineResult(await openScoped(session, { kind: 'machine' })), id).toEqual({ id: 1, status: 'rejected' });
      expect((session as any).handleUserInput).not.toHaveBeenCalled();
    }
    expect(deliverLine).not.toHaveBeenCalled();
  });

  it('a workspace connection to the Machine Manager refuses a line', async () => {
    const session = sessionsById.get('term-mm');
    expect(await lineResult(await openScoped(session, { kind: 'workspace' }))).toEqual({ id: 1, status: 'rejected' });
    expect(deliverLine).not.toHaveBeenCalled();
    expect((session as any).handleUserInput).not.toHaveBeenCalled();
  });

  it('each terminal\'s input profile is its harness definition\'s: Claude Code\'s architect and Machine Manager, Codex\'s builder; none for a shell or a Codex Machine Manager (Spec 2414)', () => {
    expect(inputProfileOfTerminal('term-arch')).toBe(CLAUDE_INPUT);
    expect(inputProfileOfTerminal('term-mm', { kind: 'machine' })).toBe(CLAUDE_INPUT);
    expect(inputProfileOfTerminal('term-codex')).toBe(CODEX_INPUT);
    expect(inputProfileOfTerminal('term-shell')).toBeNull();
  });

  it('a Codex Machine Manager gets no input profile (Spec 2414 R1.2)', () => {
    // A fresh lookup (each test's `afterEach` stops the view): the Machine Manager's harness is remembered a while.
    sessionsById.set('term-mm', tableSession('term-mm', 'codex', '/home/owner/machine-manager'));
    expect(inputProfileOfTerminal('term-mm', { kind: 'machine' })).toBeNull();
  });

  it('a workspace\'s Codex builder takes a line, read and written with Codex\'s profile (Spec 2414)', async () => {
    expect(await lineResult(await openScoped(sessionsById.get('term-codex'), { kind: 'workspace' }))).toEqual({ id: 1, status: 'written' });
    expect((deliverLine.mock.calls[0] as unknown[])[0]).toMatchObject({ id: 'term-codex', input: CODEX_INPUT });
  });

  it('a connection with no scope takes a line for a workspace\'s Claude Code agent, as before', async () => {
    expect(await lineResult(await open(sessionsById.get('term-arch')))).toEqual({ id: 1, status: 'written' });
    expect(await lineResult(await open(sessionsById.get('term-mm')))).toEqual({ id: 1, status: 'rejected' });
    expect(deliverLine).toHaveBeenCalledTimes(1);
  });

  describe('through the upgrade routes', () => {
    /** Open a connection by `url` through Tower's upgrade handler; the connection it made. */
    async function upgrade(url: string): Promise<any> {
      const server = new EventEmitter();
      let made: any = null;
      const wss: any = {
        handleUpgrade: vi.fn((_req: unknown, _socket: unknown, _head: unknown, cb: (ws: any) => void) => {
          made = makeWs();
          cb(made);
        }),
      };
      setupUpgradeHandler(server as any, wss, 4100, () => null);
      server.emit('upgrade', { url, headers: {} }, { write: vi.fn(), destroy: vi.fn() }, Buffer.alloc(0));
      await vi.waitFor(() => expect(made).not.toBeNull());
      await flush();
      return made;
    }

    const encoded = Buffer.from(WS).toString('base64url');

    it('the root route /ws/terminal/:id is the machine\'s: lines to the Machine Manager only', async () => {
      expect(await lineResult(await upgrade('/ws/terminal/term-mm'))).toEqual({ id: 1, status: 'written' });
      expect(await lineResult(await upgrade('/ws/terminal/term-arch'))).toEqual({ id: 1, status: 'rejected' });
      expect(deliverLine).toHaveBeenCalledTimes(1);
      expect((deliverLine.mock.calls[0] as unknown[])[0]).toMatchObject({ id: 'term-mm', input: CLAUDE_INPUT });
    });

    it('a workspace\'s route takes lines for its agents and never for the Machine Manager', async () => {
      expect(await lineResult(await upgrade(`/workspace/${encoded}/ws/terminal/term-arch`))).toEqual({ id: 1, status: 'written' });
      expect(await lineResult(await upgrade(`/workspace/${encoded}/ws/terminal/term-mm`))).toEqual({ id: 1, status: 'rejected' });
      expect(deliverLine).toHaveBeenCalledTimes(1);
      expect((deliverLine.mock.calls[0] as unknown[])[0]).toMatchObject({ id: 'term-arch', input: CLAUDE_INPUT });
    });
  });
});
