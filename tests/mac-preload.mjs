// On a Mac only 127.0.0.1 exists and ports under 1024 may be taken, while the tests give each simulated camera its
// own address (127.0.0.2 and so on, ports 80 and 81) as on a real network. This maps each of them to a free port.
//   NODE_OPTIONS="--import $PWD/tests/mac-preload.mjs" npm run test:all
// OFF moves all ports (default 23000). CHROME names the browser.
import http from 'node:http';
import net from 'node:net';
import puppeteer from 'puppeteer-core';
const OFF = +(process.env.OFF || 23000);
const map = (ip, port) => OFF + (+ip.split('.')[3]) * 100 + port;
const orig = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, ...r) {
  if (typeof port === 'number' && typeof host === 'string' && /^127\.0\.0\.\d+$/.test(host) && (port < 1024 || host !== '127.0.0.1')) { port = map(host, port); host = '127.0.0.1'; }
  return orig.call(this, port, host, ...r);
};
const rules = [];
for (let x = 1; x < 20; x++) for (const p of [80, 81]) rules.push(`MAP 127.0.0.${x}:${p} 127.0.0.1:${map('127.0.0.' + x, p)}`);
for (const p of [80, 81]) rules.push(`MAP localhost:${p} 127.0.0.1:${map('127.0.0.1', p)}`);
const launch = puppeteer.launch.bind(puppeteer);
puppeteer.launch = (o = {}) => launch({ ...o, executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: [...(o.args || []), '--host-resolver-rules=' + rules.join(','), '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] });
