// Experiment 2122, trial safety proof: loaded into node with --import before afx runs.
//
// - Every file write, create, rename, delete or permission change made through node's fs (sync,
//   callback, promise and stream forms) is logged with its absolute path.
// - Every native addon load (process.dlopen) is logged: native code writes files without fs.
// - Every child process is logged and refused (the process exits): its writes would be unseen.
// - Every network connection is checked before it is made. Destinations in C2122_ALLOW
//   ("host:port,host:port") go ahead and are logged; any other is logged and the process exits
//   at once, before the connection is attempted. With C2122_ALLOW empty, the first network call
//   of any kind ends the run.
//
// The log is JSON lines in C2122_TRACE.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const LOG = process.env.C2122_TRACE;
if (!LOG) throw new Error('trace-preload: C2122_TRACE is not set');
const ALLOW = new Set((process.env.C2122_ALLOW || '').split(',').map((s) => s.trim()).filter(Boolean));
const appendSync = fs.appendFileSync.bind(fs);
const exit = process.exit.bind(process);

function log(entry) {
  appendSync(LOG, JSON.stringify({ t: Date.now(), pid: process.pid, ...entry }) + '\n');
}
function abs(p) {
  if (p === undefined || p === null) return String(p);
  if (typeof p === 'number') return `fd:${p}`;
  const s = p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString() : String(p);
  return path.resolve(s);
}
log({ kind: 'start', argv: process.argv.slice(1), cwd: process.cwd(), env: {
  HOME: process.env.HOME, CODEV_AGENT_FARM_DIR: process.env.CODEV_AGENT_FARM_DIR ?? null,
  CODEV_TOWER_PORT: process.env.CODEV_TOWER_PORT ?? null, CODEVOS_URL: process.env.CODEVOS_URL ?? null,
}, allow: [...ALLOW] });

// ---- files ----
const WRITE_FLAGS = /[wa+]/;
function isWriteOpen(flags) {
  if (flags === undefined || flags === null) return false;
  if (typeof flags === 'number') return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_TRUNC)) !== 0;
  return WRITE_FLAGS.test(String(flags));
}
const ONE_PATH = ['writeFile', 'appendFile', 'mkdir', 'rm', 'rmdir', 'unlink', 'chmod', 'lchmod', 'chown', 'lchown', 'truncate', 'utimes', 'lutimes', 'mkdtemp'];
const TWO_PATHS = ['rename', 'copyFile', 'cp', 'symlink', 'link'];

function wrapApi(target, name, form, describe) {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function traced(...args) {
    const d = describe(args);
    if (d) log({ kind: 'fs', op: `${form}${name}`, ...d });
    return original.apply(this, args);
  };
}
for (const name of ONE_PATH) {
  const d = (args) => (args[0] === LOG ? null : { path: abs(args[0]) });
  wrapApi(fs, `${name}Sync`, '', d);
  wrapApi(fs, name, '', d);
  wrapApi(fs.promises, name, 'promises.', d);
}
for (const name of TWO_PATHS) {
  const d = (args) => ({ path: abs(args[1]), from: abs(args[0]) });
  wrapApi(fs, `${name}Sync`, '', d);
  wrapApi(fs, name, '', d);
  wrapApi(fs.promises, name, 'promises.', d);
}
for (const [target, name, form] of [[fs, 'openSync', ''], [fs, 'open', ''], [fs.promises, 'open', 'promises.']]) {
  wrapApi(target, name, form, (args) => (isWriteOpen(args[1]) && args[0] !== LOG ? { path: abs(args[0]), flags: String(args[1]) } : null));
}
wrapApi(fs, 'createWriteStream', '', (args) => ({ path: abs(args[0]) }));
syncBuiltinESMExports();

// ---- native code and child processes ----
const dlopen = process.dlopen;
process.dlopen = function tracedDlopen(module, filename, ...rest) {
  log({ kind: 'dlopen', path: abs(filename) });
  return dlopen.call(this, module, filename, ...rest);
};
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const original = childProcess[name];
  childProcess[name] = function refused(...args) {
    log({ kind: 'child-process-refused', op: name, command: String(args[0]) });
    exit(98);
    return original; // unreachable
  };
}
syncBuiltinESMExports();

// ---- network ----
function destination(args) {
  const a = args[0];
  if (Array.isArray(a)) return destination(a);
  if (a && typeof a === 'object') {
    if (a.path) return `unix:${a.path}`;
    return `${a.host ?? a.hostname ?? 'localhost'}:${a.port}`;
  }
  if (typeof a === 'number' || /^\d+$/.test(String(a))) return `${typeof args[1] === 'string' ? args[1] : 'localhost'}:${a}`;
  return `unix:${a}`;
}
function gate(where, dest) {
  if (ALLOW.has(dest)) { log({ kind: 'net-allowed', via: where, dest }); return; }
  log({ kind: 'net-blocked-before-connect', via: where, dest });
  exit(97);
}
const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function tracedConnect(...args) {
  gate('net.Socket.connect', destination(args));
  return socketConnect.apply(this, args);
};
const tlsConnect = tls.connect;
tls.connect = function tracedTls(...args) {
  gate('tls.connect', destination(args));
  return tlsConnect.apply(this, args);
};
const createSocket = dgram.createSocket;
dgram.createSocket = function refusedUdp(...args) {
  log({ kind: 'net-blocked-before-connect', via: 'dgram.createSocket', dest: 'udp' });
  exit(97);
  return createSocket; // unreachable
};
const realFetch = globalThis.fetch;
globalThis.fetch = function tracedFetch(input, init) {
  const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  gate('fetch', `${u.hostname}:${port}`);
  log({ kind: 'fetch', method: init?.method ?? 'GET', url: `${u.protocol}//${u.host}${u.pathname}` });
  return realFetch(input, init);
};
syncBuiltinESMExports();
process.on('exit', (code) => log({ kind: 'exit', code }));
