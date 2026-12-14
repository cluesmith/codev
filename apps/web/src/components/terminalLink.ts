/**
 * A terminal's connection, lent to the conversation view's box (Spec 2141, plan phase 4; R13.7).
 *
 * Lines and keys from the box travel as control frames on the covered terminal's own WebSocket, so
 * the box is connected exactly when the terminal is, and its frames keep their order with the
 * terminal's. The `Terminal` lends its connection to a link: the link can send a control frame on it,
 * hear the frames that answer the box (`input-ready`, `pong`, `line-result`, `key-result`,
 * `draft-result`) and the
 * connection's state, and ask for a new connection. It holds no input logic: what to send, and when,
 * is the line channel's (`conversation/input/lineChannel.ts`, in the view's lazy chunk).
 *
 * This file is in the dashboard's main chunk, so it stays small and imports nothing.
 */

/** The frames Tower sends in answer to the box's; the terminal hands only these to its link. */
const LINK_FRAMES: ReadonlySet<string> = new Set(['input-ready', 'pong', 'line-result', 'key-result', 'draft-result']);

/** A control frame, as it travels on the terminal's connection. */
export interface LinkFrame {
  type: string;
  payload: Record<string, unknown>;
}

/** Whether a decoded control frame answers the box: the terminal hands it to its link. */
export function isLinkFrame(message: unknown): message is LinkFrame {
  if (typeof message !== 'object' || message === null) return false;
  const { type, payload } = message as { type?: unknown; payload?: unknown };
  return typeof type === 'string' && LINK_FRAMES.has(type) && typeof payload === 'object' && payload !== null;
}

/**
 * The terminal's connection:
 * - `connecting`: a socket is opening;
 * - `open`: frames can be sent;
 * - `waiting`: closed, and the terminal will try again by itself after a pause;
 * - `down`: closed, and the terminal has stopped trying (it gave up, the session is gone, or no
 *   terminal lends its connection).
 */
export type LinkConnection = 'connecting' | 'open' | 'waiting' | 'down';

/** What a terminal gives its link: a way to write on its connection, and to ask for a new one. */
export interface LinkPort {
  /** Send a control frame on the open connection. False, with nothing sent, when it is not open. */
  send(frame: LinkFrame): boolean;
  /**
   * Try to connect afresh, from a fresh budget of retries, when the connection is `waiting` or
   * `down`; nothing while one is open, unless `stale` says the open one answers nothing: then it is
   * dropped and replaced. Never takes or reports a size (unlike the terminal's Refresh).
   */
  reconnect(options?: { stale?: boolean }): void;
}

export type LinkEvent =
  | { kind: 'connection'; connection: LinkConnection }
  | { kind: 'frame'; frame: LinkFrame };

export class TerminalLink {
  private port: LinkPort | null = null;
  private state: LinkConnection = 'down';
  private readonly listeners = new Set<(event: LinkEvent) => void>();

  /** The connection's state now. */
  get connection(): LinkConnection {
    return this.state;
  }

  /** Send a control frame on the terminal's connection; false when it is not open (nothing sent). */
  send(frame: LinkFrame): boolean {
    return this.port?.send(frame) ?? false;
  }

  /** See {@link LinkPort.reconnect}; nothing while no terminal lends its connection. */
  reconnect(options?: { stale?: boolean }): void {
    this.port?.reconnect(options);
  }

  /** Hear the connection's state changes and the frames that answer the box. Returns the unsubscribe. */
  listen(listener: (event: LinkEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // The terminal's side.

  /**
   * A terminal lends its connection, whose state is `connection` now. Returns the release, after
   * which the link is `down` until a terminal lends one again.
   */
  lend(port: LinkPort, connection: LinkConnection): () => void {
    this.port = port;
    this.report(connection);
    return () => {
      if (this.port !== port) return;
      this.port = null;
      this.report('down');
    };
  }

  /** The lent connection's state changed. */
  report(connection: LinkConnection): void {
    if (connection === this.state) return;
    this.state = connection;
    this.emit({ kind: 'connection', connection });
  }

  /** A frame that answers the box arrived on the lent connection. */
  receive(frame: LinkFrame): void {
    this.emit({ kind: 'frame', frame });
  }

  private emit(event: LinkEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}
