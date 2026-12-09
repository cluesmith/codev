// Experiment 2122, trial safety proof: a stand-in for Codev Cloud on 127.0.0.1, so the whole
// connect / disconnect flow can run without leaving this machine.
//
// It is the repository's own MockTunnelServer (the tunnel protocol and the registration redeem
// route, from packages/codev/src/agent-farm/__tests__/helpers) plus the three routes the flow
// also calls: device sign-in (start, token) and deregister. Every request is logged.
//
//   npx tsx stand-in-cloud.mts <port-file> <request-log>
//
// Writes its port to <port-file> once listening, runs until killed.
import fs from 'node:fs';
import type http from 'node:http';
import { MockTunnelServer } from '../../../../../packages/codev/src/agent-farm/__tests__/helpers/mock-tunnel-server.js';

const [portFile, requestLog] = process.argv.slice(2);
if (!portFile || !requestLog) throw new Error('usage: stand-in-cloud.mts <port-file> <request-log>');

const TOWER_ID = 'proof-tower-id';
const API_KEY = 'ctk_proofstandin0000';
const NAME = 'codev-trial';

const server = new MockTunnelServer({
  acceptKey: API_KEY,
  towerId: TOWER_ID,
  slug: NAME,
  name: NAME,
  redeemResponse: { towerId: TOWER_ID, apiKey: API_KEY, slug: NAME, name: NAME },
});
await server.start();

// Put the extra routes in front of the mock's own request handler.
const httpServer = (server as unknown as { httpServer: http.Server }).httpServer;
const mockHandler = httpServer.listeners('request')[0] as (req: http.IncomingMessage, res: http.ServerResponse) => void;
httpServer.removeAllListeners('request');
httpServer.on('request', (req, res) => {
  fs.appendFileSync(requestLog, JSON.stringify({ t: Date.now(), method: req.method, url: req.url }) + '\n');
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'POST' && req.url === '/api/towers/register/device') {
    req.resume();
    return json(200, {
      deviceCode: 'proof-device-code',
      userCode: 'PROO-FCOD',
      verificationUri: `http://127.0.0.1:${server.port}/device`,
      verificationUriComplete: `http://127.0.0.1:${server.port}/device?code=PROO-FCOD`,
      expiresIn: 120,
      interval: 1,
    });
  }
  if (req.method === 'POST' && req.url === '/api/towers/register/device/token') {
    req.resume();
    return json(200, { token: 'proof-registration-token' });
  }
  if (req.method === 'DELETE' && req.url === `/api/towers/${TOWER_ID}`) {
    req.resume();
    res.writeHead(204);
    return res.end();
  }
  return mockHandler(req, res);
});

fs.writeFileSync(portFile, String(server.port));
process.on('SIGTERM', () => { void server.stop().then(() => process.exit(0)); });
setInterval(() => {}, 1 << 30);
