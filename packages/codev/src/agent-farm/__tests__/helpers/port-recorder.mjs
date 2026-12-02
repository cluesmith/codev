/**
 * Spec 2041: loaded with `node --import <this file>` into an `afx` a test runs, it appends the
 * port of every TCP connection the process opens, one per line, to the file named by
 * `CODEV_TEST_PORT_LOG`. A test then proves which Towers the command contacted, and that the
 * default port was never one of them. Unix-socket and named-pipe connections are not TCP and
 * are not recorded.
 */

import fs from 'node:fs';
import net from 'node:net';

const log = process.env.CODEV_TEST_PORT_LOG;
if (!log) throw new Error('port-recorder: CODEV_TEST_PORT_LOG is not set');

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function recordedConnect(...args) {
  // `net.connect()` hands its normalized arguments over as one array: [options, callback].
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first !== null && typeof first === 'object' ? first : { port: first };
  if (options.path === undefined && options.port !== undefined) fs.appendFileSync(log, `${options.port}\n`);
  return connect.apply(this, args);
};
