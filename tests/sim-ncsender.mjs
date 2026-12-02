// A simulated ncSender for testing the plugin without a machine.
//
// It serves a page that shows the plugin window the way ncSender does (the
// config.html fragment inside a dialog, with ncSender's colour variables),
// runs plugin/commands.js in a sandbox behind the same web addresses, and
// pretends to be a controller: it records every line the plugin sends and
// moves its position when it gets an X/Y jog.
//
// There is also a fake camera that streams one test picture as MJPEG.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.join(HERE, '..', 'plugin');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
const ID = MANIFEST.id;

export function startSim({ port = 8090, cameraPort = 81, frame = null } = {}) {
  const sim = {
    settings: {},                                   // what ncSender has saved for the plugin
    state: { connected: true, machineStatus: 'Idle', jobStatus: null, mpos: { x: 100, y: 100, z: -30 }, wco: { x: 0, y: 0, z: 0 } },
    sent: [],                                       // { line, shown }
    requests: 0,                                    // calls to /request
    streams: 0,                                     // open camera connections
    sandbox: null
  };

  function loadPlugin() {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'commands.js'), 'utf8').replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, '');
    const pluginContext = {
      log: () => { throw new Error('pluginContext.log crashes the packaged app'); },
      showNotice: () => {},
      getServerState: () => JSON.parse(JSON.stringify(sim.state)),
      sendCommand: (line, shown) => {
        sim.sent.push({ line, shown });
        const jog = /^\$J=G91 G21 X(-?[\d.]+) Y(-?[\d.]+) F\d+$/.exec(line);
        if (jog) { sim.state.mpos.x = Math.round((sim.state.mpos.x + Number(jog[1])) * 1000) / 1000; sim.state.mpos.y = Math.round((sim.state.mpos.y + Number(jog[2])) * 1000) / 1000; }
      }
    };
    const sandbox = { pluginContext, Date, JSON, Math, parseInt, parseFloat, isFinite, String, Object, Array, RegExp };
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox, { filename: 'commands.js' });
    sandbox.__raw = JSON.stringify(sim.settings);
    vm.runInContext('buildInitialConfig(JSON.parse(__raw))', sandbox);
    sim.sandbox = sandbox;
  }
  loadPlugin();

  const HOST_PAGE = `<!doctype html>
<html lang="en" data-theme="dark"><head><meta charset="utf-8"><title>ncSender (simulated)</title><link rel="icon" href="data:,">
<style>
  html[data-theme="dark"] { --color-surface: #161d24; --color-surface-muted: #1c252e; --color-text-primary: #e8edf2; --color-text-secondary: #9aa7b3; --color-border: #3a4652; --color-accent: #1abc9c; --page: #0d1217; }
  html[data-theme="light"] { --color-surface: #ffffff; --color-surface-muted: #f3f5f8; --color-text-primary: #1f2937; --color-text-secondary: #6b7280; --color-border: #d5dbe3; --color-accent: #0f9d82; --page: #e9edf2; }
  :root { --radius-small: 6px; }
  body { margin: 0; background: var(--page); font: 15px/1.4 system-ui, sans-serif; color: var(--color-text-primary); }
  .plugin-dialog { margin: 24px auto; width: fit-content; max-width: 96vw; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 10px; }
  .plugin-dialog-header { padding: 12px 16px; font-weight: 700; border-bottom: 1px solid var(--color-border); }
</style></head><body>
<div class="plugin-dialog" id="dialog"><div class="plugin-dialog-header">${MANIFEST.name}</div><div class="plugin-dialog-content" id="content"></div></div>
<script>
  window.ncSender = { getApiBaseUrl: function () { return ''; } };
  window.openPlugin = function () {
    return fetch('/api/plugins/${ID}/config-ui').then(function (r) { return r.text(); }).then(function (html) {
      var box = document.getElementById('content');
      box.innerHTML = html;
      // Scripts put in with innerHTML do not run; make them again, as ncSender does.
      Array.prototype.forEach.call(box.querySelectorAll('script'), function (old) {
        var s = document.createElement('script'); s.textContent = old.textContent; old.parentNode.replaceChild(s, old);
      });
    });
  };
  window.closePlugin = function () { document.getElementById('content').innerHTML = ''; };
  window.openPlugin();
</script></body></html>`;

  function json(res, code, body) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); }
  function readBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); }); }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(HOST_PAGE); return; }
    if (p === `/api/plugins/${ID}/config-ui`) {
      const html = fs.readFileSync(path.join(PLUGIN_DIR, MANIFEST.configUi), 'utf8')
        .replace(/__SERVER_PORT__/g, String(port)).replace(/__INITIAL_CONFIG__/g, JSON.stringify(sim.settings));
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return;
    }
    if (p === `/api/plugins/${ID}/settings` && req.method === 'GET') { json(res, 200, sim.settings); return; }
    if (p === `/api/plugins/${ID}/settings` && req.method === 'PUT') {
      try { sim.settings = JSON.parse(await readBody(req)); } catch (e) { json(res, 400, { error: 'Invalid settings' }); return; }
      setTimeout(loadPlugin, 120);                  // ncSender reloads the plugin script a moment after a save
      json(res, 200, { success: true }); return;
    }
    if (p === `/api/plugins/${ID}/request` && req.method === 'POST') {
      sim.requests++;
      sim.sandbox.__req = await readBody(req);
      const out = vm.runInContext("typeof onRequest === 'function' ? JSON.stringify(onRequest(JSON.parse(__req))) : undefined", sim.sandbox);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(out === undefined ? 'null' : out); return;
    }
    json(res, 404, { error: 'not found' });
  });

  // The fake camera: /stream as MJPEG, like the real firmware on port 81.
  const camera = http.createServer((req, res) => {
    if (!frame || !req.url.startsWith('/stream')) { res.writeHead(404); res.end(); return; }
    sim.streams++;
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=frame', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    const send = () => { res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`); res.write(frame); res.write('\r\n'); };
    send();
    const t = setInterval(send, 200);
    req.on('close', () => { clearInterval(t); sim.streams--; });
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => camera.listen(cameraPort, '127.0.0.1', () => resolve({
      sim, url: `http://127.0.0.1:${port}/`,
      setFrame: (f) => { frame = f; },
      restart: loadPlugin,
      close: () => new Promise((done) => { camera.closeAllConnections(); server.closeAllConnections(); camera.close(() => server.close(done)); })
    })));
  });
}

// Run it by hand:  node tests/sim-ncsender.mjs   then open http://127.0.0.1:8090/
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startSim().then((s) => console.log('Simulated ncSender on ' + s.url + ' (no camera picture when run by hand)'));
}
