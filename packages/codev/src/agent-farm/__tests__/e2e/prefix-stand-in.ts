/**
 * A local stand-in for Codev Cloud's browser proxy, for the landing-page suites (Spec 2041, plan
 * phase 11): it serves one Tower's pages at `/t/<tower>/…`, as the cloud does, so a test can load
 * the page under that prefix and see every request it makes.
 *
 * What it does, and why each part:
 *
 * - A request under `/t/<tower>/` goes to the Tower with the prefix taken off, as the cloud's
 *   tunnel delivers it; so does a WebSocket upgrade (the terminal sockets), piped both ways.
 * - Anything else is refused with 404 and recorded: a path outside the prefix (an absolute URL
 *   in the page escapes it) and any path under `/__tower/`, which the cloud refuses (spec,
 *   Constraints).
 * - Every answer carries the cloud's Content-Security-Policy ({@link CLOUD_CSP}, or the `csp` it is
 *   given) and `X-Frame-Options: SAMEORIGIN`, so the browser enforces what the cloud would.
 * - `Host` is rewritten to the Tower's own, as a reverse proxy does; Tower refuses a Host that is
 *   not a loopback name.
 *
 * It adds no key. The cloud's tunnel stamps one on each request it carries; this stand-in does
 * not, so every request the page makes must carry its own, which is the stricter case. With
 * `tunnelMarker` it stamps the tunnel client's other mark, `x-codev-tunnel-proxy: 1`, on every
 * request and upgrade it passes on (any copy the browser sent removed first), so Tower treats them
 * as it treats the tunnel's (Spec 2093, test scenario 17). The one
 * route that needs the tunnel's stamp is `/ide/` (a browser navigation carries no key header, and
 * the local `/ide` cookie is scoped to the root path), so the IDE is not checked through it.
 *
 * It is not Spec 1967's stand-in relay (`helpers/stand-in-relay.ts`). That one is the cloud's half
 * of the Tower-to-Tower wire contract and leaves the browser proxy out on purpose; what the page
 * needs from a proxy is its prefix and its refusals, not the tunnel's framing.
 */

import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

/** The tunnel client's mark on what it carries (`TUNNEL_PROXY_HEADER` in `tunnel-client.ts`). */
const TUNNEL_MARKER = 'x-codev-tunnel-proxy';

/**
 * What Codev Cloud's proxy allows on a proxied Tower page (spec, Constraints): same origin only,
 * inline scripts, no eval. The file viewer's `blob:` URLs are allowed for images, media and frames
 * (#2055), and for nothing else: no plugin content at all (`object-src 'none'`), and no `blob:`
 * worker (`worker-src` is left to fall back to `script-src`). The cloud's analytics host is left
 * out: no Tower page loads anything from it.
 */
export const CLOUD_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "frame-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self' http://localhost:*",
].join('; ');

/**
 * What the cloud's `font-src 'self'` refuses, as text in a page, script or stylesheet: a font given
 * as a `data:` URL, by its type or inside an `@font-face`. A font file served by Tower is allowed.
 */
export const DATA_FONT_PATTERNS: readonly RegExp[] = [
  /data:(font\/|application\/(x-)?font)/,
  /@font-face\s*\{[^}]*url\(\s*['"]?data:/,
];

/** The prefix the cloud refuses, wherever it appears in a path. */
const REFUSED_SEGMENT = '/__tower/';

/**
 * The status recorded for a request the browser abandoned before its answer came (nginx's "client
 * closed request"). The browser sees `ERR_ABORTED`, which is the page's doing, as when it navigates
 * away mid-request; it is not a proxy failure and never a 502.
 */
export const CLIENT_CLOSED_REQUEST = 499;

/** One request the stand-in received: its path as the browser sent it, and the status it answered. */
export interface StandInRequest {
  method: string;
  path: string;
  status: number;
}

export interface PrefixStandIn {
  /** The page's URL through the stand-in: `http://<host>:<port>/t/<tower>/`. */
  base: string;
  /** Every HTTP request, proxied or refused, once answered. */
  requests: StandInRequest[];
  /** Every WebSocket upgrade's path, proxied or refused. */
  upgrades: string[];
  /** Every path refused: outside the prefix, or under `/__tower/`. */
  refused: string[];
  close(): Promise<void>;
}

export interface PrefixStandInOptions {
  /** The Tower's port on loopback. */
  towerPort: number;
  /** The tower's name in the prefix. */
  tower: string;
  /** The host name the page is addressed by (default `localhost`); it must resolve to loopback. */
  host?: string;
  /** Stamp the tunnel client's marker on what it passes on, as Codev Cloud's tunnel does (default off). */
  tunnelMarker?: boolean;
  /** The content policy every answer carries (default {@link CLOUD_CSP}). */
  csp?: string;
}

/** Start the stand-in on a free loopback port. */
export async function startPrefixStandIn(options: PrefixStandInOptions): Promise<PrefixStandIn> {
  const prefix = `/t/${options.tower}`;
  const upstreamHost = `localhost:${options.towerPort}`;
  const requests: StandInRequest[] = [];
  const upgrades: string[] = [];
  const refused: string[] = [];
  const sockets = new Set<net.Socket>();

  /** The Tower's path for a browser path, or null when the cloud would refuse it. */
  const towerPath = (path: string): string | null => {
    if (!path.startsWith(`${prefix}/`)) return null;
    const stripped = path.slice(prefix.length);
    return stripped.startsWith(REFUSED_SEGMENT) ? null : stripped;
  };

  const server = http.createServer((req, res) => {
    const path = req.url ?? '/';
    const method = req.method ?? 'GET';
    const target = towerPath(path);
    if (target === null) {
      refused.push(path);
      requests.push({ method, path, status: 404 });
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('refused by the prefix stand-in');
      return;
    }
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: upstreamHost };
    delete headers[TUNNEL_MARKER];
    if (options.tunnelMarker) headers[TUNNEL_MARKER] = '1';
    const upstream = http.request({
      host: '127.0.0.1',
      port: options.towerPort,
      method,
      path: target,
      headers,
    }, (answer) => {
      const status = answer.statusCode ?? 502;
      requests.push({ method, path, status });
      res.writeHead(status, {
        ...answer.headers,
        'content-security-policy': options.csp ?? CLOUD_CSP,
        'x-frame-options': 'SAMEORIGIN',
      });
      answer.pipe(res);
    });
    let browserLeft = false;
    upstream.on('error', () => {
      // Destroyed below because the browser left first: that request was abandoned, not failed.
      if (browserLeft) {
        requests.push({ method, path, status: CLIENT_CLOSED_REQUEST });
        return;
      }
      requests.push({ method, path, status: 502 });
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end();
    });
    // A long answer (the event stream) ends when the browser goes.
    res.on('close', () => {
      if (!res.writableEnded) browserLeft = true;
      upstream.destroy();
    });
    req.pipe(upstream);
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    const path = req.url ?? '/';
    upgrades.push(path);
    const target = towerPath(path);
    if (target === null) {
      refused.push(path);
      client.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const upstream = net.connect(options.towerPort, '127.0.0.1', () => {
      const lines = [`${req.method ?? 'GET'} ${target} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        if (name.toLowerCase() === TUNNEL_MARKER) continue;
        lines.push(`${name}: ${name.toLowerCase() === 'host' ? upstreamHost : req.rawHeaders[i + 1]}`);
      }
      if (options.tunnelMarker) lines.push(`${TUNNEL_MARKER}: 1`);
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    base: `http://${options.host ?? 'localhost'}:${port}${prefix}/`,
    requests,
    upgrades,
    refused,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
