/**
 * Issue #2221: `afx tower stop` signals whatever `getProcessesOnPort` returns, and that included
 * any process with a UDP socket on the port: lsof's `-sTCP:LISTEN` filters TCP sockets only. The
 * unit suite's signal guard caught a test about to signal an unrelated process that way. Real
 * sockets of this process and a real lookup; it signals nothing.
 */

import { afterEach, describe, expect, it } from 'vitest';
import dgram from 'node:dgram';
import { once } from 'node:events';
import net from 'node:net';
import { getProcessesOnPort } from '../utils/port.js';

describe.skipIf(process.platform === 'win32')('the processes listening on a port (#2221)', () => {
  const close: Array<() => void> = [];
  afterEach(() => {
    for (const fn of close.splice(0)) fn();
  });

  it('do not include one with only a UDP socket on it', async () => {
    const socket = dgram.createSocket('udp4');
    close.push(() => socket.close());
    socket.bind(0, '127.0.0.1');
    await once(socket, 'listening');
    expect(getProcessesOnPort(socket.address().port)).not.toContain(process.pid);
  });

  it('include the one listening on it over TCP', async () => {
    const server = net.createServer();
    close.push(() => server.close());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    expect(getProcessesOnPort((server.address() as net.AddressInfo).port)).toContain(process.pid);
  });
});
