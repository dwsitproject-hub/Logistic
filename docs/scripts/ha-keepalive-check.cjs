#!/usr/bin/env node
/**
 * Measures how long a backend keeps an IDLE keep-alive connection open (HA, guideline v4 "proxy keepalive shorter than the server's").
 *
 * It opens one raw TCP connection, sends one GET /health/live with keep-alive, then does nothing and times how long until the server closes the socket.
 * Node closes at HTTP_KEEPALIVE_TIMEOUT_MS (plus up to ~1 s on some versions), so with 90000 the answer is 90 s on Node 20 (65000 measured as 65.0 s in the Zone B pilot); without the setting it is 5-6 s.
 * The default window is 85..95 s: the backend must outlast the ALB's 75 s idle timeout, so the ALB is the side that closes.
 *
 *   node ha-keepalive-check.cjs --url=http://172.28.96.51:15051                (waits up to 110 s; expects 85..95 s)
 *   node ha-keepalive-check.cjs --url=http://127.0.0.1:5001 --min=60 --max=75    (for a backend still on 65000)
 *
 * From the Zone B BE host, with Docker only:
 *   docker run --rm --network host -v /opt/klip-pilot-src/docs/scripts:/s:ro node:20-alpine node /s/ha-keepalive-check.cjs --url=http://127.0.0.1:15051
 *
 * Exit code 0 = closed inside [min, max]; 1 = closed outside it, or never closed; 2 = could not connect.
 */
const net = require('net');
const { URL } = require('url');

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};

const target = new URL(arg('url', 'http://127.0.0.1:5001'));
const minSec = Number(arg('min', '85'));
const maxSec = Number(arg('max', '95'));
const giveUpSec = Number(arg('wait', String(Math.ceil(maxSec + 15))));
const path = arg('path', '/health/live');

const socket = net.connect(Number(target.port || 80), target.hostname);
let answeredAt = 0;
let firstLine = '';
const giveUp = setTimeout(() => {
  console.log(`FAIL  the connection was still open after ${giveUpSec} s (expected it to close between ${minSec} and ${maxSec} s)`);
  socket.destroy();
  process.exit(1);
}, giveUpSec * 1000);

socket.on('connect', () => {
  socket.write(`GET ${path} HTTP/1.1\r\nHost: ${target.host}\r\nConnection: keep-alive\r\n\r\n`);
});
socket.on('data', (chunk) => {
  if (!answeredAt) {
    answeredAt = Date.now();
    firstLine = chunk.toString('latin1').split('\r\n')[0];
    console.log(`answered: ${firstLine}; now idle, waiting for the server to close (up to ${giveUpSec} s) ...`);
  }
});
socket.on('end', () => {
  clearTimeout(giveUp);
  if (!answeredAt) {
    console.log('FAIL  the server closed the connection without answering');
    process.exit(1);
  }
  const sec = (Date.now() - answeredAt) / 1000;
  const ok = sec >= minSec && sec <= maxSec;
  console.log(`${ok ? 'PASS' : 'FAIL'}  idle connection closed by the server after ${sec.toFixed(1)} s (expected ${minSec}..${maxSec} s)`);
  process.exit(ok ? 0 : 1);
});
socket.on('error', (err) => {
  clearTimeout(giveUp);
  console.log(`ERROR  ${err.code || err.message} (${target.host})`);
  process.exit(2);
});
