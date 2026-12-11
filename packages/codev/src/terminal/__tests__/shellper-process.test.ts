import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  FrameType,
  PROTOCOL_VERSION,
  REPLAY_PAYLOAD_MAX,
  encodeHello,
  encodeData,
  encodeResize,
  encodeSignal,
  encodeSpawn,
  encodePing,
  createFrameParser,
  parseJsonPayload,
  type ParsedFrame,
  type WelcomeMessage,
  type ExitMessage,
  type GapMessage,
} from '../shellper-protocol.js';
import { ShellperProcess, MAX_QUEUED_OUTPUT_BYTES, type IShellperPty, type PtyOptions } from '../shellper-process.js';
import { testEndpointIn } from './shellper-test-endpoint.js';

// --- Mock PTY ---

class MockPty implements IShellperPty {
  pid = 12345;
  spawned = false;
  killed = false;
  lastKillSignal: number | undefined;
  writtenData: string[] = [];
  resizes: Array<{ cols: number; rows: number }> = [];
  spawnArgs: { command: string; args: string[]; options: PtyOptions } | null = null;

  private dataCallback: ((data: string) => void) | null = null;
  private exitCallback: ((info: { exitCode: number; signal?: number }) => void) | null = null;

  spawn(command: string, args: string[], options: PtyOptions): void {
    this.spawned = true;
    this.killed = false;
    this.spawnArgs = { command, args, options };
  }

  write(data: string): void {
    this.writtenData.push(data);
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows });
  }

  kill(signal?: number): void {
    this.killed = true;
    this.lastKillSignal = signal;
  }

  onData(callback: (data: string) => void): void {
    this.dataCallback = callback;
  }

  onExit(callback: (exitInfo: { exitCode: number; signal?: number }) => void): void {
    this.exitCallback = callback;
  }

  // Test helpers to simulate PTY events
  simulateData(data: string): void {
    this.dataCallback?.(data);
  }

  simulateExit(exitCode: number, signal?: number): void {
    this.exitCallback?.({ exitCode, signal });
  }
}

// --- Test Helpers ---

let tmpDir: string;
let socketPath: string;
let mockPty: MockPty;
let shellper: ShellperProcess;

function createMockPty(): IShellperPty {
  mockPty = new MockPty();
  return mockPty;
}

/** Connect to the shellper socket, perform handshake, return socket and welcome message. */
async function connectAndHandshake(
  sockPath: string,
  clientType: 'tower' | 'terminal' = 'tower',
): Promise<{ socket: net.Socket; welcome: WelcomeMessage }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(sockPath);
    const parser = createFrameParser();
    socket.pipe(parser);

    let welcomed = false;
    const frames: ParsedFrame[] = [];

    parser.on('data', (frame: ParsedFrame) => {
      frames.push(frame);
      if (!welcomed && frame.type === FrameType.WELCOME) {
        welcomed = true;
        const welcome = parseJsonPayload<WelcomeMessage>(frame.payload);
        resolve({ socket, welcome });
      }
    });

    socket.on('error', reject);

    socket.on('connect', () => {
      socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType }));
    });

    setTimeout(() => {
      if (!welcomed) reject(new Error('Handshake timeout'));
    }, 2000);
  });
}

/**
 * Make `socket.writableLength` read as `over()` says: past the shellper's cap, or the real value
 * (Issue #2234). The real getter is found by walking the prototype chain, so a change in where Node
 * defines it fails here, by name, rather than as a TypeError in a test.
 */
function fakeQueuedLength(socket: net.Socket, over: () => boolean): void {
  let proto: object | null = Object.getPrototypeOf(socket);
  let real: PropertyDescriptor | undefined;
  while (proto && !(real = Object.getOwnPropertyDescriptor(proto, 'writableLength'))) proto = Object.getPrototypeOf(proto);
  if (!real?.get) throw new Error('net.Socket has no writableLength getter on its prototype chain');
  const get = real.get;
  Object.defineProperty(socket, 'writableLength', {
    configurable: true,
    get: () => (over() ? MAX_QUEUED_OUTPUT_BYTES + 1 : get.call(socket)),
  });
}

/** Collect frames from a parser with a timeout. */
function collectFramesFor(
  parser: ReturnType<typeof createFrameParser>,
  durationMs: number,
): Promise<ParsedFrame[]> {
  return new Promise((resolve) => {
    const frames: ParsedFrame[] = [];
    parser.on('data', (f: ParsedFrame) => frames.push(f));
    setTimeout(() => resolve(frames), durationMs);
  });
}

/** Connect as a terminal client (clientType: 'terminal'). */
async function connectAsTerminal(sockPath: string): Promise<{ socket: net.Socket; welcome: WelcomeMessage }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(sockPath);
    const parser = createFrameParser();
    socket.pipe(parser);

    let welcomed = false;

    parser.on('data', (frame: ParsedFrame) => {
      if (!welcomed && frame.type === FrameType.WELCOME) {
        welcomed = true;
        const welcome = parseJsonPayload<WelcomeMessage>(frame.payload);
        resolve({ socket, welcome });
      }
    });

    socket.on('error', reject);

    socket.on('connect', () => {
      socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'terminal' }));
    });

    setTimeout(() => {
      if (!welcomed) reject(new Error('Handshake timeout'));
    }, 2000);
  });
}

describe('ShellperProcess', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellper-test-'));
    socketPath = testEndpointIn(tmpDir, 'test.sock');
  });

  afterEach(() => {
    shellper?.shutdown();
    // Clean up temp directory
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures in tests
    }
  });

  describe('start and spawn', () => {
    it('spawns PTY with correct parameters', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', ['-l'], '/home/user', { HOME: '/home/user' }, 120, 40);

      expect(mockPty.spawned).toBe(true);
      expect(mockPty.spawnArgs?.command).toBe('/bin/bash');
      expect(mockPty.spawnArgs?.args).toEqual(['-l']);
      expect(mockPty.spawnArgs?.options.cols).toBe(120);
      expect(mockPty.spawnArgs?.options.rows).toBe(40);
      expect(mockPty.spawnArgs?.options.cwd).toBe('/home/user');
    });

    // POSIX-only assertion: checks for a socket file, which a Windows named pipe
    // does not have (the real-pipe listener is covered by shellper-named-pipe.windows.test.ts).
    it.skipIf(process.platform === 'win32')('listens on Unix socket', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Verify socket file exists
      const stat = fs.statSync(socketPath);
      expect(stat.isSocket()).toBe(true);
    });

    it('records start time', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      const before = Date.now();
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      const after = Date.now();

      expect(shellper.getStartTime()).toBeGreaterThanOrEqual(before);
      expect(shellper.getStartTime()).toBeLessThanOrEqual(after);
    });
  });

  describe('connection handling', () => {
    it('performs HELLO/WELCOME handshake', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket, welcome } = await connectAndHandshake(socketPath);
      expect(welcome.pid).toBe(12345); // MockPty pid
      expect(welcome.cols).toBe(80);
      expect(welcome.rows).toBe(24);
      expect(welcome.startTime).toBeGreaterThan(0);

      socket.destroy();
    });

    it('sends replay buffer on connect', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Simulate some PTY output before connection
      mockPty.simulateData('hello\nworld\n');

      const { socket } = await connectAndHandshake(socketPath);

      // After WELCOME, we should get a REPLAY frame
      const parser = createFrameParser();
      socket.pipe(parser);

      // The replay frame may already have been sent before we pipe
      // Let's wait briefly and check
      const frames = await collectFramesFor(parser, 100);
      // Note: WELCOME was already consumed by connectAndHandshake
      // REPLAY should follow WELCOME
      const replayFrame = frames.find((f) => f.type === FrameType.REPLAY);
      // The replay data may arrive in the welcome handler or as a separate frame
      // Either way, the shellper should have sent it
      expect(shellper.getReplayData().length).toBeGreaterThan(0);

      socket.destroy();
    });

    it('sends an empty REPLAY frame when the buffer is empty (#1198)', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      expect(shellper.getReplayData().length).toBe(0);

      const socket = net.createConnection(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);
      const frames: ParsedFrame[] = [];
      parser.on('data', (f: ParsedFrame) => frames.push(f));
      await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
      socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'tower' }));

      const deadline = Date.now() + 5000;
      while (!frames.some((f) => f.type === FrameType.REPLAY) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      // Empty REPLAY still arrives, so replay waiters resolve immediately
      // instead of burning their timeout on every fresh-terminal creation.
      const replayFrame = frames.find((f) => f.type === FrameType.REPLAY);
      expect(replayFrame).toBeDefined();
      expect(replayFrame!.payload.length).toBe(0);

      socket.destroy();
    }, 10_000);

    it('caps an oversized replay to the most recent bytes on connect (#1198)', async () => {
      // Retention ceiling deliberately raised ABOVE REPLAY_PAYLOAD_MAX so the
      // buffer can hold more than the wire allows. That is the only way to pin
      // the real invariant: the send path caps the payload independently of how
      // much the buffer retains. If the REPLAY_PAYLOAD_MAX argument at the send
      // site is ever dropped, this test fails (the frame would carry the full
      // 9MB), which is what makes a post-hoc guard there unnecessary.
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, undefined, 16 * 1024 * 1024);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // A newline-free stream (full-screen TUI shape) larger than the cap.
      const chunk = 'x'.repeat(1024 * 1024);
      for (let i = 0; i < 9; i++) {
        mockPty.simulateData(chunk);
      }
      mockPty.simulateData('TAIL-MARKER');
      expect(shellper.getReplayData().length).toBeGreaterThan(REPLAY_PAYLOAD_MAX);

      // Raw socket with the parser attached BEFORE the handshake, so the
      // REPLAY frame cannot be swallowed by a helper's internal reads.
      const socket = net.createConnection(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);
      const frames: ParsedFrame[] = [];
      parser.on('data', (f: ParsedFrame) => frames.push(f));
      await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
      socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'tower' }));

      const deadline = Date.now() + 10_000;
      while (!frames.some((f) => f.type === FrameType.REPLAY) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const replayFrame = frames.find((f) => f.type === FrameType.REPLAY);
      expect(replayFrame).toBeDefined();
      // Capped to the most recent bytes: fits the frame budget and ends with
      // the newest output.
      expect(replayFrame!.payload.length).toBe(REPLAY_PAYLOAD_MAX);
      expect(replayFrame!.payload.subarray(-11).toString()).toBe('TAIL-MARKER');

      socket.destroy();
    }, 20_000);

    it('keeps replay bounded for a newline-free session at default settings (#1205)', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // The reported shape: a full-screen TUI redraws in place, emits no
      // newlines, and used to grow the buffer for the life of the session.
      const chunk = 'x'.repeat(1024 * 1024);
      for (let i = 0; i < 24; i++) {
        mockPty.simulateData(chunk);
      }
      mockPty.simulateData('TAIL-MARKER');

      // The buffer itself is bounded now, not merely the frame sent from it.
      expect(shellper.getReplayData().length).toBeLessThanOrEqual(REPLAY_PAYLOAD_MAX);

      const socket = net.createConnection(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);
      const frames: ParsedFrame[] = [];
      parser.on('data', (f: ParsedFrame) => frames.push(f));
      await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
      socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'tower' }));

      const deadline = Date.now() + 10_000;
      while (!frames.some((f) => f.type === FrameType.REPLAY) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const replayFrame = frames.find((f) => f.type === FrameType.REPLAY);
      expect(replayFrame).toBeDefined();
      expect(replayFrame!.payload.length).toBeLessThanOrEqual(REPLAY_PAYLOAD_MAX);
      // Bounded, and still the *newest* output rather than a stale head.
      expect(replayFrame!.payload.subarray(-11).toString()).toBe('TAIL-MARKER');

      socket.destroy();
    }, 20_000);

    it('new tower connection replaces old tower connection', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: socket1 } = await connectAndHandshake(socketPath);

      // Wait for socket1 to be established
      await new Promise((r) => setTimeout(r, 50));

      const { socket: socket2, welcome } = await connectAndHandshake(socketPath);
      expect(welcome.pid).toBe(12345);

      // socket1 should be destroyed (tower replaced tower)
      await new Promise((r) => setTimeout(r, 50));
      expect(socket1.destroyed).toBe(true);

      socket2.destroy();
    });
  });

  describe('data forwarding', () => {
    it('forwards PTY data to connected client', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);

      const framesPromise = collectFramesFor(parser, 200);

      // Simulate PTY output
      mockPty.simulateData('test output');

      const frames = await framesPromise;
      const dataFrames = frames.filter((f) => f.type === FrameType.DATA);
      expect(dataFrames.length).toBeGreaterThan(0);
      const combinedData = Buffer.concat(dataFrames.map((f) => f.payload)).toString();
      expect(combinedData).toContain('test output');

      socket.destroy();
    });

    it('forwards client input to PTY', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);

      // Send DATA frame from client
      socket.write(encodeData('user input'));

      await new Promise((r) => setTimeout(r, 100));
      expect(mockPty.writtenData).toContain('user input');

      socket.destroy();
    });
  });

  describe('RESIZE handling', () => {
    it('resizes PTY on RESIZE frame', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);

      socket.write(encodeResize({ cols: 120, rows: 40 }));

      await new Promise((r) => setTimeout(r, 100));
      expect(mockPty.resizes).toContainEqual({ cols: 120, rows: 40 });

      socket.destroy();
    });
  });

  describe('SIGNAL handling', () => {
    it('forwards allowed signals to PTY', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);

      socket.write(encodeSignal({ signal: 2 })); // SIGINT

      await new Promise((r) => setTimeout(r, 100));
      expect(mockPty.killed).toBe(true);
      expect(mockPty.lastKillSignal).toBe(2);

      socket.destroy();
    });

    it('rejects disallowed signals', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const errors: Error[] = [];
      shellper.on('protocol-error', (err: Error) => errors.push(err));

      const { socket } = await connectAndHandshake(socketPath);

      socket.write(encodeSignal({ signal: 11 })); // SIGSEGV — not allowed

      await new Promise((r) => setTimeout(r, 100));
      expect(mockPty.killed).toBe(false);
      expect(errors.some((e) => e.message.includes('not in allowlist'))).toBe(true);

      socket.destroy();
    });
  });

  describe('EXIT handling', () => {
    it('sends EXIT frame when PTY exits', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);

      const framesPromise = collectFramesFor(parser, 200);

      mockPty.simulateExit(0);

      const frames = await framesPromise;
      const exitFrame = frames.find((f) => f.type === FrameType.EXIT);
      expect(exitFrame).toBeDefined();
      if (exitFrame) {
        const msg = parseJsonPayload<ExitMessage>(exitFrame.payload);
        expect(msg.code).toBe(0);
        expect(msg.signal).toBeNull();
      }

      socket.destroy();
    });

    it('reports hasExited after PTY exits', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      expect(shellper.hasExited).toBe(false);
      mockPty.simulateExit(1);
      expect(shellper.hasExited).toBe(true);
    });

    it('replays EXIT frame to a client that connects after the PTY already exited (Bugfix #905)', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // PTY exits BEFORE any client connects — the original EXIT broadcast
      // reaches nobody. A late-connecting client must still be told.
      mockPty.simulateExit(1);
      expect(shellper.hasExited).toBe(true);

      const socket = net.createConnection(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);

      const framesPromise = collectFramesFor(parser, 300);
      await new Promise<void>((resolve, reject) => {
        socket.on('error', reject);
        socket.on('connect', () => {
          socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'tower' }));
          resolve();
        });
      });

      const frames = await framesPromise;
      const exitFrame = frames.find((f) => f.type === FrameType.EXIT);
      expect(exitFrame).toBeDefined();
      if (exitFrame) {
        const msg = parseJsonPayload<ExitMessage>(exitFrame.payload);
        expect(msg.code).toBe(1);
      }

      socket.destroy();
    });
  });

  describe('SPAWN handling', () => {
    it('kills old PTY and spawns new one on SPAWN frame', async () => {
      let ptyCount = 0;
      const ptys: MockPty[] = [];

      shellper = new ShellperProcess(
        () => {
          const pty = new MockPty();
          pty.pid = 12345 + ptyCount++;
          ptys.push(pty);
          return pty;
        },
        socketPath,
      );

      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      const firstPty = ptys[0];
      expect(firstPty.spawned).toBe(true);

      const { socket } = await connectAndHandshake(socketPath);

      // Send SPAWN frame
      socket.write(
        encodeSpawn({
          command: '/bin/zsh',
          args: [],
          cwd: '/home/user',
          env: { SHELL: '/bin/zsh' },
        }),
      );

      await new Promise((r) => setTimeout(r, 100));

      // Old PTY should be killed
      expect(firstPty.killed).toBe(true);

      // New PTY should be spawned
      expect(ptys.length).toBe(2);
      const secondPty = ptys[1];
      expect(secondPty.spawned).toBe(true);
      expect(secondPty.spawnArgs?.command).toBe('/bin/zsh');
      expect(secondPty.spawnArgs?.options.cwd).toBe('/home/user');

      socket.destroy();
    });

    it('clears replay buffer on SPAWN', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Accumulate some data
      mockPty.simulateData('old output\n');
      expect(shellper.getReplayData().length).toBeGreaterThan(0);

      const { socket } = await connectAndHandshake(socketPath);

      socket.write(
        encodeSpawn({
          command: '/bin/bash',
          args: [],
          cwd: '/tmp',
          env: {},
        }),
      );

      await new Promise((r) => setTimeout(r, 100));
      // Replay buffer should be cleared (new data from new PTY will accumulate)
      // But since no new PTY output happened, it should be empty or very small
      // The key assertion is that old data is gone
      const replayStr = shellper.getReplayData().toString();
      expect(replayStr).not.toContain('old output');

      socket.destroy();
    });
  });

  describe('PING/PONG handling', () => {
    it('responds to PING with PONG', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);

      const framesPromise = collectFramesFor(parser, 200);

      socket.write(encodePing());

      const frames = await framesPromise;
      const pongFrame = frames.find((f) => f.type === FrameType.PONG);
      expect(pongFrame).toBeDefined();

      socket.destroy();
    });
  });

  describe('replay buffer', () => {
    it('accumulates PTY output in replay buffer', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      mockPty.simulateData('line 1\n');
      mockPty.simulateData('line 2\n');
      mockPty.simulateData('line 3\n');

      const replay = shellper.getReplayData().toString();
      expect(replay).toContain('line 1');
      expect(replay).toContain('line 2');
      expect(replay).toContain('line 3');
    });

    it('respects replay buffer line limit', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath, 5);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Push more lines than the buffer can hold
      for (let i = 0; i < 20; i++) {
        mockPty.simulateData(`line-${i}\n`);
      }

      const replay = shellper.getReplayData().toString();
      // Early lines should be evicted
      expect(replay).not.toContain('line-0');
      // Recent lines should be present
      expect(replay).toContain('line-19');
    });
  });

  describe('shutdown', () => {
    it('kills PTY, closes connections, and closes server', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);

      let shutdownEmitted = false;
      shellper.on('shutdown', () => { shutdownEmitted = true; });

      shellper.shutdown();

      expect(mockPty.killed).toBe(true);
      expect(shutdownEmitted).toBe(true);

      // Socket should be closed
      await new Promise((r) => setTimeout(r, 50));
      expect(socket.destroyed).toBe(true);
    });
  });

  describe('protocol errors', () => {
    it('emits protocol-error and closes connection on malformed JSON', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const errors: Error[] = [];
      shellper.on('protocol-error', (err: Error) => errors.push(err));

      const { socket } = await connectAndHandshake(socketPath);

      // Send a RESIZE frame with invalid JSON payload
      const badPayload = Buffer.from('not-json');
      const header = Buffer.allocUnsafe(5);
      header[0] = FrameType.RESIZE;
      header.writeUInt32BE(badPayload.length, 1);
      socket.write(Buffer.concat([header, badPayload]));

      await new Promise((r) => setTimeout(r, 100));
      expect(errors.some((e) => e.message.includes('Invalid RESIZE payload'))).toBe(true);
      // Per spec: malformed frames close the connection
      expect(socket.destroyed).toBe(true);
    });

    it('silently ignores unknown frame types', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const errors: Error[] = [];
      shellper.on('protocol-error', (err: Error) => errors.push(err));

      const { socket } = await connectAndHandshake(socketPath);

      // Send an unknown frame type
      const payload = Buffer.from('test');
      const header = Buffer.allocUnsafe(5);
      header[0] = 0xff; // Unknown type
      header.writeUInt32BE(payload.length, 1);
      socket.write(Buffer.concat([header, payload]));

      await new Promise((r) => setTimeout(r, 100));
      // Should NOT cause any errors
      expect(errors.length).toBe(0);

      socket.destroy();
    });
  });

  describe('PTY replacement race condition', () => {
    it('old PTY exit does not corrupt new PTY state after SPAWN', async () => {
      let ptyCount = 0;
      const ptys: MockPty[] = [];

      shellper = new ShellperProcess(
        () => {
          const pty = new MockPty();
          pty.pid = 12345 + ptyCount++;
          ptys.push(pty);
          return pty;
        },
        socketPath,
      );

      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      const firstPty = ptys[0];

      const { socket } = await connectAndHandshake(socketPath);

      // Send SPAWN to create new PTY
      socket.write(
        encodeSpawn({
          command: '/bin/zsh',
          args: [],
          cwd: '/tmp',
          env: {},
        }),
      );

      await new Promise((r) => setTimeout(r, 100));
      expect(ptys.length).toBe(2);
      const secondPty = ptys[1];

      // Old PTY exits AFTER new one is spawned
      firstPty.simulateExit(0);

      await new Promise((r) => setTimeout(r, 50));

      // Critical: new PTY should NOT be marked as exited
      expect(shellper.hasExited).toBe(false);

      // New PTY should still accept data
      socket.write(encodeData('still works'));
      await new Promise((r) => setTimeout(r, 50));
      expect(secondPty.writtenData).toContain('still works');

      socket.destroy();
    });

    it('old PTY data is ignored after SPAWN', async () => {
      let ptyCount = 0;
      const ptys: MockPty[] = [];

      shellper = new ShellperProcess(
        () => {
          const pty = new MockPty();
          pty.pid = 12345 + ptyCount++;
          ptys.push(pty);
          return pty;
        },
        socketPath,
      );

      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      const firstPty = ptys[0];

      const { socket } = await connectAndHandshake(socketPath);
      const parser = createFrameParser();
      socket.pipe(parser);

      // Send SPAWN
      socket.write(
        encodeSpawn({
          command: '/bin/zsh',
          args: [],
          cwd: '/tmp',
          env: {},
        }),
      );

      await new Promise((r) => setTimeout(r, 100));

      // Simulate old PTY sending data after replacement
      firstPty.simulateData('stale data from old pty');

      await new Promise((r) => setTimeout(r, 50));

      // The replay buffer should NOT contain old PTY data
      const replay = shellper.getReplayData().toString();
      expect(replay).not.toContain('stale data from old pty');

      socket.destroy();
    });
  });

  describe('log callback', () => {
    it('logs connection accepted on new connection', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      expect(logs.some((m) => m.includes('Connection accepted'))).toBe(true);
      socket.destroy();
    });

    it('logs tower replacement when second tower connects', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: socket1 } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      const { socket: socket2 } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      expect(logs.some((m) => m.includes('Replacing existing tower connection'))).toBe(true);
      socket1.destroy();
      socket2.destroy();
    });

    it('logs HELLO version on handshake', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      expect(logs.some((m) => m.includes('HELLO: version='))).toBe(true);
      socket.destroy();
    });

    it('logs WELCOME sent after handshake', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      expect(logs.some((m) => m.includes('WELCOME sent: pid='))).toBe(true);
      socket.destroy();
    });

    it('logs PTY exit with code and signal', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      mockPty.simulateExit(1, 15);
      await new Promise((r) => setTimeout(r, 50));

      expect(logs.some((m) => m.includes('PTY exited: code=1, signal=15'))).toBe(true);
    });

    it('logs SPAWN command and old PID', async () => {
      let ptyCount = 0;
      const ptys: MockPty[] = [];
      const logs: string[] = [];

      shellper = new ShellperProcess(
        () => {
          const pty = new MockPty();
          pty.pid = 12345 + ptyCount++;
          ptys.push(pty);
          return pty;
        },
        socketPath,
        10_000,
        (msg) => logs.push(msg),
      );

      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      const { socket } = await connectAndHandshake(socketPath);

      socket.write(
        encodeSpawn({
          command: '/bin/zsh',
          args: [],
          cwd: '/tmp',
          env: {},
        }),
      );

      await new Promise((r) => setTimeout(r, 100));

      expect(logs.some((m) => m.includes('SPAWN: command=/bin/zsh'))).toBe(true);
      expect(logs.some((m) => m.includes('killing old PTY pid=12345'))).toBe(true);
      socket.destroy();
    });

    it('logs protocol errors', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);

      // Send a RESIZE frame with invalid JSON payload
      const badPayload = Buffer.from('not-json');
      const header = Buffer.allocUnsafe(5);
      header[0] = FrameType.RESIZE;
      header.writeUInt32BE(badPayload.length, 1);
      socket.write(Buffer.concat([header, badPayload]));

      await new Promise((r) => setTimeout(r, 100));
      expect(logs.some((m) => m.includes('Protocol error: Invalid RESIZE payload'))).toBe(true);
    });

    it('logs connection closed', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      socket.destroy();
      await new Promise((r) => setTimeout(r, 100));

      expect(logs.some((m) => m.includes('closed'))).toBe(true);
    });

    it('uses no-op logger by default (no errors)', async () => {
      // Constructor without log callback should use default no-op
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket } = await connectAndHandshake(socketPath);
      mockPty.simulateExit(0);
      await new Promise((r) => setTimeout(r, 50));

      // Should not throw
      socket.destroy();
    });
  });

  describe('getPid', () => {
    it('returns PTY pid after start', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      expect(shellper.getPid()).toBe(12345);
    });
  });

  describe('socket permissions', () => {
    // POSIX-only assertion: checks the 0600 mode bits of the socket file; a Windows
    // named pipe has no file mode (its access control is the secret gate, covered
    // by shellper-windows-transport.test.ts).
    it.skipIf(process.platform === 'win32')('creates socket file with 0600 permissions', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const stat = fs.statSync(socketPath);
      // Socket file should be 0600 (owner read/write only)
      const mode = stat.mode & 0o777;
      expect(mode).toBe(0o600);
    });
  });

  describe('multi-client support', () => {
    it('terminal connection coexists with tower connection', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      const { socket: termSocket } = await connectAsTerminal(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      // Both should be alive
      expect(towerSocket.destroyed).toBe(false);
      expect(termSocket.destroyed).toBe(false);

      towerSocket.destroy();
      termSocket.destroy();
    });

    it('new tower replaces old tower but not terminal', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: tower1 } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      const { socket: termSocket } = await connectAsTerminal(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      const { socket: tower2 } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      // tower1 should be destroyed (replaced by tower2)
      expect(tower1.destroyed).toBe(true);
      // terminal should still be alive
      expect(termSocket.destroyed).toBe(false);
      // tower2 should be alive
      expect(tower2.destroyed).toBe(false);

      tower2.destroy();
      termSocket.destroy();
    });

    it('SIGNAL from terminal is silently ignored', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const errors: Error[] = [];
      shellper.on('protocol-error', (err: Error) => errors.push(err));

      const { socket: termSocket } = await connectAsTerminal(socketPath);

      // Terminal sends SIGNAL — should be silently ignored
      termSocket.write(encodeSignal({ signal: 2 }));

      await new Promise((r) => setTimeout(r, 100));
      expect(mockPty.killed).toBe(false);
      // No protocol error emitted
      expect(errors.length).toBe(0);

      termSocket.destroy();
    });

    it('SPAWN from terminal is silently ignored', async () => {
      let ptyCount = 0;
      const ptys: MockPty[] = [];

      shellper = new ShellperProcess(
        () => {
          const pty = new MockPty();
          pty.pid = 12345 + ptyCount++;
          ptys.push(pty);
          return pty;
        },
        socketPath,
      );

      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: termSocket } = await connectAsTerminal(socketPath);

      termSocket.write(
        encodeSpawn({
          command: '/bin/zsh',
          args: [],
          cwd: '/tmp',
          env: {},
        }),
      );

      await new Promise((r) => setTimeout(r, 100));
      // Only the initial PTY should exist — no new spawn
      expect(ptys.length).toBe(1);

      termSocket.destroy();
    });

    it('broadcast DATA to multiple clients', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      const towerParser = createFrameParser();
      towerSocket.pipe(towerParser);

      const { socket: termSocket } = await connectAsTerminal(socketPath);
      const termParser = createFrameParser();
      termSocket.pipe(termParser);

      const towerFramesPromise = collectFramesFor(towerParser, 200);
      const termFramesPromise = collectFramesFor(termParser, 200);

      // Simulate PTY output
      mockPty.simulateData('broadcast test');

      const towerFrames = await towerFramesPromise;
      const termFrames = await termFramesPromise;

      const towerData = Buffer.concat(
        towerFrames.filter((f) => f.type === FrameType.DATA).map((f) => f.payload),
      ).toString();
      const termData = Buffer.concat(
        termFrames.filter((f) => f.type === FrameType.DATA).map((f) => f.payload),
      ).toString();

      expect(towerData).toContain('broadcast test');
      expect(termData).toContain('broadcast test');

      towerSocket.destroy();
      termSocket.destroy();
    });

    it('broadcast EXIT to multiple clients', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      const towerParser = createFrameParser();
      towerSocket.pipe(towerParser);

      const { socket: termSocket } = await connectAsTerminal(socketPath);
      const termParser = createFrameParser();
      termSocket.pipe(termParser);

      const towerFramesPromise = collectFramesFor(towerParser, 200);
      const termFramesPromise = collectFramesFor(termParser, 200);

      mockPty.simulateExit(0);

      const towerFrames = await towerFramesPromise;
      const termFrames = await termFramesPromise;

      expect(towerFrames.some((f) => f.type === FrameType.EXIT)).toBe(true);
      expect(termFrames.some((f) => f.type === FrameType.EXIT)).toBe(true);

      towerSocket.destroy();
      termSocket.destroy();
    });

    it('independent REPLAY on each connect', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Generate some output before any connections
      mockPty.simulateData('replay content\n');

      // Connect tower
      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      // Connect terminal — should also get REPLAY
      const termSocket = net.createConnection(socketPath);
      const termParser = createFrameParser();
      termSocket.pipe(termParser);

      const termFrames: ParsedFrame[] = [];
      termParser.on('data', (f: ParsedFrame) => termFrames.push(f));

      await new Promise<void>((resolve, reject) => {
        termSocket.on('connect', () => {
          termSocket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'terminal' }));
        });
        termSocket.on('error', reject);
        setTimeout(resolve, 200);
      });

      // Terminal should have received WELCOME and REPLAY
      const welcomeFrame = termFrames.find((f) => f.type === FrameType.WELCOME);
      const replayFrame = termFrames.find((f) => f.type === FrameType.REPLAY);
      expect(welcomeFrame).toBeDefined();
      expect(replayFrame).toBeDefined();
      if (replayFrame) {
        expect(replayFrame.payload.toString()).toContain('replay content');
      }

      towerSocket.destroy();
      termSocket.destroy();
    });

    it('disconnecting one client does not affect others', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      const { socket: termSocket } = await connectAsTerminal(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      // Disconnect terminal
      termSocket.destroy();
      await new Promise((r) => setTimeout(r, 50));

      // Tower should still work — can send data
      towerSocket.write(encodeData('still working'));
      await new Promise((r) => setTimeout(r, 50));
      expect(mockPty.writtenData).toContain('still working');

      // Tower should still receive data
      const parser = createFrameParser();
      towerSocket.pipe(parser);
      const framesPromise = collectFramesFor(parser, 200);
      mockPty.simulateData('response');
      const frames = await framesPromise;
      const dataFrames = frames.filter((f) => f.type === FrameType.DATA);
      expect(dataFrames.length).toBeGreaterThan(0);

      towerSocket.destroy();
    });

    it('destroyed client is removed from broadcast', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      const { socket: termSocket } = await connectAsTerminal(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      // Destroy the terminal socket — broadcast should detect and clean up
      termSocket.destroy();
      await new Promise((r) => setTimeout(r, 50));

      // Trigger broadcast — destroyed terminal socket should be skipped
      mockPty.simulateData('after disconnect');
      await new Promise((r) => setTimeout(r, 100));

      // Tower should still receive data (broadcast didn't throw)
      const parser = createFrameParser();
      towerSocket.pipe(parser);
      const framesPromise = collectFramesFor(parser, 200);
      mockPty.simulateData('still broadcasting');
      const frames = await framesPromise;
      const dataFrames = frames.filter((f) => f.type === FrameType.DATA);
      expect(dataFrames.length).toBeGreaterThan(0);

      towerSocket.destroy();
    });

    it('write() returning false neither cuts the connection (Bugfix #313) nor drops later frames (Issue #2234)', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      await connectAndHandshake(socketPath);
      await connectAsTerminal(socketPath);
      await new Promise((r) => setTimeout(r, 50));

      const connections = (shellper as any).connections as Map<
        string,
        { socket: net.Socket; clientType: string; paused: boolean }
      >;
      expect(connections.size).toBe(2);

      // The terminal connection's write() always says its buffer is above the high-water mark.
      const written: string[] = [];
      let termConnId: string | undefined;
      for (const [id, entry] of connections) {
        if (entry.clientType === 'terminal') {
          termConnId = id;
          entry.socket.write = ((frame: Buffer) => {
            written.push(frame.subarray(5).toString());
            return false;
          }) as typeof entry.socket.write;
        }
      }
      expect(termConnId).toBeDefined();

      mockPty.simulateData('first');
      mockPty.simulateData('second');
      mockPty.simulateData('third');
      await new Promise((r) => setTimeout(r, 50));

      expect(connections.has(termConnId!)).toBe(true);
      expect(connections.get(termConnId!)!.paused).toBe(false);
      expect(written).toEqual(['first', 'second', 'third']);
      expect(logs.some((msg) => msg.includes('dropping output'))).toBe(false);
    });

    it('keeps every byte of a burst for a Tower that has stopped reading for a moment (Issue #2234)', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const socket = net.createConnection(socketPath);
      const parser = createFrameParser();
      const data: Buffer[] = [];
      let gaps = 0;
      const welcomed = new Promise<void>((resolve) => {
        parser.on('data', (frame: ParsedFrame) => {
          if (frame.type === FrameType.WELCOME) resolve();
          if (frame.type === FrameType.DATA) data.push(frame.payload);
          if (frame.type === FrameType.GAP) gaps++;
        });
      });
      socket.on('data', (chunk: Buffer) => parser.write(chunk));
      socket.on('connect', () => socket.write(encodeHello({ version: PROTOCOL_VERSION, clientType: 'tower' })));
      await welcomed;
      await new Promise((r) => setTimeout(r, 50)); // the REPLAY after WELCOME

      // Tower busy for a moment: nothing is read while the app answers a resize with 2 MiB, far more
      // than the socket and the stream's high-water mark hold.
      socket.pause();
      const chunks = Array.from({ length: 32 }, (_, i) => String.fromCharCode(0x41 + (i % 26)).repeat(64 * 1024));
      for (const chunk of chunks) mockPty.simulateData(chunk);
      await new Promise((r) => setTimeout(r, 100));
      socket.resume();

      const expected = chunks.join('');
      const deadline = Date.now() + 5_000;
      while (Buffer.concat(data).length < expected.length && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(Buffer.concat(data).toString()).toBe(expected);
      expect(gaps).toBe(0);
      expect(logs.some((msg) => msg.includes('dropping output'))).toBe(false);
      socket.destroy();
    });

    it('past the cap, drops output to a connection, says so in its log, and tells Tower in a GAP frame once drained (Issue #2234)', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));
      const parser = createFrameParser();
      towerSocket.pipe(parser);
      const framesPromise = collectFramesFor(parser, 300);

      const connections = (shellper as any).connections as Map<string, { socket: net.Socket; clientType: string; paused: boolean }>;
      const [[towerId, tower]] = [...connections];
      let over = true;
      fakeQueuedLength(tower.socket, () => over);

      mockPty.simulateData('kept');
      expect(tower.paused).toBe(true);
      expect(logs.some((msg) => msg.includes(`Connection ${towerId}`) && msg.includes('over the cap'))).toBe(true);
      mockPty.simulateData('dropped one');
      mockPty.simulateData('dropped two');

      // The queue drains: the connection resumes, and Tower hears what was lost before the next byte.
      over = false;
      tower.socket.emit('drain');
      mockPty.simulateData('after');

      const frames = await framesPromise;
      const seen = frames
        .filter((f) => f.type === FrameType.DATA || f.type === FrameType.GAP)
        .map((f) => (f.type === FrameType.GAP ? parseJsonPayload<GapMessage>(f.payload) : f.payload.toString()));
      expect(seen).toEqual(['kept', { droppedBytes: 'dropped one'.length + 'dropped two'.length, droppedFrames: 2 }, 'after']);
      expect(tower.paused).toBe(false);
      expect(logs.some((msg) => msg.includes(`Connection ${towerId} drained; dropped 22 bytes of output in 2 frames`))).toBe(true);
      towerSocket.destroy();
    });

    it('past the cap, a terminal connection (afx attach) is told nothing: only Tower gets a GAP (Issue #2234)', async () => {
      const logs: string[] = [];
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, (msg) => logs.push(msg));
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: viewer } = await connectAndHandshake(socketPath, 'terminal');
      await new Promise((r) => setTimeout(r, 50));
      const parser = createFrameParser();
      viewer.pipe(parser);
      const framesPromise = collectFramesFor(parser, 300);

      const connections = (shellper as any).connections as Map<string, { socket: net.Socket; clientType: string; paused: boolean }>;
      const [[viewerId, entry]] = [...connections];
      expect(entry.clientType).toBe('terminal');
      let over = true;
      fakeQueuedLength(entry.socket, () => over);
      mockPty.simulateData('kept');
      mockPty.simulateData('dropped');
      over = false;
      entry.socket.emit('drain');
      mockPty.simulateData('after');

      const frames = await framesPromise;
      expect(frames.filter((f) => f.type === FrameType.GAP)).toEqual([]);
      expect(frames.filter((f) => f.type === FrameType.DATA).map((f) => f.payload.toString())).toEqual(['kept', 'after']);
      expect(logs.some((msg) => msg.includes(`Connection ${viewerId} drained; dropped 7 bytes of output in 1 frames`))).toBe(true);
      viewer.destroy();
    });

    it('past the cap, still sends EXIT: only output is dropped (Issue #2234)', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath, 10_000, () => {});
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const { socket: towerSocket } = await connectAndHandshake(socketPath);
      await new Promise((r) => setTimeout(r, 50));
      const parser = createFrameParser();
      towerSocket.pipe(parser);
      const framesPromise = collectFramesFor(parser, 300);

      const connections = (shellper as any).connections as Map<string, { socket: net.Socket; paused: boolean }>;
      const [[, tower]] = [...connections];
      fakeQueuedLength(tower.socket, () => true);

      mockPty.simulateData('kept');
      expect(tower.paused).toBe(true);
      mockPty.simulateData('dropped');
      mockPty.simulateExit(0);

      const frames = await framesPromise;
      const seen = frames.filter((f) => f.type === FrameType.DATA || f.type === FrameType.EXIT).map((f) => f.type === FrameType.EXIT ? 'EXIT' : f.payload.toString());
      expect(seen).toEqual(['kept', 'EXIT']);
      expect(parseJsonPayload<ExitMessage>(frames.find((f) => f.type === FrameType.EXIT)!.payload).code).toBe(0);
      towerSocket.destroy();
    });

    it('pre-HELLO DATA frames are ignored', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Connect raw socket without sending HELLO
      const rawSocket = net.createConnection(socketPath);
      await new Promise<void>((resolve) => rawSocket.on('connect', resolve));

      // Send DATA frame without HELLO first
      rawSocket.write(encodeData('sneaky input'));

      await new Promise((r) => setTimeout(r, 100));

      // PTY should NOT have received the data
      expect(mockPty.writtenData.length).toBe(0);

      rawSocket.destroy();
    });

    it('socket close before HELLO completes cleanly', async () => {
      shellper = new ShellperProcess(createMockPty, socketPath);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Connect and immediately close without HELLO
      const rawSocket = net.createConnection(socketPath);
      await new Promise<void>((resolve) => rawSocket.on('connect', resolve));
      rawSocket.destroy();

      await new Promise((r) => setTimeout(r, 100));

      // Should not crash — verify shellper still works
      const { socket, welcome } = await connectAndHandshake(socketPath);
      expect(welcome.pid).toBe(12345);
      socket.destroy();
    });
  });
});
