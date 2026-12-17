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

// Where the camera window looks for firmware; the simulator points it at its own copy of that page.
export const FIRMWARE_SITE = 'https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/';

// A file with the head of a real firmware file (see firmware/main/cam_update_check.c) and a simulated checksum at its end.
export function makeFirmware({ version = '0.4', project = 'cnc_cam', min = 300, max = 399, chip = 0x0012, size = 300000, damaged = false } = {}) {
  const b = Buffer.alloc(size, 0x11);
  b[0] = 0xE9; b.writeUInt16LE(chip, 12); b.writeUInt16LE(min, 15); b.writeUInt16LE(max, 17); b.writeUInt32LE(0xABCD5432, 32);
  b.fill(0, 48, 112); b.write(version, 48, 'latin1'); b.write(project, 80, 'latin1');
  b[size - 1] = damaged ? 0x00 : 0x5A;
  return b;
}

export function startSim({ port = 8090, cameraPort = 81, cameraPagePort = 80, frame = null, cameraHost = '127.0.0.1', ncJog = false } = {}) {
  const sim = {
    settings: {},                                   // what ncSender has saved for the plugin
    state: { connected: true, machineStatus: 'Idle', jobStatus: null, mpos: { x: 100, y: 100, z: -30 }, wco: { x: 0, y: 0, z: 0 } },
    sent: [],                                       // { line, shown }
    requests: 0,                                    // calls to /request
    streams: 0,                                     // open camera connections
    sandbox: null,
    hasOverlay: true,                               // ncSender Pro's floating panel; false = an ncSender without it
    overlay: { shown: null, shape: null, calls: [] },
    // The camera's firmware, as camera firmware 0.3 reports and updates it (has: false = an older firmware without it).
    //   after: what the camera runs once it has restarted after an update: 'new', 'old' (it went back) or 'gone' (it never comes back)
    firmware: { has: true, version: '0.3', build: 'rev3', chipRevision: 301, possible: true, max: 4194304, running: 'ota_0', rebootMs: 2500, after: 'new', down: false, busy: false, uploads: [], asked: 0, hook: null },
    // The project's page on the internet with the list of firmware: manifest = an object, a string (sent as it is) or null (404); files by path.
    site: { manifest: null, files: {}, asked: [] },
    xio: { has: true, linked: true, outs: [0, 0, 0, 0], dr: 0, sends: [] },
    focus: { has: false, supported: true, state: 'focused', runs: 1, runMs: 1200, result: 'focused', calls: [], timer: null },
    hasStorage: true,                               // pluginContext.storage (one JSON value kept over restarts); false = an ncSender without it
    stored: null,
    closesPanelOnRestart: 800,                      // ms after a script restart at which a panel that was shown is closed (0 = never)
    restarts: 0,
    timers: [],
    // The camera's own picture settings, as camera firmware 0.2 keeps them (firmware: false = the first firmware, without them).
    picture: { firmware: true, red: 1000, blue: 1000, brightness: 0, exposure: 80, saved: null, calls: [] },
    step: 0,                                        // mm: the machine stops only at whole steps (0 = exactly where it was sent)
    streamFrozen: false,                            // the live picture stays open but no new frame comes
    cameraHung: false,                              // the camera's web address takes a request and never answers
    capture: null,                                  // async () => a JPEG for /api/capture_image; default: the stream's frame
    pictureHook: null,                              // async (url, res, cors) => true when it answered /api/picture itself (bad answers for the bug hunt)
    hook: null                                      // async (kind, req, res, body) => true when it answered itself; kind: 'request' (body = what was asked), 'settings-get', 'settings-put'
  };

  function loadPlugin() {
    const source = fs.readFileSync(path.join(PLUGIN_DIR, 'commands.js'), 'utf8').replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, '');
    // A reload stops the old script's timers, as ncSender does.
    sim.timers.forEach((t) => clearInterval(t)); sim.timers = [];
    sim.restarts++;
    // The worst an ncSender can do to the floating panel: close it a moment after the script restarted,
    // when the new script has already asked for it to be shown.
    if (sim.closesPanelOnRestart && sim.overlay.shown === true) {
      setTimeout(() => { sim.overlay.shown = false; sim.overlay.calls.push('closed by ncSender'); }, sim.closesPanelOnRestart);
    }
    const pluginContext = {
      storage: sim.hasStorage ? {
        get: () => (sim.stored === null ? null : JSON.parse(JSON.stringify(sim.stored))),
        set: (v) => { sim.stored = JSON.parse(JSON.stringify(v)); return true; }
      } : undefined,
      setInterval: (fn, ms) => { const t = setInterval(() => { try { fn(); } catch (e) { sim.timerError = String(e); } }, ms); sim.timers.push(t); return t; },
      overlay: sim.hasOverlay ? {
        show: () => { sim.overlay.shown = true; sim.overlay.calls.push('show'); },
        hide: () => { sim.overlay.shown = false; sim.overlay.calls.push('hide'); },
        set: (o) => { if (o && o.shape) sim.overlay.shape = o.shape; sim.overlay.calls.push('set'); }
      } : undefined,
      log: () => { throw new Error('pluginContext.log crashes the packaged app'); },
      showNotice: () => {},
      getServerState: () => JSON.parse(JSON.stringify(sim.state)),
      // The Wireless I/O board through ncSender's Wireless USB (sim.xio.has = false: an ncSender without it).
      dongle: sim.xio.has ? {
        send: (name, payload) => { sim.xio.sends.push(name + ' ' + payload); const m = /^out (\d) ([01])$/.exec(payload); if (name === 'xio' && m && sim.xio.linked) sim.xio.outs[+m[1]] = +m[2]; },
        getDevices: () => [{ name: 'xio', connected: sim.xio.linked, lastSeenMs: 300, lastMessage: 'status in0=0 ' + sim.xio.outs.map((v, n) => 'out' + n + '=' + v).join(' ') + (sim.xio.dr ? ' dr=' + sim.xio.dr.toString(16) : '') }]
      } : undefined,
      sendCommand: (line, shown) => {
        sim.sent.push({ line, shown });
        // G10 L20 P0 X[..] Y[..]: the present position gets these work coordinates (the controller is in mm here).
        const g10 = /^G10 L20 P0 X(\[[-+*/.\d\[\]#<>_a-z]+\]) Y(\[[-+*/.\d\[\]#<>_a-z]+\])$/.exec(line);
        if (g10) {
          const val = (e) => Function('"use strict"; return (' + e.replace(/#<_metric>/g, '1').replace(/\[/g, '(').replace(/\]/g, ')') + ');')();
          if (/^[-+*/.\d()\s]+$/.test(g10[1].replace(/#<_metric>/g, '1').replace(/\[/g, '(').replace(/\]/g, ')') + g10[2].replace(/#<_metric>/g, '1').replace(/\[/g, '(').replace(/\]/g, ')'))) {
            sim.state.wco = { x: Math.round((sim.state.mpos.x - val(g10[1])) * 1000) / 1000, y: Math.round((sim.state.mpos.y - val(g10[2])) * 1000) / 1000, z: sim.state.wco.z };
          }
        }
        const jog = /^\$J=G91 G21 X(-?[\d.]+) Y(-?[\d.]+) F\d+$/.exec(line);
        const jog1 = /^\$J=G91 G21 ([XY])(-?[\d.]+) F\d+$/.exec(line);
        if (jog1) { const k = jog1[1].toLowerCase(); sim.state.mpos[k] = Math.round((sim.state.mpos[k] + Number(jog1[2])) * 1000) / 1000; }
        const snap = () => { if (sim.step) for (const k of ['x', 'y']) sim.state.mpos[k] = Math.round(Math.round(sim.state.mpos[k] / sim.step) * sim.step * 1000) / 1000; };
        if (jog || jog1) setTimeout(snap, 0);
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

  // The page mirrors ncSender's own styles (theme.css, base.css and
  // PluginDialog.vue as of ncSender 2.0.x), because they reach into the plugin
  // window: every <button> gets ncSender's accent look, headings lose their top
  // margin, and the dialog box is held to 85% of the screen height.
  // "[data-v-sim]" stands in for Vue's scoped attribute, so the rules weigh the same.
  const HOST_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>ncSender (simulated)</title><link rel="icon" href="data:,">
<style>
  :root { color-scheme: light; --color-bg: #f7f9fc; --color-surface: #ffffff; --color-surface-muted: #eef2f6; --color-text-primary: #1e2a32; --color-text-secondary: #5e6b75; --color-border: rgba(20, 20, 20, 0.08); --color-accent: #1abc9c;
    --radius-medium: 16px; --radius-small: 10px; --gap-xs: 8px; --gap-sm: 16px; --gap-md: 24px; --gap-lg: 32px; --font-family: 'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
  body.theme-dark { --color-bg: #111720; --color-surface: #1a222e; --color-surface-muted: #202a38; --color-text-primary: #e6ecf2; --color-text-secondary: #93a2b4; --color-border: rgba(255, 255, 255, 0.04); }
  *, *::before, *::after { box-sizing: border-box; }
  * { -webkit-user-select: none; user-select: none; }
  input, textarea { -webkit-user-select: text; user-select: text; }
  html, body { height: 100%; }
  body { margin: 0; font-family: var(--font-family); background: var(--color-bg); color: var(--color-text-primary); -webkit-font-smoothing: antialiased; display: flex; flex-direction: column; }
  button { font-family: inherit; }
  :focus-visible { outline: 2px solid var(--color-accent); outline-offset: 4px; }
  select:not([multiple]):not([size]) { -webkit-appearance: none !important; appearance: none !important;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%2393a2b4' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") !important;
    background-repeat: no-repeat !important; background-position: right 12px center !important; background-size: 10px 6px !important; padding-right: 32px !important; cursor: pointer; }
  select option, select optgroup { background: var(--color-surface); color: var(--color-text-primary); }
  .plugin-dialog-backdrop[data-v-sim] { position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0, 0, 0, 0.5); display: flex; justify-content: center; align-items: center; z-index: 9999; }
  .plugin-dialog-container[data-v-sim] { background: var(--color-surface); border-radius: 16px; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.25), 0 0 0 1px rgba(255, 255, 255, 0.1); width: auto; min-width: 320px; max-height: 85vh; display: flex; flex-direction: column; overflow: hidden; }
  .plugin-dialog[data-v-sim] { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
  .plugin-dialog-header[data-v-sim] { display: flex; justify-content: space-between; align-items: center; padding: var(--gap-md); border-bottom: 1px solid var(--color-border); flex-shrink: 0; }
  .plugin-dialog-header[data-v-sim] h3 { margin: 0; font-size: 1.25rem; font-weight: 700; color: var(--color-text-primary); }
  .plugin-dialog-content[data-v-sim] { flex: 1; overflow-y: auto; display: flex; flex-direction: column; color: var(--color-text-primary); }
  .plugin-dialog-content[data-v-sim] h1, .plugin-dialog-content[data-v-sim] h2, .plugin-dialog-content[data-v-sim] h3, .plugin-dialog-content[data-v-sim] h4, .plugin-dialog-content[data-v-sim] h5, .plugin-dialog-content[data-v-sim] h6 { margin-top: 0; color: var(--color-text-primary); }
  .plugin-dialog-content[data-v-sim] p { margin: var(--gap-sm) 0; line-height: 1.5; }
  .plugin-dialog-content[data-v-sim] pre { background: var(--color-surface-muted); padding: var(--gap-sm); border-radius: var(--radius-small); overflow-x: auto; font-size: 0.85rem; }
  .plugin-dialog-content[data-v-sim] button { background: var(--color-accent); color: white; border: none; padding: var(--gap-sm) var(--gap-md); border-radius: var(--radius-small); cursor: pointer; font-weight: 500; transition: opacity 0.2s ease; }
  .plugin-dialog-content[data-v-sim] button:hover { opacity: 0.9; }
</style></head><body class="theme-dark">
<div id="app" style="flex:1;display:flex;align-items:center;justify-content:center;color:var(--color-text-secondary);opacity:.45;font-size:1.1rem">ncSender (simulated screen)</div>
<div class="plugin-dialog-backdrop" data-v-sim><div class="plugin-dialog-container" id="dialog" data-v-sim><div class="plugin-dialog" data-v-sim>
  <div class="plugin-dialog-header" data-v-sim><h3>${MANIFEST.name}</h3></div>
  <div class="plugin-dialog-content" id="content" data-v-sim></div>
</div></div></div>
${ncJog ? '<script src="/sim/nc-jog-standin.js"></script>' : ''}
<script>
  window.ncSender = { getApiBaseUrl: function () { return ''; } };
  window.openPlugin = function () {
    return fetch('/api/plugins/${ID}/config-ui').then(function (r) { return r.text(); }).then(function (html) {
      var box = document.getElementById('content');
      document.querySelector('.plugin-dialog-backdrop').style.display = '';
      box.innerHTML = html;
      // Scripts put in with innerHTML do not run; make them again, as ncSender does.
      Array.prototype.forEach.call(box.querySelectorAll('script'), function (old) {
        var s = document.createElement('script'); s.textContent = old.textContent; old.parentNode.replaceChild(s, old);
      });
    });
  };
  // ncSender takes the whole dialog, backdrop included, off the page when it closes.
  window.closePlugin = function () { document.getElementById('content').innerHTML = ''; document.querySelector('.plugin-dialog-backdrop').style.display = 'none'; };
  // ncSender closes the dialog when the plugin asks for it.
  window.addEventListener('message', function (ev) { if (ev.data && ev.data.type === 'close-plugin-dialog') { window.closedByPlugin = (window.closedByPlugin || 0) + 1; window.closePlugin(); } });
  window.openPlugin();
  // The floating panel, as ncSender Pro shows it: a frameless box in the bottom-right corner, cut to its "shape".
  var panel = null;
  setInterval(function () {
    fetch('/sim/overlay').then(function (r) { return r.json(); }).then(function (o) {
      if (o.shown && !panel) {
        panel = document.createElement('iframe');
        panel.id = 'floating-panel';
        panel.src = '/api/plugins/${ID}/overlay-page';
        panel.setAttribute('allowtransparency', 'true');
        panel.style.cssText = 'position:fixed;right:16px;bottom:16px;border:0;background:transparent;z-index:9000;width:' + o.width + 'px;height:' + o.height + 'px';
        document.body.appendChild(panel);
      }
      if (!o.shown && panel) { panel.remove(); panel = null; }
      if (panel) panel.style.clipPath = o.shape;
    }).catch(function () {});
  }, 300);
</script></body></html>`;

  function json(res, code, body) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); }
  function readBody(req) { return new Promise((resolve) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => resolve(b)); }); }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(HOST_PAGE); return; }
    if (p === '/sim/nc-jog-standin.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(fs.readFileSync(new URL('./nc-jog-standin.js', import.meta.url))); return; }
    if (p === `/api/plugins/${ID}/config-ui`) {
      const html = fs.readFileSync(path.join(PLUGIN_DIR, MANIFEST.configUi), 'utf8')
        .replace(/__SERVER_PORT__/g, String(port)).replace(/__INITIAL_CONFIG__/g, JSON.stringify(sim.settings))
        .split(FIRMWARE_SITE).join(`http://127.0.0.1:${port}/sim/firmware-site/`);
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return;
    }
    // The floating panel: its page, and where ncSender would put it (for the simulated screen).
    if (p === `/api/plugins/${ID}/overlay-page`) {
      const html = fs.readFileSync(path.join(PLUGIN_DIR, MANIFEST.overlay.page), 'utf8').replace(/__SERVER_PORT__/g, String(port)).replace(/__PLUGIN_ID__/g, ID);
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return;
    }
    if (p.startsWith('/sim/firmware-site/')) {
      const name = p.slice('/sim/firmware-site/'.length), cors = { 'Access-Control-Allow-Origin': '*' };
      sim.site.asked.push(name);
      if (name === 'manifest.json' && sim.site.manifest !== null) { res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(typeof sim.site.manifest === 'string' ? sim.site.manifest : JSON.stringify(sim.site.manifest)); return; }
      if (Object.prototype.hasOwnProperty.call(sim.site.files, name)) { res.writeHead(200, Object.assign({ 'Content-Type': 'application/octet-stream' }, cors)); res.end(sim.site.files[name]); return; }
      res.writeHead(404, cors); res.end('Not Found'); return;
    }
    if (p === '/sim/overlay') { json(res, 200, { shown: sim.overlay.shown === true, shape: sim.overlay.shape || MANIFEST.overlay.shape, width: MANIFEST.overlay.width, height: MANIFEST.overlay.height }); return; }
    const kind = p === `/api/plugins/${ID}/request` && req.method === 'POST' ? 'request' : p === `/api/plugins/${ID}/settings` ? (req.method === 'GET' ? 'settings-get' : req.method === 'PUT' ? 'settings-put' : '') : '';
    const asked = kind === 'request' ? await readBody(req) : null;
    if (kind && sim.hook && await sim.hook(kind, req, res, asked)) return;
    if (p === `/api/plugins/${ID}/settings` && req.method === 'GET') { json(res, 200, sim.settings); return; }
    if (p === `/api/plugins/${ID}/settings` && req.method === 'PUT') {
      try { sim.settings = JSON.parse(await readBody(req)); } catch (e) { json(res, 400, { error: 'Invalid settings' }); return; }
      setTimeout(loadPlugin, 120);                  // ncSender reloads the plugin script a moment after a save
      json(res, 200, { success: true }); return;
    }
    if (p === `/api/plugins/${ID}/request` && req.method === 'POST') {
      sim.requests++;
      sim.sandbox.__req = asked;
      const out = vm.runInContext("typeof onRequest === 'function' ? JSON.stringify(onRequest(JSON.parse(__req))) : undefined", sim.sandbox);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(out === undefined ? 'null' : out); return;
    }
    // plugin updates, as ncSender 2.0 answers them: check-update, update, and the job state
    if (p === `/api/plugins/${ID}/check-update`) { sim.updateChecks = (sim.updateChecks || 0) + 1; json(res, 200, sim.pluginUpdate || { hasUpdate: false, currentVersion: MANIFEST.version }); return; }
    if (p === `/api/plugins/${ID}/update` && req.method === 'POST') {
      sim.updateCalls = (sim.updateCalls || 0) + 1;
      setTimeout(() => sim.updateFails ? json(res, 400, { error: 'download failed' }) : json(res, 200, { success: true }), 1200); return;
    }
    if (p === '/api/server-state' && sim.stateDown) { res.writeHead(500); res.end('busy'); return; }
    if (p === '/api/server-state') { json(res, 200, { jobLoaded: sim.job || sim.program ? { status: sim.job || 'idle', filename: sim.program ? sim.program.name : '' } : null }); return; }
    // The loaded program, as ncSender keeps it: download it, or load a new one in its place (Trace and Align).
    if (p === '/api/gcode-files/current/download') {
      if (!sim.program) { res.writeHead(404); res.end('No file loaded'); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(sim.program.text); return;
    }
    if (p === '/api/gcode-files/load-temp' && req.method === 'POST') {
      let body = ''; req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let b = null; try { b = JSON.parse(body); } catch (e) { b = null; }
        if (!b || typeof b.content !== 'string' || typeof b.filename !== 'string') { res.writeHead(400); res.end('Content and filename are required'); return; }
        sim.loads = (sim.loads || []).concat([{ name: b.filename, text: b.content }]);
        sim.program = { name: b.filename, text: b.content };
        json(res, 200, { success: true });
      });
      return;
    }
    json(res, 404, { error: 'not found' });
  });

  // The fake camera: /stream as MJPEG, like the real firmware on port 81.
  const camera = http.createServer((req, res) => {
    if (sim.firmware.down) { req.socket.destroy(); return; }      // the camera is restarting
    if (!frame || !req.url.startsWith('/stream')) { res.writeHead(404); res.end(); return; }
    // As camera firmware 0.2 and newer answers when 4 viewers watch already.
    if (sim.streamFull) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }); res.end('Too many viewers are watching the camera. Close one and try again.'); return; }
    sim.streams++;
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=frame', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    const send = () => { if (sim.streamFrozen) return; res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`); res.write(frame); res.write('\r\n'); };
    send();
    const t = setInterval(send, 200);
    req.on('close', () => { clearInterval(t); sim.streams--; });
  });

  // The fake camera's page server (port 80 on the real one): snapshots and, from firmware 0.2, /api/picture.
  // It answers like firmware/main/cam_picture.c in the cnc-spindle-cam project.
  const cameraPage = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    if (sim.cameraHung) return;
    if (url.pathname === '/api/capture_image') {
      // As the real firmware: the query has to be exactly source=0, anything else and it drops the connection.
      if (url.search !== '?source=0') { req.socket.destroy(); return; }
      const jpeg = sim.capture ? await sim.capture(sim.picture) : frame;
      if (!jpeg) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, Object.assign({ 'Content-Type': 'image/jpeg;name=image0.jpg' }, sim.picture.firmware ? cors : {})); res.end(jpeg); return;
    }
    // ---- autofocus, as camera firmware 0.5 does it (has: false = a firmware without it: 404) ----
    // A camera on firmware 0.5 or newer always has the address; without focus.has it answers as its board does.
    if (url.pathname === '/api/focus' && (sim.focus.has || (sim.firmware.has && parseFloat(sim.firmware.version) >= 0.5))) {
      const f = sim.focus, run = url.searchParams.get('run') === '1';
      if (!f.has) f.supported = sim.firmware.chip === 'ESP32-S3';
      f.calls.push(url.search.slice(1));
      let started = null;
      if (run) {
        started = f.supported && f.result !== 'refuse';
        if (started) { f.state = 'focusing'; clearTimeout(f.timer); f.timer = setTimeout(() => { if (f.result !== 'never') { f.state = f.result; f.runs++; } }, f.runMs); }
      }
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
      res.end(JSON.stringify({ ok: true, supported: f.supported, state: f.supported ? f.state : 'none', runs: f.runs, started }));
      return;
    }
    if (url.pathname === '/api/picture' && sim.pictureHook && await sim.pictureHook(url, res, cors)) return;
    if (url.pathname === '/api/picture' && sim.picture.firmware) {
      const pic = sim.picture, q = url.searchParams, clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const num = (k) => (q.has(k) && /^-?\d+$/.test(q.get(k)) ? parseInt(q.get(k), 10) : null);
      if (url.search) pic.calls.push(url.search.slice(1));
      let save = num('save') === 1;
      if (num('reset') === 1) { pic.red = 1000; pic.blue = 1000; pic.brightness = 0; pic.exposure = 80; save = true; }
      else {
        if (num('red') !== null) pic.red = clamp(num('red'), 300, 3999);
        if (num('blue') !== null) pic.blue = clamp(num('blue'), 300, 3999);
        if (num('brightness') !== null) pic.brightness = clamp(num('brightness'), -100, 100);
        if (num('exposure') !== null) pic.exposure = clamp(num('exposure'), 2, 235);
      }
      if (save) pic.saved = { red: pic.red, blue: pic.blue, brightness: pic.brightness, exposure: pic.exposure };
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
      res.end(JSON.stringify({ ok: true, firmware: '0.2', red: pic.red, blue: pic.blue, brightness: pic.brightness, exposure: pic.exposure,
        applied: { whiteBalance: true, brightness: true, exposure: true }, saved: save ? true : null,
        limits: { gain: [300, 3999], brightness: [-100, 100], exposure: [2, 235] }, neutral: { red: 1000, blue: 1000, brightness: 0, exposure: 80 } }));
      return;
    }
    // ---- firmware over Wi-Fi, as camera firmware 0.3 does it ----
    const fwm = sim.firmware;
    if (url.pathname === '/api/firmware' || url.pathname === '/api/update') {
      if (fwm.down) { req.socket.destroy(); return; }             // the camera is restarting
      if (fwm.hook && await fwm.hook(req, res, url, cors)) return;
    }
    if (url.pathname === '/api/firmware' && fwm.has) {
      fwm.asked++;
      res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
      res.end(JSON.stringify({ ok: true, firmware: fwm.version, project: 'cnc_cam', build: fwm.build, chip: fwm.chip || 'ESP32-P4', chipRevision: fwm.chipRevision, chipSleeps: fwm.chip === 'ESP32-S3' && parseFloat(fwm.version) >= 0.6,
        update: { possible: fwm.possible, max: fwm.possible ? fwm.max : 0, running: fwm.running, next: fwm.possible ? (fwm.running === 'ota_0' ? 'ota_1' : 'ota_0') : '', unconfirmed: false, busy: fwm.busy } }));
      return;
    }
    if (url.pathname === '/api/update' && fwm.has) {
      const origin = req.headers.origin || '';
      const own = { 'Access-Control-Allow-Origin': origin || '*', Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
      if (req.method === 'OPTIONS') {
        res.writeHead(204, Object.assign({ 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-CncCam-Update', 'Access-Control-Max-Age': '600' }, own)); res.end(); return;
      }
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const refuse = (code, error) => { res.writeHead(code, own); res.end(JSON.stringify({ ok: false, error })); };
      const text = (at) => { let e = at; while (e < at + 32 && body[e] >= 0x20 && body[e] < 0x7f) e++; return body.toString('latin1', at, e); };
      fwm.uploads.push({ bytes: body.length, marked: req.headers['x-cnccam-update'] || null, version: body.length >= 288 ? text(48) : '' });
      if (req.headers['x-cnccam-update'] !== '1') return refuse(403, 'The request is not marked as a firmware update.');
      if (fwm.busy) return refuse(409, 'An update is already running.');
      if (!fwm.possible) return refuse(409, 'This camera has one firmware slot only. Flash it once by USB with the camera flasher; after that it updates over Wi-Fi.');
      if (body.length === 0) return refuse(400, 'The file is empty.');
      if (body.length > fwm.max) return refuse(400, 'The file is larger than the space for firmware on the camera.');
      if (body.length < 288) return refuse(400, 'This is not a firmware file (it is too small).');
      if (body[0] !== 0xE9 || body.readUInt32LE(32) !== 0xABCD5432) return refuse(400, 'This is not a firmware file. Use the file named app.bin.');
      const s3 = (fwm.chip || 'ESP32-P4') === 'ESP32-S3';         // the ESP32-S3 camera board checks for its own chip
      if (body.readUInt16LE(12) !== (s3 ? 0x0009 : 0x0012)) return refuse(400, 'This firmware is for another kind of chip, not the ' + (s3 ? 'ESP32-S3' : 'ESP32-P4') + '.');
      if (text(80) !== 'cnc_cam') return refuse(400, 'This firmware is for another device, not the CNC spindle camera.');
      if (fwm.chipRevision < body.readUInt16LE(15)) return refuse(400, 'This firmware is for a newer chip revision than this camera has. Use the other file (for chip revisions older than v3.0).');
      if (fwm.chipRevision > body.readUInt16LE(17)) return refuse(400, 'This firmware is for an older chip revision than this camera has. Use the other file (for chip revision v3.0 or newer).');
      if (body[body.length - 1] !== 0x5A) return refuse(400, 'The file arrived damaged or is not complete. The camera keeps its firmware. Try again.');   // the simulated checksum
      const slot = fwm.running === 'ota_0' ? 'ota_1' : 'ota_0', version = text(48);
      fwm.busy = true;
      res.writeHead(200, own); res.end(JSON.stringify({ ok: true, bytes: body.length, version, slot, restartInMs: 300 }));
      setTimeout(() => {                                          // the camera restarts: no picture, no answers
        fwm.down = true; fwm.busy = false;
        camera.closeAllConnections();
        if (fwm.after === 'gone') return;
        setTimeout(() => { if (fwm.after === 'new') { fwm.version = version; fwm.running = slot; } fwm.down = false; }, fwm.rebootMs);
      }, 300);
      return;
    }
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<h1>Simulated camera</h1>'); return; }
    res.writeHead(404); res.end();                  // the first firmware: no /api/picture
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => cameraPage.listen(cameraPagePort, cameraHost, () => camera.listen(cameraPort, cameraHost, () => resolve({
      sim, url: `http://127.0.0.1:${port}/`,
      setFrame: (f) => { frame = f; },
      restart: loadPlugin,
      close: () => new Promise((done) => { sim.timers.forEach((t) => clearInterval(t)); sim.timers = []; camera.closeAllConnections(); cameraPage.closeAllConnections(); server.closeAllConnections(); cameraPage.close(); camera.close(() => server.close(done)); })
    }))));
  });
}

// Run it by hand:  node tests/sim-ncsender.mjs   then open http://127.0.0.1:8090/
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startSim().then((s) => console.log('Simulated ncSender on ' + s.url + ' (no camera picture when run by hand)'));
}
