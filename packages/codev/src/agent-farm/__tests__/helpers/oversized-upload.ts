/**
 * A client that streams a request body, as an upload does, and reports what it RECEIVED
 * (#2161): an over-limit body must come back as a 413 the client can read, not a reset.
 */
import http from 'node:http';

export interface Received {
  /** The answer's status, or null when no answer arrived (a reset, a timeout). */
  status: number | null;
  connection: string | undefined;
  /** The answer's body, parsed as JSON when it is JSON. */
  body: unknown;
  /** What ended the exchange when no answer arrived. */
  failure?: string;
}

/** Stream `bytes` of filler to `path`, or `options.body` when given. */
export function upload(
  port: number,
  path: string,
  bytes: number,
  options: { chunked: boolean; headers?: Record<string, string>; timeoutMs?: number; body?: string },
): Promise<Received> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (received: Received): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(received);
    };
    const timer = setTimeout(() => {
      req.destroy();
      settle({ status: null, connection: undefined, body: undefined, failure: 'no answer in time' });
    }, options.timeoutMs ?? 8_000);
    const headers: Record<string, string | number> = { 'content-type': 'application/json', ...options.headers };
    if (options.body !== undefined) bytes = Buffer.byteLength(options.body);
    if (!options.chunked) headers['content-length'] = bytes;
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { text += chunk; });
      res.on('end', () => {
        let body: unknown = text;
        try { body = JSON.parse(text); } catch { /* not JSON: kept as text */ }
        settle({ status: res.statusCode ?? null, connection: res.headers.connection, body });
      });
      res.on('error', (err: NodeJS.ErrnoException) => settle({ status: null, connection: undefined, body: undefined, failure: `answer cut: ${err.code ?? err.message}` }));
    });
    // A write error after the answer arrived is the server closing a refused upload: the
    // answer stands. Give an answer in flight a moment to land before calling it lost.
    req.on('error', (err: NodeJS.ErrnoException) => {
      setTimeout(() => settle({ status: null, connection: undefined, body: undefined, failure: err.code ?? err.message }), 100);
    });
    if (options.body !== undefined) {
      req.end(options.body);
      return;
    }
    const piece = Buffer.alloc(16 * 1024, 0x61);
    let sent = 0;
    const pump = (): void => {
      while (sent < bytes && !req.destroyed) {
        sent += piece.length;
        if (!req.write(sent <= bytes ? piece : piece.subarray(0, piece.length - (sent - bytes)))) {
          req.once('drain', pump);
          return;
        }
      }
      req.end();
    };
    pump();
  });
}
