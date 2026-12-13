/**
 * Spec 2225: fakes for the machine shells' tests. A session manager that can be told to answer, not
 * answer, refuse, exit before or after attaching, or throw; and its connections. Nothing here starts
 * or signals a process: a "pid" is a number the fake hands out and adds to `alive`.
 */

import { EventEmitter } from 'node:events';
import type { IShellperClient } from '../../../terminal/shellper-client.js';

export interface FakeClient extends IShellperClient {
  signals: number[];
}

export function fakeClient(replay = ''): FakeClient {
  const client = new EventEmitter() as unknown as FakeClient;
  client.signals = [];
  Object.defineProperty(client, 'lastDataAt', { get: () => 0 });
  Object.defineProperty(client, 'connected', { get: () => true });
  client.write = () => true;
  client.resize = () => true;
  client.signal = (sig: number) => { client.signals.push(sig); };
  client.disconnect = () => {};
  client.waitForReplay = async () => Buffer.from(replay);
  return client;
}

export type ReconnectBehaviour = 'answer' | 'no-answer' | 'refuse' | 'exit-with-replay' | 'lost-during-replay';

/**
 * The session manager, as Tower sees it: `session-exit` comes first on a program's exit, then the
 * session is let go (no auto-restart), then the terminal hears it, as in `wireClientEvents`.
 */
export class FakeSessionManager extends EventEmitter {
  /** `alive` is the set of pids the test treats as running; each new session's pid is added. */
  constructor(private readonly alive: Set<number>) {
    super();
  }

  readonly sessions = new Map<string, FakeClient>();
  readonly created: Array<{ sessionId: string; command: string; args: string[]; cwd: string; env: Record<string, string>; restartOnExit?: boolean }> = [];
  readonly reconnects: string[] = [];
  readonly kills: string[] = [];
  nextPid = 50_000;
  pids = new Map<string, number>();
  createError: Error | null = null;
  /** The program exits while its replay is awaited. */
  exitDuringReplay = false;
  /**
   * The connection is declared dead while the replay is awaited: the session is let go with no exit,
   * as `declareSessionDead` does, and the program still runs.
   */
  lostDuringReplay = false;
  /** getSessionInfo finds nothing: the session ended as soon as it started. */
  noInfo = false;
  reconnect: ReconnectBehaviour = 'answer';
  /** Ids whose reconnect throws. */
  readonly throwFor = new Set<string>();
  replay = 'previous screen';

  /** Let a session go with no exit, as the session manager does when its connection is declared dead. */
  private loseConnection(id: string): void {
    this.sessions.delete(id);
    this.emit('session-error', id, new Error('Shellper disconnected unexpectedly'));
  }

  private wire(id: string, client: FakeClient): void {
    client.on('exit', (info: unknown) => {
      this.emit('session-exit', id, info);
      this.sessions.delete(id);
    });
    this.sessions.set(id, client);
  }

  async createSession(opts: { sessionId: string; command: string; args: string[]; cwd: string; env: Record<string, string>; restartOnExit?: boolean }): Promise<IShellperClient> {
    this.created.push(opts);
    if (this.createError) throw this.createError;
    const client = fakeClient();
    this.wire(opts.sessionId, client);
    const pid = this.nextPid++;
    this.pids.set(opts.sessionId, pid);
    this.alive.add(pid);
    if (this.exitDuringReplay) {
      client.waitForReplay = async () => {
        client.emit('exit', { code: 1, signal: null });
        return Buffer.alloc(0);
      };
    } else if (this.lostDuringReplay) {
      client.waitForReplay = async () => {
        this.loseConnection(opts.sessionId);
        return Buffer.alloc(0);
      };
    }
    return client;
  }

  getSessionInfo(id: string) {
    if (this.noInfo || !this.sessions.has(id)) return null;
    return { pid: this.pids.get(id)!, startTime: 7, socketPath: `/sock/shellper-${id}.sock`, shellperSessionId: id, secret: null };
  }

  holdsSession(id: string): boolean {
    return this.sessions.has(id);
  }

  listSessions(): Map<string, IShellperClient> {
    return new Map(this.sessions);
  }

  async reconnectSession(id: string): Promise<IShellperClient | { identityRefused: true; reason: string } | null> {
    this.reconnects.push(id);
    if (this.throwFor.has(id)) throw new Error('socket read failed');
    if (this.reconnect === 'refuse') return { identityRefused: true, reason: 'not this session' };
    if (this.reconnect === 'no-answer') return null;
    const client = fakeClient(this.replay);
    this.wire(id, client);
    if (this.reconnect === 'exit-with-replay') {
      client.waitForReplay = async () => {
        client.emit('exit', { code: 0, signal: null });
        return Buffer.from(this.replay);
      };
    } else if (this.reconnect === 'lost-during-replay') {
      client.waitForReplay = async () => {
        this.loseConnection(id);
        return Buffer.from(this.replay);
      };
    }
    return client;
  }

  async killSession(id: string): Promise<boolean> {
    this.kills.push(id);
    this.sessions.delete(id);
    return true;
  }

  client(id: string): FakeClient {
    const client = this.sessions.get(id);
    if (!client) throw new Error(`no session ${id}`);
    return client;
  }
}
