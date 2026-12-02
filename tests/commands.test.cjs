/* Runs plugin/commands.js the way ncSender does (one script, a pluginContext
   global) against a fake host. Usage: node tests/commands.test.cjs */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const PLUGIN_DIR = path.join(__dirname, '..', 'plugin');
const RAW_SOURCE = fs.readFileSync(path.join(PLUGIN_DIR, 'commands.js'), 'utf8');
const SOURCE = RAW_SOURCE.replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, '');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8'));

const IDLE = { connected: true, machineStatus: 'Idle', jobStatus: null, mpos: { x: 300, y: 200, z: -10 }, wco: { x: 0, y: 0, z: 0 } };
const CALIBRATED = { offset: { x: 40, y: -20, z: -10, at: 1700000000000 } };

function boot(saved, state, opts) {
  opts = opts || {};
  const h = {
    timers: [],               // functions the plugin gave to setInterval
    panel: [],                // calls to the floating panel: 'show', 'hide', 'set <shape>'
    now: 1000000,
    sent: [],                 // { line, shown } the plugin sent to the controller
    notices: [],
    state: state === undefined ? Object.assign({}, IDLE) : state,
    stateThrows: false
  };
  const pluginContext = {
    log: () => { throw new Error('pluginContext.log must never be called: it crashes the packaged app'); },
    showNotice: (title, message, details) => h.notices.push({ title, message, details }),
    sendCommand: (line, shown) => { h.sent.push({ line, shown }); },
    getServerState: () => { if (h.stateThrows) throw new Error('host fault'); return h.state === null ? null : JSON.parse(JSON.stringify(h.state)); },
    setInterval: (fn, ms) => { h.timers.push({ fn, ms }); return h.timers.length; }
  };
  if (!opts.noOverlay) pluginContext.overlay = { show: () => h.panel.push('show'), hide: () => h.panel.push('hide'), set: (o) => h.panel.push('set ' + (o && o.shape)) };
  if (opts.noTimer) delete pluginContext.setInterval;
  const sandbox = { pluginContext, Date: { now: () => h.now }, JSON, Math, parseInt, parseFloat, isFinite, String, Object, Array, RegExp };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'commands.js' });
  // Like the host: buildInitialConfig(saved settings) once at load.
  h.cfg = JSON.parse(vm.runInContext('JSON.stringify(buildInitialConfig(' + JSON.stringify(saved === undefined ? null : saved) + '))', sandbox));
  // Like the host: JSON in, JSON out.
  h.ask = (req) => JSON.parse(vm.runInContext('JSON.stringify(onRequest(' + JSON.stringify(req === undefined ? null : req) + '))', sandbox));
  h.tick = () => h.timers.forEach((t) => vm.runInContext('1', sandbox) && t.fn());
  h.build = (raw) => JSON.parse(vm.runInContext('JSON.stringify(buildInitialConfig(' + JSON.stringify(raw) + '))', sandbox));
  return h;
}

// What grblHAL makes of one word such as X[0+40.000/[25.4-24.4*#<_metric>]].
function evalWord(line, axis, metric) {
  const m = new RegExp(axis + '(\\[[^ ]+\\])').exec(line);
  assert.ok(m, 'no ' + axis + ' word in: ' + line);
  const expr = m[1].replace(/#<_metric>/g, metric ? '1' : '0').replace(/\[/g, '(').replace(/\]/g, ')');
  assert.ok(/^[0-9+\-*/().]+$/.test(expr), 'unexpected characters in expression: ' + expr);
  return Function('"use strict"; return ' + expr + ';')();
}

const ZERO_LINE = /^G10 L20 P0 X\[0[+-]\d+\.\d{3}\/\[25\.4-24\.4\*#<_metric>\]\] Y\[0[+-]\d+\.\d{3}\/\[25\.4-24\.4\*#<_metric>\]\]$/;
const MOVE_LINE = /^\$J=G91 G21 X-?\d+\.\d{3} Y-?\d+\.\d{3} F1500$/;

const BLOCKED_STATES = [
  ['not connected', { connected: false, machineStatus: 'Idle', jobStatus: null, mpos: { x: 0, y: 0, z: 0 } }, /not connected/],
  ['job running', Object.assign({}, IDLE, { machineStatus: 'Run', jobStatus: 'running' }), /job is running or paused/],
  ['job running but idle between lines', Object.assign({}, IDLE, { jobStatus: 'running' }), /job is running or paused/],
  ['job paused', Object.assign({}, IDLE, { machineStatus: 'Hold:0', jobStatus: 'paused' }), /job is running or paused/],
  ['jogging', Object.assign({}, IDLE, { machineStatus: 'Jog' }), /must be idle/],
  ['running a typed command', Object.assign({}, IDLE, { machineStatus: 'Run' }), /must be idle/],
  ['feed hold', Object.assign({}, IDLE, { machineStatus: 'Hold:1' }), /must be idle/],
  ['alarm', Object.assign({}, IDLE, { machineStatus: 'Alarm' }), /must be idle/],
  ['door open', Object.assign({}, IDLE, { machineStatus: 'Door:0' }), /must be idle/],
  ['homing', Object.assign({}, IDLE, { machineStatus: 'Home' }), /must be idle/],
  ['tool change', Object.assign({}, IDLE, { machineStatus: 'Tool' }), /must be idle/],
  ['status unknown', Object.assign({}, IDLE, { machineStatus: '' }), /must be idle/],
  ['no state from the host', null, /not connected/]
];

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

// ---- the file itself ---------------------------------------------------------

test('commands.js is ES5 (parses with acorn at ecmaVersion 5)', () => {
  const acorn = require('acorn');
  acorn.parse(SOURCE, { ecmaVersion: 5, sourceType: 'script' });
});

test('commands.js never calls pluginContext.log', () => {
  assert.ok(!/pluginContext\s*\.\s*log\s*\(/.test(RAW_SOURCE), 'pluginContext.log( found');
  const h = boot(CALIBRATED);
  h.ask({ action: 'status' }); h.ask({ action: 'zero', target: 'crosshair' }); h.now += 5000; h.ask({ action: 'move', target: 'tool' });
});

test('the plugin has no command hook, so it cannot block a job', () => {
  assert.ok(!/function\s+onBeforeCommand/.test(RAW_SOURCE));
  assert.deepStrictEqual(MANIFEST.events, ['background']);
});

test('the only timer shows or hides the floating window; it never sends to the machine', () => {
  const code = RAW_SOURCE.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.strictEqual((code.match(/setInterval/g) || []).length, 2, 'one guarded setInterval call');   // "if (x.setInterval) x.setInterval(...)"
  assert.ok(!/setTimeout/.test(code));
  for (const [name, state] of [['idle', IDLE]].concat(BLOCKED_STATES.map((b) => [b[0], b[1]]))) {
    const h = boot(Object.assign({ float: true }, CALIBRATED), state);
    assert.strictEqual(h.timers.length, 1, name);
    for (let i = 0; i < 50; i++) { h.now += 500; h.tick(); }
    assert.deepStrictEqual(h.sent, [], name + ': the timer sent a command');
    assert.deepStrictEqual(h.notices, [], name);
  }
});

test('floating window: off by default and hidden; switched on it is shaped and shown, once', () => {
  const off = boot(CALIBRATED);
  assert.strictEqual(off.cfg.float, false);
  assert.deepStrictEqual(off.panel, [], 'nothing before the first tick');
  off.tick(); off.tick(); off.tick();
  assert.deepStrictEqual(off.panel, ['hide']);
  const on = boot({ float: true, floatSize: 400 });
  on.tick(); on.tick(); on.tick();
  assert.deepStrictEqual(on.panel, ['set inset(135px 0px 0px 240px round 10px)', 'show']);
  assert.strictEqual(MANIFEST.overlay.shape, 'inset(135px 0px 0px 240px round 10px)', 'the manifest starts with the default size');
});

test('floating window: the shape is the picture, 16:9, in the bottom-right of the 640 x 360 box', () => {
  assert.deepStrictEqual([MANIFEST.overlay.width, MANIFEST.overlay.height, MANIFEST.overlay.frame, MANIFEST.overlay.corner], [640, 360, false, 'bottom-right']);
  for (const [size, w] of [[240, 240], [280, 280], [400, 400], [520, 520], [640, 640], [100, 240], [9999, 640], ['abc', 400], [333.4, 333]]) {
    const h = boot({ float: true, floatSize: size });
    assert.strictEqual(h.cfg.floatSize, w);
    h.tick();
    const m = /^set inset\((\d+)px 0px 0px (\d+)px round 10px\)$/.exec(h.panel[0]);
    assert.ok(m, h.panel[0]);
    assert.strictEqual(640 - Number(m[2]), w, 'width');
    assert.strictEqual(360 - Number(m[1]), Math.round(w * 9 / 16), 'height');
  }
});

test('floating window: an ncSender without the floating panel, or without timers, still works', () => {
  const a = boot({ float: true }, IDLE, { noOverlay: true });
  a.tick();
  assert.deepStrictEqual(a.panel, []);
  assert.strictEqual(a.ask({ action: 'status' }).overlay, false);
  assert.strictEqual(a.ask({ action: 'zero', target: 'crosshair' }).ok, false, 'not calibrated: still answers');
  const b = boot(Object.assign({ float: true }, CALIBRATED), IDLE, { noTimer: true });
  assert.strictEqual(b.timers.length, 0);
  assert.strictEqual(b.ask({ action: 'status' }).overlay, true);
  assert.strictEqual(b.ask({ action: 'zero', target: 'crosshair' }).ok, true);
});

test('floating window: a floating panel that throws does not break the plugin', () => {
  const h = boot(Object.assign({ float: true }, CALIBRATED));
  h.panel.push = () => { throw new Error('panel fault'); };
  h.tick(); h.tick();
  assert.strictEqual(h.ask({ action: 'status' }).ok, true);
  assert.strictEqual(h.ask({ action: 'zero', target: 'crosshair' }).ok, true);
});

test('floating window: it gives way while the camera window is open, and comes back 1.5 s after', () => {
  const h = boot({ float: true });
  assert.strictEqual(h.ask({ action: 'status', from: 'float' }).windowOpen, false);
  assert.strictEqual(h.ask({ action: 'status', from: 'window' }).windowOpen, true);
  h.now += 700;
  assert.strictEqual(h.ask({ action: 'status', from: 'float' }).windowOpen, true);
  h.now += 700;
  assert.strictEqual(h.ask({ action: 'status', from: 'float' }).windowOpen, true, '1.4 s after the window last asked');
  h.now += 200;
  assert.strictEqual(h.ask({ action: 'status', from: 'float' }).windowOpen, false, '1.6 s after');
  h.now -= 100000;                       // the computer clock set back: never stuck on
  assert.strictEqual(h.ask({ action: 'status', from: 'float' }).windowOpen, false);
});

test('settings saved by 0.1.0-beta.1 load unchanged, with the floating window off', () => {
  const old = { camera: '192.168.1.60', rotate: 90, flipH: true, flipV: false, crosshair: 'cross', color: 'red', circle: 35, zoom: 2.5,
    offset: { x: 40, y: -20, z: -10, at: 1700000000000 }, toolMark: null, points: [{ x: 10, y: 0 }, { x: 0, y: 10 }] };
  const h = boot(old);
  for (const k of Object.keys(old)) assert.deepStrictEqual(h.cfg[k], old[k], k);
  assert.deepStrictEqual([h.cfg.float, h.cfg.floatSize], [false, 400]);
  assert.deepStrictEqual(Object.keys(h.cfg).sort(), Object.keys(old).concat(['float', 'floatSize']).sort());
});

test('manifest: id, beta version, files that exist, no network permission', () => {
  assert.strictEqual(MANIFEST.id, 'community.spindle-camera');
  assert.ok(/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(MANIFEST.version), 'version: ' + MANIFEST.version);
  for (const f of [MANIFEST.commands, MANIFEST.configUi, MANIFEST.icon, MANIFEST.toolMenu[0].icon, MANIFEST.overlay.page]) {
    assert.ok(fs.existsSync(path.join(PLUGIN_DIR, f)), 'missing file: ' + f);
  }
  assert.deepStrictEqual(MANIFEST.permissions, []);
  assert.strictEqual(MANIFEST.toolMenu[0].clientOnly, true);
});

test('the script reports the same version as the manifest', () => {
  assert.strictEqual(boot().ask({ action: 'status' }).version, MANIFEST.version);
});

// ---- settings ----------------------------------------------------------------

test('first start with no settings: defaults, not calibrated', () => {
  const h = boot();
  assert.deepStrictEqual(h.cfg, { camera: 'cnc-cam.local', rotate: 0, flipH: false, flipV: false, crosshair: 'both', color: 'green', circle: 20, zoom: 1, offset: null, toolMark: null, points: [], float: false, floatSize: 400 });
  assert.strictEqual(h.ask({ action: 'status' }).calibrated, false);
});

test('settings saved by this version load unchanged', () => {
  const saved = { camera: '192.168.1.60', rotate: 270, flipH: true, flipV: false, crosshair: 'circle', color: 'cyan', circle: 35, zoom: 2.5,
    offset: { x: 41.235, y: -19.87, z: -12.5, at: 1700000000000 }, toolMark: null, points: [{ x: 1, y: 2 }, { x: -3.5, y: 4.25 }], float: true, floatSize: 520 };
  assert.deepStrictEqual(boot(saved).cfg, saved);
  assert.deepStrictEqual(boot(saved).build(boot(saved).cfg), saved, 'loading twice changes nothing');
});

test('bad settings are replaced by safe ones, never trusted', () => {
  const cfg = boot({ camera: '   ', rotate: 45, flipH: 'yes', crosshair: 'x', color: 'pink', circle: 500, zoom: 99,
    offset: { x: 'abc', y: 3 }, toolMark: { x: 1e9, y: 0 }, points: 'none' }).cfg;
  assert.strictEqual(cfg.camera, 'cnc-cam.local');
  assert.strictEqual(cfg.rotate, 0);
  assert.strictEqual(cfg.flipH, false);
  assert.strictEqual(cfg.crosshair, 'both');
  assert.strictEqual(cfg.color, 'green');
  assert.strictEqual(cfg.circle, 95);
  assert.strictEqual(cfg.zoom, 8);
  assert.strictEqual(cfg.offset, null, 'an offset that is not two numbers is no offset');
  assert.strictEqual(cfg.toolMark, null, 'a position far outside any machine is dropped');
  assert.deepStrictEqual(cfg.points, []);
});

test('an offset with a wild value is dropped, so zero and move stay off', () => {
  for (const bad of [{ x: 6000, y: 0 }, { x: 0, y: -6000 }, { x: null, y: 1 }, { y: 1 }, [1, 2], 'x', { x: Infinity, y: 0 }]) {
    const h = boot({ offset: bad });
    assert.strictEqual(h.cfg.offset, null, JSON.stringify(bad));
    assert.strictEqual(h.ask({ action: 'zero', target: 'crosshair' }).ok, false);
    assert.strictEqual(h.sent.length, 0);
  }
});

test('at most 12 points are kept, and broken ones are skipped', () => {
  const many = []; for (let i = 0; i < 30; i++) many.push({ x: i, y: -i });
  many.splice(3, 0, { x: 'bad', y: 1 }, null, { x: 1 });
  const cfg = boot({ points: many }).cfg;
  assert.strictEqual(cfg.points.length, 12);
  assert.deepStrictEqual(cfg.points[3], { x: 3, y: -3 });
});

// ---- status ------------------------------------------------------------------

test('status: idle and connected reads the position and is not blocked', () => {
  const s = boot(CALIBRATED).ask({ action: 'status' });
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.blocked, '');
  assert.strictEqual(s.calibrated, true);
  assert.deepStrictEqual(s.machine, { connected: true, status: 'Idle', job: '', mpos: { x: 300, y: 200, z: -10 }, wco: { x: 0, y: 0, z: 0 } });
});

test('status: says why when the machine is busy, and hides the position when not connected', () => {
  for (const [name, state, why] of BLOCKED_STATES) {
    const s = boot(CALIBRATED, state).ask({ action: 'status' });
    assert.ok(why.test(s.blocked), name + ': ' + s.blocked);
    if (!state || !state.connected) assert.strictEqual(s.machine.mpos, null, name);
  }
});

test('a host fault while reading the state is survived', () => {
  const h = boot(CALIBRATED);
  h.stateThrows = true;
  assert.ok(/not connected/.test(h.ask({ action: 'status' }).blocked));
  assert.strictEqual(h.ask({ action: 'zero', target: 'crosshair' }).ok, false);
  assert.strictEqual(h.ask({ action: 'move', target: 'tool' }).ok, false);
  assert.strictEqual(h.sent.length, 0);
});

test('asking for status, or anything unknown, never sends a line', () => {
  const h = boot(CALIBRATED);
  for (const req of [null, {}, { action: 'status' }, { action: 'nonsense' }, { action: 'ZERO' }, { target: 'crosshair' }, 'zero', 42]) h.ask(req);
  assert.strictEqual(h.sent.length, 0);
});

// ---- set zero ----------------------------------------------------------------

test('zero at the crosshair sends exactly one G10 L20, X and Y only', () => {
  const h = boot(CALIBRATED);
  const r = h.ask({ action: 'zero', target: 'crosshair' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.sent.length, 1);
  assert.strictEqual(h.sent[0].line, 'G10 L20 P0 X[0+40.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]');
  assert.strictEqual(h.sent[0].shown, 'G10 L20 P0 X40.000 Y-20.000 (Spindle Camera: X/Y zero at crosshair)');
  assert.ok(!/Z/.test(h.sent[0].line), 'Z must never be set');
});

test('worked example: tool on mark at 100,100, crosshair on it at 140,80', () => {
  // Offset = 40,-20. With the crosshair on a point, the tool is 40 right of it
  // and 20 in front of it, so the tool's work position must read X40 Y-20.
  const h = boot({ offset: { x: 140 - 100, y: 80 - 100 } });
  h.ask({ action: 'zero', target: 'crosshair' });
  assert.strictEqual(evalWord(h.sent[0].line, 'X', true), 40);
  assert.strictEqual(evalWord(h.sent[0].line, 'Y', true), -20);
});

test('the zero line means the same in inch mode (G20) as in mm mode (G21)', () => {
  const h = boot({ offset: { x: 50.8, y: -25.4 } });
  h.ask({ action: 'zero', target: 'crosshair' });
  const line = h.sent[0].line;
  assert.ok(Math.abs(evalWord(line, 'X', true) - 50.8) < 1e-9);
  assert.ok(Math.abs(evalWord(line, 'Y', true) + 25.4) < 1e-9);
  assert.ok(Math.abs(evalWord(line, 'X', false) - 2) < 1e-9, 'in G20 the same distance is 2 inches');
  assert.ok(Math.abs(evalWord(line, 'Y', false) + 1) < 1e-9);
  assert.ok(!/G2[01]/.test(line), 'the units mode itself is not touched');
});

test('zero at a saved point uses where the machine is now', () => {
  // Crosshair was on the point at machine 250,150. Offset 40,-20, so the tool
  // is over that point at 210,170. The tool is now at 300,200: 90,30 from it.
  const h = boot(CALIBRATED);
  const r = h.ask({ action: 'zero', target: 'point', point: { x: 250, y: 150 } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(evalWord(h.sent[0].line, 'X', true), 90);
  assert.strictEqual(evalWord(h.sent[0].line, 'Y', true), 30);
  assert.ok(/saved point/.test(h.sent[0].shown));
});

test('zero is refused, with nothing sent, whenever the machine is not idle and free', () => {
  for (const [name, state, why] of BLOCKED_STATES) {
    for (const req of [{ action: 'zero', target: 'crosshair' }, { action: 'zero', target: 'point', point: { x: 1, y: 2 } }]) {
      const h = boot(CALIBRATED, state);
      const r = h.ask(req);
      assert.strictEqual(r.ok, false, name);
      assert.ok(why.test(r.error) && /Nothing was changed/.test(r.error), name + ': ' + r.error);
      assert.strictEqual(h.sent.length, 0, name);
    }
  }
});

test('zero is refused before calibration, for a bad point, and for an unknown target', () => {
  let h = boot();
  assert.ok(/Calibrate/.test(h.ask({ action: 'zero', target: 'crosshair' }).error));
  h = boot(CALIBRATED);
  for (const point of [undefined, null, {}, { x: 1 }, { x: 'a', y: 2 }, { x: 99999, y: 0 }, [1, 2]]) {
    assert.strictEqual(h.ask({ action: 'zero', target: 'point', point }).ok, false, JSON.stringify(point));
  }
  assert.strictEqual(h.ask({ action: 'zero' }).ok, false);
  assert.strictEqual(h.ask({ action: 'zero', target: 'tool' }).ok, false);
  assert.strictEqual(h.sent.length, 0);
});

test('a double click sets zero once', () => {
  const h = boot(CALIBRATED);
  assert.strictEqual(h.ask({ action: 'zero', target: 'crosshair' }).ok, true);
  h.now += 300;
  const again = h.ask({ action: 'zero', target: 'crosshair' });
  assert.strictEqual(again.ok, false);
  assert.ok(/moment ago/.test(again.error));
  assert.strictEqual(h.sent.length, 1);
  h.now += 2000;
  assert.strictEqual(h.ask({ action: 'zero', target: 'crosshair' }).ok, true);
  assert.strictEqual(h.sent.length, 2);
});

// ---- X/Y move ----------------------------------------------------------------

test('move the tool over the crosshair point: one X/Y jog by minus the offset', () => {
  const h = boot(CALIBRATED);
  const r = h.ask({ action: 'move', target: 'tool' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(h.sent.length, 1);
  assert.strictEqual(h.sent[0].line, '$J=G91 G21 X-40.000 Y20.000 F1500');
  assert.ok(/tool to crosshair point/.test(h.sent[0].shown));
});

test('move the camera over the tool point: one X/Y jog by the offset', () => {
  const h = boot(CALIBRATED);
  h.ask({ action: 'move', target: 'camera' });
  assert.strictEqual(h.sent[0].line, '$J=G91 G21 X40.000 Y-20.000 F1500');
});

test('there and back again ends where it started', () => {
  const h = boot({ offset: { x: 12.345, y: 67.891 } });
  h.ask({ action: 'move', target: 'tool' }); h.now += 5000; h.ask({ action: 'move', target: 'camera' });
  const xy = h.sent.map((s) => /X(-?[\d.]+) Y(-?[\d.]+)/.exec(s.line).slice(1).map(Number));
  assert.strictEqual(xy[0][0] + xy[1][0], 0);
  assert.strictEqual(xy[0][1] + xy[1][1], 0);
});

test('a move never touches Z or the spindle, and changes no modal state', () => {
  const h = boot(CALIBRATED);
  h.ask({ action: 'move', target: 'tool' }); h.now += 5000; h.ask({ action: 'move', target: 'camera' });
  for (const s of h.sent) {
    assert.ok(MOVE_LINE.test(s.line), s.line);
    assert.ok(!/Z|M\d|S\d|G0\b|G1\b|G90/.test(s.line), s.line);
    assert.ok(/^\$J=/.test(s.line), 'a jog keeps its G91 and G21 to itself');
  }
});

test('a move is refused, with nothing sent, whenever the machine is not idle and free', () => {
  for (const [name, state, why] of BLOCKED_STATES) {
    for (const target of ['tool', 'camera']) {
      const h = boot(CALIBRATED, state);
      const r = h.ask({ action: 'move', target });
      assert.strictEqual(r.ok, false, name);
      assert.ok(why.test(r.error) && /was not moved/.test(r.error), name + ': ' + r.error);
      assert.strictEqual(h.sent.length, 0, name);
    }
  }
});

test('a move is refused before calibration, for an unknown target, a zero offset and a huge offset', () => {
  assert.ok(/Calibrate/.test(boot().ask({ action: 'move', target: 'tool' }).error));
  let h = boot(CALIBRATED);
  assert.strictEqual(h.ask({ action: 'move' }).ok, false);
  assert.strictEqual(h.ask({ action: 'move', target: 'crosshair' }).ok, false);
  assert.strictEqual(h.sent.length, 0);
  h = boot({ offset: { x: 0, y: 0 } });
  assert.ok(/nothing to move/.test(h.ask({ action: 'move', target: 'tool' }).error));
  assert.strictEqual(h.sent.length, 0);
  h = boot({ offset: { x: 400.001, y: 0 } });
  assert.ok(/larger than 400 mm/.test(h.ask({ action: 'move', target: 'tool' }).error));
  assert.strictEqual(h.sent.length, 0);
  h = boot({ offset: { x: 400, y: -400 } });
  assert.strictEqual(h.ask({ action: 'move', target: 'tool' }).ok, true, 'exactly 400 mm is allowed');
});

test('a double click moves once', () => {
  const h = boot(CALIBRATED);
  assert.strictEqual(h.ask({ action: 'move', target: 'tool' }).ok, true);
  h.now += 200;
  assert.strictEqual(h.ask({ action: 'move', target: 'tool' }).ok, false);
  h.now += 200;
  assert.strictEqual(h.ask({ action: 'move', target: 'camera' }).ok, false, 'also for the other direction');
  assert.strictEqual(h.sent.length, 1);
});

// ---- everything at once ------------------------------------------------------

test('whatever is asked, only the two known lines are ever sent, and only when idle and free', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const num = () => pick([0, 1, -1, 40, -20, 399.9, 400.1, 4999, 5001, 1e9, NaN, null, 'x', undefined, 0.0004, -0.0004, 123.4567]);
  for (let i = 0; i < 4000; i++) {
    const state = pick([IDLE, IDLE, IDLE].concat(BLOCKED_STATES.map((b) => b[1])));
    const saved = pick([undefined, CALIBRATED, { offset: { x: num(), y: num() } }, { offset: pick([null, 'x', 7, []]) }]);
    const h = boot(saved, state);
    const req = { action: pick(['zero', 'move', 'status', 'x', undefined]), target: pick(['crosshair', 'point', 'tool', 'camera', 'x', undefined]), point: pick([undefined, null, { x: num(), y: num() }]) };
    const res = h.ask(req);
    const free = state && state.connected === true && state.machineStatus === 'Idle' && state.jobStatus === null;
    if (!free || !h.cfg.offset) assert.strictEqual(h.sent.length, 0, JSON.stringify({ req, state, saved }));
    assert.ok(h.sent.length <= 1);
    if (h.sent.length) {
      const line = h.sent[0].line;
      assert.strictEqual(res.ok, true);
      assert.ok(req.action === 'zero' ? ZERO_LINE.test(line) : req.action === 'move' && MOVE_LINE.test(line), line);
      assert.ok(!/Z|M\d|S\d/.test(line), line);
      if (req.action === 'zero') for (const axis of ['X', 'Y']) assert.ok(Math.abs(evalWord(line, axis, true)) <= 5000, line);
      else for (const v of /X(-?[\d.]+) Y(-?[\d.]+)/.exec(line).slice(1)) assert.ok(Math.abs(Number(v)) <= 400, line);
    } else if (req.action === 'zero' || req.action === 'move') {
      assert.strictEqual(res.ok, false);
      assert.ok(typeof res.error === 'string' && res.error.length > 0);
    }
  }
});

// ---- run ---------------------------------------------------------------------

let failed = 0;
for (const t of tests) {
  try { t.fn(); console.log('ok   ' + t.name); }
  catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + String(e && e.message ? e.message : e).split('\n').join('\n     ')); }
}
console.log('\n' + (tests.length - failed) + ' of ' + tests.length + ' tests passed.');
process.exit(failed ? 1 : 0);
