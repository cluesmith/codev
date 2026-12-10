/**
 * An HTTP/2 server over a tunnel WebSocket, for the tests' stand-in Towers (issue #2161).
 *
 * It keeps the rule TunnelClient keeps (see its WebSocket 'close' handler): when the
 * WebSocket closes, the HTTP/2 session and the duplex under it are destroyed in that same
 * 'close' event. `createWebSocketStream` delivers EOF a tick later; a session still alive
 * then has its socket auto-ended under it (`allowHalfOpen: false`), and its next write lands
 * on that pending shutdown and throws an uncaught ERR_INTERNAL_ASSERTION
 * (JSStreamSocket.doWrite): a race on every Node measured, which recent releases lose often.
 */
import http2 from 'node:http2';
import { createWebSocketStream, type WebSocket } from 'ws';

export function serveHttp2OverWebSocket(
  ws: WebSocket,
  onStream: (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => void,
): void {
  const socketStream = createWebSocketStream(ws);
  socketStream.on('error', () => {});
  const sessions: http2.ServerHttp2Session[] = [];
  const server = http2.createServer();
  server.on('session', (session) => {
    sessions.push(session);
    session.on('error', () => {});
  });
  server.on('stream', onStream);
  ws.on('close', () => {
    for (const session of sessions) session.destroy();
    socketStream.destroy();
  });
  server.emit('connection', socketStream);
}
