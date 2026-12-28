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
    sendCommand: (line, shown) => { if (h.sendThrows) throw new Error('host fault while sending'); h.sent.push({ line, shown }); },
    getServerState: () => { if (h.stateThrows) throw new Error('host fault'); return h.state === null ? null : JSON.parse(JSON.stringify(h.state)); },
    setInterval: (fn, ms) => { h.timers.push({ fn, ms }); return h.timers.length; }
  };
  // Like the host's plugin storage: one JSON value, kept over restarts (opts.storage = { value }).
  if (opts.storage) pluginContext.storage = {
    get: () => { if (opts.storage.broken) throw new Error('storage fault'); return opts.storage.value === undefined ? null : JSON.parse(JSON.stringify(opts.storage.value)); },
    set: (v) => { if (opts.storage.broken) throw new Error('storage fault'); if (opts.storage.readOnly) return false; opts.storage.value = JSON.parse(JSON.stringify(v)); return true; }
  };
  // The Wireless I/O board, through ncSender's Wireless USB (pluginContext.dongle), as in the Shelly plugin's tests:
  // it reports its outputs in a status line; a switch shows in the next report (here: at once, unless it is "deaf").
  h.xio = { present: true, linked: true, outs: [0, 0, 0, 0], dr: 0, deaf: false, sends: [], message: null, throws: false };
  if (opts.xio) pluginContext.dongle = {
    send: (name, payload) => {
      if (h.xio.throws) throw new Error('dongle fault');
      h.xio.sends.push(name + ' ' + payload);
      const m = /^out (\d) ([01])$/.exec(payload);
      if (name === 'xio' && m && h.xio.linked && !h.xio.deaf) h.xio.outs[+m[1]] = +m[2];
    },
    getDevices: () => { if (h.xio.throws) throw new Error('dongle fault'); return !h.xio.present ? [] : [{ name: 'xio', connected: h.xio.linked, lastSeenMs: h.xio.linked ? 300 : 60000,
      lastMessage: h.xio.message !== null ? h.xio.message : 'status in0=0 in1=0 ' + h.xio.outs.map((v, n) => 'out' + n + '=' + v).join(' ') + (h.xio.dr ? ' dr=' + h.xio.dr.toString(16) : '') }]; }
  };
  if (!opts.noOverlay) pluginContext.overlay = { show: () => h.panel.push('show'), hide: () => h.panel.push('hide'), set: (o) => h.panel.push('set ' + (o && o.shape)) };
  if (opts.noTimer) delete pluginContext.setInterval;
  const sandbox = { pluginContext, Date: { now: () => h.now }, JSON, Math, parseInt, parseFloat, isFinite, String, Object, Array, RegExp };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, { filename: 'commands.js' });
  h.sb = sandbox;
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
const JOG_LINE = /^\$J=G91 G21 [XY]-?(0\.1|1|10) F(500|1000|2000)$/;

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
  ['no state from the host', null, /not connected/],
  // Found in the bug hunt: only the job states known to mean "no job is active" let anything through.
  ['a job state this plugin does not know', Object.assign({}, IDLE, { jobStatus: 'resuming' }), /job state is not known \(resuming\)/],
  ['a job state that is not text', Object.assign({}, IDLE, { jobStatus: {} }), /job state is not known/],
  ['a job state that is a number', Object.assign({}, IDLE, { jobStatus: 1 }), /job state is not known/]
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

test('the only timer shows or hides the floating window; with no camera power output chosen it never sends to the machine', () => {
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

// ---- camera power: a controller output kept on (0.7.8) ---------------------------
test('camera power: off by default, and only a whole number 0 to 7 is taken as an output', () => {
  assert.strictEqual(boot().cfg.powerOut, null);
  for (const [raw, want] of [[0, 0], [1, 1], [7, 7], ['2', 2], [8, null], [-1, null], [1.5, null], ['1.5', null], ['12', null], ['P1', null], ['', null], [null, null], [true, null], [{}, null], [[1], null], ['1; M3 S1000', null]]) {
    assert.strictEqual(boot({ powerOut: raw }).cfg.powerOut, want, JSON.stringify(raw));
  }
});

test('camera power: M64 Pn goes out once when the machine is connected and idle, and never anything else', () => {
  const h = boot(Object.assign({ powerOut: 1 }, CALIBRATED));
  assert.deepStrictEqual(h.sent, [], 'nothing before the first tick');
  for (let i = 0; i < 200; i++) { h.now += 500; h.tick(); }
  assert.deepStrictEqual(h.sent.map((c) => c.line), ['M64 P1'], 'once, however long the machine stays idle');
  assert.ok(/camera power on/.test(h.sent[0].shown));
  assert.deepStrictEqual(h.ask({ action: 'status' }).power, { out: 1, sent: true, command: h.sent[0].shown });
  for (let out = 0; out <= 7; out++) { const o = boot({ powerOut: out }); o.now += 500; o.tick(); assert.deepStrictEqual(o.sent.map((c) => c.line), ['M64 P' + out]); }
});

test('camera power: nothing is sent while the machine is not idle, in a job, in Check mode or not connected', () => {
  for (const [name, state] of BLOCKED_STATES.map((b) => [b[0], b[1]]).concat([['check mode', Object.assign({}, IDLE, { machineStatus: 'Check' })]])) {
    const h = boot({ powerOut: 2 }, state);
    for (let i = 0; i < 50; i++) { h.now += 500; h.tick(); }
    assert.deepStrictEqual(h.sent, [], name);
    assert.strictEqual(h.ask({ action: 'power' }).ok, false, name + ': the button sends nothing either');
    assert.deepStrictEqual(h.sent, [], name);
  }
});

test('camera power: sent again after an alarm, a door, sleep, a lost connection or a job, and not after a jog or a typed command', () => {
  const run = (states) => { const h = boot({ powerOut: 3 }); const step = (st) => { h.state = st; for (let i = 0; i < 30; i++) { h.now += 500; h.tick(); } }; step(IDLE); for (const st of states) step(st); step(IDLE); return h.sent.map((c) => c.line); };
  for (const [name, st] of [['alarm', { machineStatus: 'Alarm' }], ['door', { machineStatus: 'Door:1' }], ['sleep', { machineStatus: 'Sleep' }], ['status unknown', { machineStatus: '' }], ['job', { machineStatus: 'Run', jobStatus: 'running' }], ['paused job', { machineStatus: 'Hold:0', jobStatus: 'paused' }]]) {
    assert.deepStrictEqual(run([Object.assign({}, IDLE, st)]), ['M64 P3', 'M64 P3'], name);
  }
  assert.deepStrictEqual(run([{ connected: false }]), ['M64 P3', 'M64 P3'], 'lost connection');
  assert.deepStrictEqual(run([null]), ['M64 P3', 'M64 P3'], 'no state from the host');
  for (const [name, st] of [['jog', { machineStatus: 'Jog' }], ['typed command', { machineStatus: 'Run' }], ['homing', { machineStatus: 'Home' }], ['tool change', { machineStatus: 'Tool' }], ['feed hold', { machineStatus: 'Hold:1' }]]) {
    assert.deepStrictEqual(run([Object.assign({}, IDLE, st)]), ['M64 P3'], name + ': not sent again');
  }
  // An alarm that comes and goes quickly many times: never more often than every 5 seconds.
  const h = boot({ powerOut: 3 });
  for (let i = 0; i < 40; i++) { h.state = Object.assign({}, IDLE, i % 2 ? { machineStatus: 'Alarm' } : {}); h.now += 500; h.tick(); }
  assert.ok(h.sent.length <= 5 && h.sent.every((c) => c.line === 'M64 P3'), 'flapping state: ' + h.sent.length + ' in 20 s');
});

test('camera power: the Switch on now button, a host fault, and off', () => {
  const h = boot({ powerOut: 1 });
  h.now += 500; h.tick(); h.now += 3000;
  const r = h.ask({ action: 'power' });
  assert.ok(r.ok && /^M64 P1 /.test(r.command));
  assert.deepStrictEqual(h.sent.map((c) => c.line), ['M64 P1', 'M64 P1']);
  assert.strictEqual(h.ask({ action: 'power' }).ok, false, 'a second press right away sends nothing');
  assert.strictEqual(h.sent.length, 2);
  const off = boot();
  for (let i = 0; i < 20; i++) { off.now += 500; off.tick(); }
  assert.ok(!off.ask({ action: 'power' }).ok && off.sent.length === 0 && off.ask({ action: 'status' }).power === null, 'off: nothing, ever');
  const bad = boot({ powerOut: 1 }); bad.sendThrows = true;
  for (let i = 0; i < 20; i++) { bad.now += 500; bad.tick(); }
  assert.ok(!bad.ask({ action: 'power' }).ok, 'a host fault is an error answer, not a crash');
  bad.sendThrows = false; bad.now += 6000; bad.tick();
  assert.deepStrictEqual(bad.sent.map((c) => c.line), ['M64 P1'], 'and it is sent once the host works again');
  assert.ok(!/M65|M62|M63/.test(RAW_SOURCE.replace(/\/\/.*$/gm, '')), 'the plugin never switches an output off');
});

test('buttons: one size in the whole window, the same as in Shelly Dust & Vacuum, and Close has no size of its own', () => {
  const page = readText('plugin/config.html');
  const style = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
  assert.ok(!/sc-close[^{}]*\{[^}]*(min-height|padding|font-size|height|width)\s*:/.test(style), 'Close has the standard button size');
  // 0.92 of the text size with 0.68em / 1.09em around it is the Shelly button (0.92rem, 10px 16px) at the usual 16 px text, and grows with the screen.
  assert.ok(/#sc-root \.sc-btn \{ padding: 0\.68em 1\.09em;[^}]*font-size: calc\(0\.92 \* var\(--sc-f\)\);/.test(style), 'the standard button');
  assert.ok(/<button class="sc-btn sc-primary sc-close" id="sc-close" type="button">Close<\/button>/.test(page) && (page.match(/id="sc-close"/g) || []).length === 1);
  assert.ok(/@media \(pointer: coarse\) \{\s+#sc-root \.sc-btn,[^{]*\{ min-height: 44px; \}/.test(style), 'on a touch screen every button is at least 44 px high');
});

// ---- camera power on the Wireless I/O board (0.7.9) -------------------------------
const run = (h, n) => { for (let i = 0; i < n; i++) { h.now += 500; h.tick(); } };

test('camera power, Wireless I/O: only OUT1 to OUT4 are taken, and it replaces a controller output', () => {
  for (const [raw, want] of [[0, 0], [3, 3], ['1', 1], [4, null], [-1, null], [1.5, null], ['x1', null], [null, null], [true, null], [{}, null]]) assert.strictEqual(boot({ powerXio: raw }).cfg.powerXio, want, JSON.stringify(raw));
  const both = boot({ powerXio: 1, powerOut: 2 }, IDLE, { xio: true });
  assert.deepStrictEqual([both.cfg.powerXio, both.cfg.powerOut], [1, null]);
  run(both, 40);
  assert.deepStrictEqual(both.sent, [], 'nothing goes to the machine controller');
  assert.deepStrictEqual(both.xio.sends, ['xio out 1 1']);
});

test('camera power, Wireless I/O: an output that is off is switched on, one that is on is left alone, whatever the machine does', () => {
  for (const [name, state] of [['idle', IDLE]].concat(BLOCKED_STATES.map((b) => [b[0], b[1]]))) {
    const h = boot({ powerXio: 1 }, state, { xio: true });
    run(h, 60);
    assert.deepStrictEqual(h.xio.sends, ['xio out 1 1'], name + ': switched on once');
    assert.deepStrictEqual(h.sent, [], name + ': nothing to the controller');
    assert.deepStrictEqual(h.ask({ action: 'status' }).power, { xio: 1, sent: true, problem: '', command: 'Wireless I/O OUT2 on' }, name);
  }
  const on = boot({ powerXio: 2 }, IDLE, { xio: true }); on.xio.outs = [0, 0, 1, 0];
  run(on, 60);
  assert.deepStrictEqual(on.xio.sends, [], 'already on: nothing is sent');
  assert.strictEqual(on.ask({ action: 'status' }).power.sent, true);
});

test('camera power, Wireless I/O: switched off by someone, it comes back on; a deaf board is asked every 5 seconds, not faster', () => {
  const h = boot({ powerXio: 1 }, IDLE, { xio: true });
  run(h, 20);
  h.xio.outs[1] = 0;                       // the main-screen switch, or a power dip
  run(h, 20);
  assert.deepStrictEqual(h.xio.sends, ['xio out 1 1', 'xio out 1 1']);
  assert.deepStrictEqual(h.xio.outs, [0, 1, 0, 0], 'no other output was touched');
  const deaf = boot({ powerXio: 0 }, IDLE, { xio: true }); deaf.xio.deaf = true;
  run(deaf, 120);                           // 60 s
  assert.ok(deaf.xio.sends.length >= 11 && deaf.xio.sends.length <= 13 && deaf.xio.sends.every((x) => x === 'xio out 0 1'), deaf.xio.sends.length + ' in 60 s');
  assert.strictEqual(deaf.ask({ action: 'status' }).power.sent, false, 'and it is not shown as on');
});

test('camera power, Wireless I/O: the tool clamp is never switched; no board, no link and an old ncSender send nothing and say why', () => {
  const dr = boot({ powerXio: 1 }, IDLE, { xio: true }); dr.xio.dr = 2;
  run(dr, 60);
  assert.deepStrictEqual(dr.xio.sends, []);
  assert.ok(/tool clamp/.test(dr.ask({ action: 'status' }).power.problem) && !dr.ask({ action: 'power' }).ok && dr.xio.sends.length === 0, 'not by the button either');
  // The clamp list is remembered when a line without it comes by.
  dr.xio.message = 'in 2 1'; run(dr, 20); assert.deepStrictEqual(dr.xio.sends, []);
  const gone = boot({ powerXio: 1 }, IDLE, { xio: true }); gone.xio.linked = false;
  run(gone, 60);
  assert.ok(gone.xio.sends.length === 0 && /isn't linked/.test(gone.ask({ action: 'status' }).power.problem) && !gone.ask({ action: 'power' }).ok);
  gone.xio.linked = true; run(gone, 12);
  assert.deepStrictEqual(gone.xio.sends, ['xio out 1 1'], 'linked again: switched on');
  const none = boot({ powerXio: 1 }, IDLE, { xio: true }); none.xio.present = false;
  run(none, 60); assert.ok(none.xio.sends.length === 0 && /isn't linked/.test(none.ask({ action: 'status' }).power.problem));
  const old = boot({ powerXio: 1 });
  run(old, 60); assert.ok(/Update ncSender/.test(old.ask({ action: 'status' }).power.problem) && !old.ask({ action: 'power' }).ok && old.sent.length === 0);
});

test('camera power, Wireless I/O: nonsense from the board, a host fault and the button', () => {
  for (const message of ['', 'out1=2', 'out9=1 out1=x', 'x'.repeat(5000), 'OUT1=1', 'dr=zz out1=0', 'out1=0 dr=ff']) {
    const h = boot({ powerXio: 1 }, IDLE, { xio: true }); h.xio.message = message;
    run(h, 30);
    assert.ok(h.xio.sends.every((x) => x === 'xio out 1 1') && h.sent.length === 0, JSON.stringify(message.slice(0, 20)));
    if (message === 'out1=0 dr=ff') assert.deepStrictEqual(h.xio.sends, [], 'every output a clamp: nothing');
  }
  const bad = boot({ powerXio: 1 }, IDLE, { xio: true }); bad.xio.throws = true;
  run(bad, 30); assert.ok(!bad.ask({ action: 'power' }).ok && bad.ask({ action: 'status' }).ok, 'a fault is an answer, not a crash');
  bad.xio.throws = false; run(bad, 12); assert.deepStrictEqual(bad.xio.sends, ['xio out 1 1']);
  const h = boot({ powerXio: 3 }, IDLE, { xio: true }); run(h, 10); h.now += 3000;
  assert.deepStrictEqual([h.ask({ action: 'power' }).ok, h.ask({ action: 'power' }).ok, h.xio.sends], [true, false, ['xio out 3 1', 'xio out 3 1']]);
  assert.ok(!/out ' \+ \w+ \+ ' 0|' 0'\)/.test(RAW_SOURCE), 'the plugin never switches a Wireless I/O output off');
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

// Found on a real ncSender: the floating picture was cut off and the crosshair sat at its edge.
test('floating window: in a box of another size than asked for, the cut-out opens to the whole box, and goes back', () => {
  const h = boot({ float: true, floatSize: 400 });
  h.tick(); h.tick();
  h.panel.length = 0;
  const ask = (w, hh, more) => h.ask(Object.assign({ action: 'status', from: 'float', seen: true, boxW: w, boxH: hh }, more || {}));
  ask(640, 360); ask(641, 359);
  assert.deepStrictEqual(h.panel, [], 'the usual box: nothing changes');
  for (const bad of [[0, 0], [-5, 300], [NaN, 300], ['330', '350'], [undefined, undefined], [null, 5], [Infinity, 300]]) ask(bad[0], bad[1]);
  h.ask({ action: 'status', from: 'window', boxW: 300, boxH: 300 });
  assert.deepStrictEqual(h.panel, [], 'no size, nonsense, or not from the floating page: nothing changes');
  ask(330, 350); ask(330, 350); ask(300, 340);
  assert.deepStrictEqual(h.panel, ['set inset(0px 0px 0px 0px round 10px)'], 'another box: opened once');
  ask(640, 360);
  assert.deepStrictEqual(h.panel, ['set inset(0px 0px 0px 0px round 10px)', 'set inset(135px 0px 0px 240px round 10px)'], 'the usual box again: the cut-out is back');
  assert.deepStrictEqual(h.sent, [], 'nothing goes to the machine');
  const off = boot({ float: false }); off.tick(); off.panel.length = 0;
  off.ask({ action: 'status', from: 'float', seen: true, boxW: 330, boxH: 350 });
  assert.deepStrictEqual(off.panel, [], 'switched off: the panel is left alone');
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

test('trace settings of 0.10.0: lines and arcs on by default, trace by whichever shows the part best, and the light from white paper only when it is whole and in range', () => {
  const good = { w: 1280, h: 720, cols: 4, rows: 2, v: [0.5, 0.8, 0.9, 0.6, 0.55, 1, 1, 0.7] };
  const h = boot({ vision: { shapes: false, by: 'colour', flat: good } });
  assert.strictEqual(h.cfg.vision.shapes, false);
  assert.strictEqual(h.cfg.vision.by, 'colour');
  assert.deepStrictEqual(h.cfg.vision.flat, good);
  assert.strictEqual(boot({ vision: { by: 'light' } }).cfg.vision.by, 'light');
  for (const by of ['x', 1, null, 'Colour']) assert.strictEqual(boot({ vision: { by } }).cfg.vision.by, 'auto', JSON.stringify(by));
  for (const shapes of [0, 'no', null, undefined, true]) assert.strictEqual(boot({ vision: { shapes } }).cfg.vision.shapes, true, JSON.stringify(shapes));
  const bad = [null, 5, 'x', {}, { ...good, v: good.v.slice(1) }, { ...good, cols: 1.5 }, { ...good, cols: 200, rows: 1 }, { ...good, v: good.v.map((x, i) => (i ? x : 0.01)) },
    { ...good, v: good.v.map((x, i) => (i ? x : NaN)) }, { ...good, v: good.v.map((x, i) => (i ? x : '1')) }, { ...good, w: 0 }, { ...good, h: 99999 }, { ...good, v: 'abc' }];
  for (const flat of bad) assert.strictEqual(boot({ vision: { flat } }).cfg.vision.flat, null, JSON.stringify(flat).slice(0, 80));
});

test('trace polarity: a saved darker or lighter stays, "auto" and anything else find it by itself', () => {
  for (const [saved, want] of [[true, true], [false, false], ['auto', 'auto'], [undefined, 'auto'], ['yes', 'auto'], [1, 'auto'], [null, 'auto']]) {
    const h = boot({ vision: { dark: saved } });
    assert.strictEqual(h.cfg.vision.dark, want, JSON.stringify(saved));
  }
});

// What 0.7.0 adds to the settings, at their defaults: no picture calibration, the Vision page's defaults.
const VISION_DEFAULT = { tagSize: 20, surface: 0, dark: 'auto', minArea: 2, shapes: true, by: 'auto', flat: null,
  cut: { side: 'outside', tool: 3.175, depth: 3, step: 1, feed: 800, plunge: 200, safe: 5, rpm: 18000, leave: 0, tabs: 0, tabW: 4, tabH: 1, climb: true } };
const NEW_07 = { lens: null, vision: VISION_DEFAULT, powerOut: null, powerXio: null };

test('settings saved by 0.1.0-beta.1 load unchanged, with the floating window off', () => {
  const old = { camera: '192.168.1.60', rotate: 90, flipH: true, flipV: false, crosshair: 'cross', color: 'red', circle: 35, zoom: 2.5,
    offset: { x: 40, y: -20, z: -10, at: 1700000000000 }, toolMark: null, points: [{ x: 10, y: 0 }, { x: 0, y: 10 }] };
  const h = boot(old);
  for (const k of Object.keys(old)) assert.deepStrictEqual(h.cfg[k], old[k], k);
  assert.deepStrictEqual([h.cfg.float, h.cfg.floatSize], [false, 400]);
  assert.deepStrictEqual(Object.keys(h.cfg).sort(), Object.keys(old).concat(['float', 'floatSize', 'lens', 'vision', 'powerOut', 'powerXio']).sort());
  assert.deepStrictEqual([h.cfg.lens, h.cfg.vision], [null, VISION_DEFAULT]);
});

test('settings saved by 0.1.0-beta.2 load unchanged', () => {
  const old = { camera: 'cnc-cam.local', rotate: 180, flipH: false, flipV: true, crosshair: 'both', color: 'cyan', circle: 20, zoom: 1.5,
    offset: { x: -35.5, y: 12.25, z: -8, at: 1760000000000 }, toolMark: { x: 100, y: 50, z: -8 }, points: [{ x: 1, y: 2 }], float: true, floatSize: 520 };
  const h = boot(old);
  assert.deepStrictEqual(h.cfg, Object.assign({}, old, NEW_07));
});

test('manifest: id, version, files that exist, no network permission', () => {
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
  assert.deepStrictEqual(h.cfg, { camera: 'cnc-cam.local', rotate: 0, flipH: false, flipV: false, crosshair: 'both', color: 'green', circle: 20, zoom: 1, offset: null, toolMark: null, points: [], powerOut: null, powerXio: null, float: false, floatSize: 400, lens: null, vision: VISION_DEFAULT });
  assert.strictEqual(h.ask({ action: 'status' }).calibrated, false);
});

test('settings saved by this version load unchanged', () => {
  const saved = { camera: '192.168.1.60', rotate: 270, flipH: true, flipV: false, crosshair: 'circle', color: 'cyan', circle: 35, zoom: 2.5,
    offset: { x: 41.235, y: -19.87, z: -12.5, at: 1700000000000 }, toolMark: null, points: [{ x: 1, y: 2 }, { x: -3.5, y: 4.25 }], powerOut: 1, powerXio: null, float: true, floatSize: 520,
    lens: { w: 1920, h: 1080, n: 1920, cx: 965.2, cy: 534.1, k1: -0.081, k2: 0.019, g: [57.5, 1.5, 1.4, -57.6, 0.004, -0.003], z0: -10, d0: 62.5, tag: 19.87, rms: 0.004, max: 0.011, at: 1760000000000 },
    vision: { tagSize: 30, surface: 6.35, dark: false, minArea: 5, shapes: false, by: 'colour', flat: { w: 1280, h: 720, cols: 2, rows: 2, v: [0.6, 0.9, 0.7, 1] },
      cut: { side: 'inside', tool: 6, depth: 12.5, step: 2.5, feed: 1500, plunge: 300, safe: 10, rpm: 20000, leave: 0.1, tabs: 4, tabW: 5, tabH: 2, climb: false } } };
  assert.deepStrictEqual(boot(saved).cfg, saved);
  assert.deepStrictEqual(boot(saved).build(boot(saved).cfg), saved, 'loading twice changes nothing');
});

// ---- found in the bug hunt ----------------------------------------------------------

test('bug hunt: with no job active (none, stopped, completed, error) zero and move work', () => {
  for (const job of [null, undefined, '', 'stopped', 'completed', 'error']) {
    const st = Object.assign({}, IDLE); if (job === undefined) delete st.jobStatus; else st.jobStatus = job;
    const h = boot(CALIBRATED, st);
    assert.strictEqual(h.ask({ action: 'status' }).blocked, '', String(job));
    assert.strictEqual(h.ask({ action: 'zero', target: 'crosshair' }).ok, true, String(job));
    h.now += 5000;
    assert.strictEqual(h.ask({ action: 'move', target: 'tool' }).ok, true, String(job));
  }
});

test('bug hunt: a setting that cannot be turned into a number does not stop the plugin loading', () => {
  // Such a value made buildInitialConfig throw, and a plugin that fails to load is a broken plugin.
  const odd = [{ toString: 1 }, { valueOf: 1, toString: 2 }, [[]], { a: { b: 1 } }, [1, 2], true];
  for (const v of odd) {
    for (const k of ['rotate', 'circle', 'zoom', 'floatSize']) {
      const h = boot(Object.assign({}, CALIBRATED, { [k]: v }));
      assert.deepStrictEqual([h.cfg.rotate, h.cfg.circle, h.cfg.zoom, h.cfg.floatSize], [0, 20, 1, 400], k + ' = ' + JSON.stringify(v));
      assert.deepStrictEqual(h.cfg.offset, CALIBRATED.offset);
      assert.strictEqual(h.ask({ action: 'status' }).ok, true);
    }
  }
  for (const whole of [5, 'text', true, [], [1]]) assert.strictEqual(boot(whole).cfg.camera, 'cnc-cam.local', JSON.stringify(whole));
  assert.deepStrictEqual([boot({ circle: '35' }).cfg.circle, boot({ zoom: ' 2.5 ' }).cfg.zoom, boot({ rotate: '90' }).cfg.rotate], [35, 2.5, 90], 'numbers written as text still count');
});

test('bug hunt: a points list that lies about its length is not walked to the end', () => {
  // ncSender runs this script in a slow interpreter: hundreds of millions of empty steps would hang the plugin.
  const t0 = process.hrtime.bigint();
  const h = boot({ points: { length: 5e8 } });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.deepStrictEqual(h.cfg.points, []);
  assert.ok(ms < 1500, 'took ' + Math.round(ms) + ' ms');
  const many = []; for (let i = 0; i < 500; i++) many.push({ x: i, y: -i });
  assert.strictEqual(boot({ points: many }).cfg.points.length, 12);
  assert.deepStrictEqual(boot({ points: [null, 'x', { x: 1, y: 2 }, {}, { x: 3, y: 4 }] }).cfg.points, [{ x: 1, y: 2 }, { x: 3, y: 4 }], 'bad entries are skipped, good ones kept');
});

test('bug hunt: nonsense requests in every machine state never throw and never send a line that is not one of the three', () => {
  const junk = [null, 0, -1, 1e308, 'x', '', true, [], [1], {}, { x: 1 }, { x: 'a', y: null }, { x: 1e9, y: 1e9 }, { length: 1e9 }, '__proto__', { toString: 1 }];
  const states = [IDLE, null, {}, { connected: 'yes' }, { connected: true, machineStatus: 5, mpos: 'a' }, Object.assign({}, IDLE, { mpos: { x: 'a', y: null, z: [] } }), Object.assign({}, IDLE, { mpos: { x: 1e12, y: 2, z: 3 } }), Object.assign({}, IDLE, { wco: 'x' })];
  let asked = 0;
  for (const state of states) {
    for (const action of ['zero', 'move', 'jog', 'goto', 'status', 'nope', null, 5, {}]) for (const target of ['crosshair', 'point', 'tool', 'camera', 'at', null, 5, {}, '__proto__']) for (const j of junk) {
      const h = boot(Object.assign({ points: [{ x: 1, y: 2 }], float: true }, CALIBRATED), state);
      for (const req of [{ action, target, point: j }, { action, target, index: j, from: j }, { action, why: target, to: j }, { action, why: 'crosshair', to: j }, { action, target: 'at', point: j, what: j }, { action, dir: target, step: j, feed: j }, { action, dir: 'x+', step: 1, feed: j }, { action, dir: 'y-', step: j, feed: 2000 }, j]) {
        const r = h.ask(req); asked++; h.now += 2000;
        assert.ok(r && typeof r === 'object', JSON.stringify(req));
        assert.ok(r.ok === true || typeof r.error === 'string', 'refused without a reason: ' + JSON.stringify(req));
      }
      for (const { line } of h.sent) {
        assert.ok(ZERO_LINE.test(line) || MOVE_LINE.test(line) || JOG_LINE.test(line), 'unexpected line: ' + line);
        assert.ok(state === IDLE || state.wco === 'x', 'sent with the machine in a state that is not understood: ' + JSON.stringify(state));
      }
    }
  }
  assert.ok(asked > 40000);
});

test('bug hunt: an hour of the timer changes nothing and calls the floating panel once while its page is on a screen', () => {
  for (const saved of [null, { float: true }, { float: false }, { float: true, floatSize: 'x' }]) {
    const h = boot(saved);
    for (let i = 0; i < 7200; i++) { h.now += 500; h.ask({ action: 'status', from: 'float', seen: true }); h.tick(); }
    assert.deepStrictEqual([h.sent.length, h.notices.length], [0, 0]);
    assert.ok(h.panel.length <= 2, 'the floating panel was called ' + h.panel.length + ' times');
  }
});

// ---- the floating window stays ---------------------------------------------------

const SHOWN = (w) => ['set inset(' + (360 - Math.round(w * 9 / 16)) + 'px 0px 0px ' + (640 - w) + 'px round 10px)', 'show'];

test('floating window: when its page goes quiet it is shown again, a few times close together, then now and then', () => {
  // ncSender can close the panel when the plugin script restarts (every settings save does that).
  const h = boot({ float: true, floatSize: 400 });
  const shows = () => h.panel.filter((c) => c === 'show').length;
  h.tick();
  assert.deepStrictEqual(h.panel, SHOWN(400));
  // Its page is on the screen and asks every 0.7 s: nothing more happens.
  for (let i = 0; i < 100; i++) { h.now += 700; h.ask({ action: 'status', from: 'float', seen: true }); h.now += 0; h.tick(); }
  assert.strictEqual(shows(), 1, 'a panel that is there is left alone');
  // The page stops asking (the panel was closed).
  const at = [];
  for (let i = 0; i < 400; i++) { h.now += 500; const before = shows(); h.tick(); if (shows() > before) at.push(i * 0.5 + 0.5); }
  assert.deepStrictEqual(at.slice(0, 5), [2, 4, 6, 8, 10], 'five tries, 2 s apart, starting 2 s after it went quiet');
  assert.deepStrictEqual(at.slice(5, 8), [40, 70, 100], 'then one try every 30 s');
  assert.deepStrictEqual(h.panel.slice(-2), SHOWN(400), 'each try sets the shape and shows');
  // It is back: left alone again, and the next time it goes it gets the quick tries again.
  h.ask({ action: 'status', from: 'float', seen: true });
  const n = shows();
  for (let i = 0; i < 20; i++) { h.now += 700; h.ask({ action: 'status', from: 'float', seen: true }); h.tick(); }
  assert.strictEqual(shows(), n);
  for (let i = 0; i < 9; i++) { h.now += 500; h.tick(); }
  assert.strictEqual(shows(), n + 2, 'quiet again for 4.5 s: two quick tries');
  assert.deepStrictEqual([h.sent.length, h.notices.length], [0, 0], 'none of this goes to the machine');
});

test('floating window: right after a start it is shown again if its page never asks', () => {
  const h = boot({ float: true });
  h.now += 500; h.tick();
  assert.strictEqual(h.panel.filter((c) => c === 'show').length, 1);
  h.now += 500; h.tick(); h.now += 500; h.tick();
  assert.strictEqual(h.panel.filter((c) => c === 'show').length, 1, 'not before it has had time to load');
  h.now += 500; h.tick(); h.now += 500; h.tick();
  assert.strictEqual(h.panel.filter((c) => c === 'show').length, 2, 'shown again 2 s after the first time');
});

test('floating window: a page that asks from a panel that is not on the screen does not count; a window that is off is never shown', () => {
  const h = boot({ float: true });
  h.tick();
  for (let i = 0; i < 10; i++) { h.now += 700; h.ask({ action: 'status', from: 'float', seen: false }); h.tick(); }
  assert.ok(h.panel.filter((c) => c === 'show').length >= 3, 'hidden page: shown again');
  for (const from of ['window', undefined]) {
    const g = boot({ float: true });
    g.tick();
    for (let i = 0; i < 10; i++) { g.now += 700; g.ask({ action: 'status', from }); g.tick(); }
    assert.ok(g.panel.filter((c) => c === 'show').length >= 3, 'the camera window asking is not the floating window');
  }
  const off = boot({ float: false });
  for (let i = 0; i < 400; i++) { off.now += 500; off.tick(); }
  assert.deepStrictEqual(off.panel, ['hide']);
});

test('floating window: size and on/off change at once, without a restart, and are kept in the plugin storage', () => {
  const storage = {};
  const h = boot(Object.assign({ float: true, floatSize: 400 }, CALIBRATED), IDLE, { storage });
  h.tick();
  h.panel.length = 0;
  const r = h.ask({ action: 'float', from: 'float', size: 520 });
  assert.deepStrictEqual([r.ok, r.stored, r.cfg.float, r.cfg.floatSize], [true, true, true, 520]);
  assert.deepStrictEqual(h.panel, SHOWN(520), 'the new shape is set and the panel shown, in that order');
  assert.deepStrictEqual(storage.value, { float: { on: true, size: 520 } });
  assert.deepStrictEqual(r.cfg.offset, CALIBRATED.offset, 'nothing else changes');
  // Off.
  h.panel.length = 0;
  const off = h.ask({ action: 'float', on: false });
  assert.deepStrictEqual([off.ok, off.stored, off.cfg.float, off.cfg.floatSize, h.panel], [true, true, false, 520, ['hide']]);
  assert.deepStrictEqual(storage.value, { float: { on: false, size: 520 } });
  for (let i = 0; i < 100; i++) { h.now += 500; h.tick(); }
  assert.deepStrictEqual(h.panel, ['hide'], 'off stays off');
  // On again with a size in one request.
  const on = h.ask({ action: 'float', on: true, size: 280 });
  assert.deepStrictEqual([on.cfg.float, on.cfg.floatSize, h.panel.slice(-2)], [true, 280, SHOWN(280)]);
  // What is kept is newer than the saved settings: after a restart it wins.
  const again = boot(Object.assign({ float: false, floatSize: 400 }, CALIBRATED), IDLE, { storage });
  assert.deepStrictEqual([again.cfg.float, again.cfg.floatSize], [true, 280]);
  again.tick();
  assert.deepStrictEqual(again.panel, SHOWN(280));
  // Other things already in the storage are kept.
  const shared = { value: { token: 'abc', float: { on: false, size: 400 } } };
  boot(CALIBRATED, IDLE, { storage: shared }).ask({ action: 'float', on: true, size: 640 });
  assert.deepStrictEqual(shared.value, { token: 'abc', float: { on: true, size: 640 } });
  assert.deepStrictEqual(h.sent, [], 'nothing goes to the machine');
});

test('floating window: on an ncSender without plugin storage nothing changes in the script and it says so, so the page saves it in the settings', () => {
  for (const opts of [{}, { storage: { readOnly: true } }, { storage: { broken: true } }]) {
    const h = boot({ float: true, floatSize: 400 }, IDLE, opts);
    h.tick(); h.panel.length = 0;
    const r = h.ask({ action: 'float', size: 640, on: false });
    assert.deepStrictEqual([r.ok, r.stored, r.cfg.float, r.cfg.floatSize, h.panel], [true, false, true, 400, []], JSON.stringify(opts));
  }
  const none = boot({ float: true }, IDLE, { noOverlay: true }).ask({ action: 'float', size: 640 });
  assert.deepStrictEqual([none.ok, none.error], [false, 'This ncSender has no floating panel.']);
});

test('floating window: nonsense in a change request or in the storage changes nothing', () => {
  for (const junk of [null, 'x', {}, [], true, NaN, { toString: 1 }]) {
    const h = boot({ float: true, floatSize: 400 }, IDLE, { storage: {} });
    const r = h.ask({ action: 'float', size: junk, on: junk === true ? 'yes' : junk });
    assert.strictEqual(r.stored, true);
    assert.deepStrictEqual([r.ok, r.cfg.float, r.cfg.floatSize], [true, true, 400], JSON.stringify(junk));
  }
  const sized = (size) => boot({ float: true }, IDLE, { storage: {} }).ask({ action: 'float', size }).cfg.floatSize;
  assert.deepStrictEqual([sized(5), sized(1e9), sized('520')], [240, 640, 520]);
  for (const value of [null, 5, 'x', [], {}, { float: 'on' }, { float: [] }, { float: { on: 'yes', size: 520 } }, { float: { size: 520 } }]) {
    const h = boot({ float: true, floatSize: 400 }, IDLE, { storage: { value } });
    assert.deepStrictEqual([h.cfg.float, h.cfg.floatSize], [true, 400], JSON.stringify(value));
  }
  assert.deepStrictEqual(boot({ float: false }, IDLE, { storage: { value: { float: { on: true, size: 'big' } } } }).cfg.floatSize, 400, 'a kept size that is not a number becomes the default');
  assert.deepStrictEqual(boot({ float: true, floatSize: 520 }, IDLE, { storage: { broken: true } }).cfg.floatSize, 520, 'a storage that fails is ignored');
});

test('floating window: a change is allowed in every machine state and never sends a line', () => {
  for (const [name, state] of [['idle', IDLE]].concat(BLOCKED_STATES.map((b) => [b[0], b[1]]))) {
    const h = boot(Object.assign({ float: false }, CALIBRATED), state, { storage: {} });
    assert.strictEqual(h.ask({ action: 'float', on: true, size: 520 }).ok, true, name);
    assert.strictEqual(h.ask({ action: 'float', on: false }).ok, true, name);
    assert.deepStrictEqual([h.sent, h.notices], [[], []], name);
  }
});

test('floating window: when ncSender fails to show it, the reason is reported and it is tried again', () => {
  const h = boot({ float: true });
  let fail = true; const calls = [];
  h.panel.push = (c) => { calls.push(c); if (fail) throw new Error('panel fault'); return calls.length; };
  h.tick();
  assert.strictEqual(h.ask({ action: 'status' }).panelError, 'panel fault');
  fail = false;
  for (let i = 0; i < 5; i++) { h.now += 500; h.tick(); }
  assert.deepStrictEqual([h.ask({ action: 'status' }).panelError, calls.slice(-2)], ['', SHOWN(400)]);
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

// ---- 0.7.0: go to a point found in the picture; set zero where the tool would be -----------------
test('no zero and no go to in the moment after a move was sent: ncSender can still say Idle with the old position', () => {
  [{ action: 'move', target: 'tool' }, { action: 'goto', why: 'crosshair', to: { x: 310, y: 210 } }, { action: 'jog', dir: 'x+', step: 10, feed: 1000 }, { action: 'joghold', dir: 'x+', feed: 1000, id: 'a1' }].forEach((first) => {
    const h = boot(CALIBRATED);
    assert.strictEqual(h.ask(first).ok, true, first.action);
    h.now += 300;
    const z = h.ask({ action: 'zero', target: 'point', point: { x: 300, y: 200 } });
    assert.ok(z.ok === false && /a moment ago/.test(z.error) && /Nothing was changed/.test(z.error), first.action + ': ' + z.error);
    if (first.action !== 'goto') assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 320, y: 200 } }).ok, false, 'go to after ' + first.action);
    assert.strictEqual(h.sent.length, 1, 'only the first move was sent');
    h.now += 700;
    assert.strictEqual(h.ask({ action: 'zero', target: 'point', point: { x: 300, y: 200 } }).ok, true, 'and once it shows, zero works: ' + first.action);
  });
});

test('go to: one X/Y jog from where the machine is to the point, at the go-to feed, with what it is for', () => {
  const h = boot(CALIBRATED);
  const r = h.ask({ action: 'goto', why: 'crosshair', to: { x: 312.5, y: 190.25 } });
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['$J=G91 G21 X12.500 Y-9.750 F1500']);
  assert.ok(/\(Spindle Camera: crosshair to the point\)$/.test(h.sent[0].shown), h.sent[0].shown);
  assert.ok(MOVE_LINE.test(h.sent[0].line));
});
test('go to: every reason has its own words; an unknown one, or the tool without an offset, is refused', () => {
  for (const [why, words] of [['tool', 'tool to the point'], ['calibrate', 'picture for the scale'], ['trace', 'picture for the trace'], ['back', 'back to the start'], ['tags', 'picture for the tags']]) {
    const h = boot(CALIBRATED); h.ask({ action: 'goto', why, to: { x: 301, y: 201 } });
    assert.ok(h.sent.length === 1 && h.sent[0].shown.indexOf('(Spindle Camera: ' + words + ')') > 0, why);
  }
  let h = boot(CALIBRATED);
  for (const why of ['', 'z', 'spindle', '__proto__', 'hasOwnProperty', null, 5]) assert.strictEqual(h.ask({ action: 'goto', why, to: { x: 301, y: 201 } }).ok, false, String(why));
  h = boot({});
  const r = h.ask({ action: 'goto', why: 'tool', to: { x: 301, y: 201 } });
  assert.ok(!r.ok && /offset first/.test(r.error));
  assert.strictEqual(boot({}).ask({ action: 'goto', why: 'crosshair', to: { x: 301, y: 201 } }).ok, true, 'the crosshair needs no offset');
  assert.deepStrictEqual(h.sent, []);
});
test('go to: never further than 400 mm in an axis, never Z, never while busy, and a second line too soon is refused', () => {
  let h = boot(CALIBRATED);
  assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 300 + 400.001, y: 200 } }).ok, false);
  assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 300, y: 200 - 401 } }).ok, false);
  assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 700, y: -200 } }).ok, true, '400 mm exactly is allowed');
  assert.ok(!/Z/.test(h.sent[0].line.replace('G21', '')), h.sent[0].line);
  h.now += 100;
  assert.ok(/a moment ago/.test(h.ask({ action: 'goto', why: 'crosshair', to: { x: 301, y: 200 } }).error));
  h.now += 300;
  assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 301, y: 200 } }).ok, true);
  for (const state of [Object.assign({}, IDLE, { machineStatus: 'Run' }), Object.assign({}, IDLE, { jobStatus: 'running' }), Object.assign({}, IDLE, { jobStatus: 'paused' }), Object.assign({}, IDLE, { connected: false }), Object.assign({}, IDLE, { machineStatus: 'Jog' })]) {
    h = boot(CALIBRATED, state);
    assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 301, y: 201 } }).ok, false, JSON.stringify(state));
    assert.deepStrictEqual(h.sent, []);
  }
});
test('go to: already there sends nothing; a bad point is refused', () => {
  const h = boot(CALIBRATED);
  assert.deepStrictEqual(h.ask({ action: 'goto', why: 'crosshair', to: { x: 300, y: 200 } }), { ok: true, dx: 0, dy: 0, command: '' });
  for (const to of [null, {}, { x: 'a', y: 1 }, { x: Infinity, y: 1 }, { x: 1e12, y: 0 }, [1, 2]]) assert.strictEqual(h.ask({ action: 'goto', why: 'crosshair', to }).ok, false, JSON.stringify(to));
  assert.deepStrictEqual(h.sent, []);
});
test('zero at a point found in the picture: the tool there would read X0 Y0, the same in mm and inch mode', () => {
  const h = boot(CALIBRATED);
  const r = h.ask({ action: 'zero', target: 'at', point: { x: 250.5, y: 180.25 }, what: 'hole centre' });
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual([r.x, r.y], [49.5, 19.75]);
  assert.strictEqual(h.sent.length, 1);
  assert.ok(ZERO_LINE.test(h.sent[0].line));
  assert.ok(Math.abs(evalWord(h.sent[0].line, 'X', true) - 49.5) < 1e-9 && Math.abs(evalWord(h.sent[0].line, 'X', false) - 49.5 / 25.4) < 1e-9);
  assert.ok(/X\/Y zero at hole centre\)$/.test(h.sent[0].shown), h.sent[0].shown);
  // Odd words from the window are cleaned for the console line.
  h.now += 5000;
  h.ask({ action: 'zero', target: 'at', point: { x: 250, y: 180 }, what: 'tag #7 <script>alert(1)</script>' + 'x'.repeat(80) });
  assert.ok(!/[<>()]/.test(h.sent[1].shown.replace(/\(Spindle Camera: X\/Y zero at /, '').replace(/\)$/, '')), h.sent[1].shown);
});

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

// ---- jog buttons -----------------------------------------------------------------

test('jog: each button sends one X or Y jog line, the same as ncSender\'s own jog panel', () => {
  const h = boot();
  const want = { 'x+': '$J=G91 G21 X1 F2000', 'x-': '$J=G91 G21 X-1 F2000', 'y+': '$J=G91 G21 Y1 F2000', 'y-': '$J=G91 G21 Y-1 F2000' };
  for (const dir of Object.keys(want)) {
    const r = h.ask({ action: 'jog', dir, step: 1, feed: 2000 });
    assert.strictEqual(r.ok, true, dir);
    h.now += 1000;
  }
  assert.deepStrictEqual(h.sent.map((s) => s.line), Object.values(want));
  for (const s of h.sent) assert.ok(/\(Spindle Camera: jog\)$/.test(s.shown), s.shown);
});

test('jog: every allowed step and feed, and nothing else', () => {
  const h = boot();
  for (const step of [0.1, 1, 10]) for (const feed of [500, 1000, 2000]) {
    assert.strictEqual(h.ask({ action: 'jog', dir: 'x-', step, feed }).ok, true);
    h.now += 1000;
  }
  assert.strictEqual(h.sent.length, 9);
  assert.strictEqual(h.sent[0].line, '$J=G91 G21 X-0.1 F500');
  assert.strictEqual(h.sent[8].line, '$J=G91 G21 X-10 F2000');
  for (const s of h.sent) assert.ok(JOG_LINE.test(s.line), s.line);
  const bad = [[0, 2000], [-1, 2000], [100, 2000], [0.5, 2000], ['1', 2000], [null, 2000], [NaN, 2000], [1, 3000], [1, 0], [1, '2000'], [1, null], [1, 1e9]];
  for (const [step, feed] of bad) {
    h.now += 1000;
    const r = h.ask({ action: 'jog', dir: 'x+', step, feed });
    assert.strictEqual(r.ok, false, JSON.stringify([step, feed]));
    assert.ok(/not allowed/.test(r.error) && /was not moved/.test(r.error), r.error);
  }
  assert.strictEqual(h.sent.length, 9);
});

test('jog: never Z, never the spindle, only the four directions', () => {
  const h = boot();
  for (const dir of ['z+', 'z-', 'Z+', 'X+', 'x', '+', 'xy+', 'x+ ', '', null, 5, {}, ['x+']]) {
    h.now += 1000;
    const r = h.ask({ action: 'jog', dir, step: 1, feed: 2000 });
    assert.strictEqual(r.ok, false, JSON.stringify(dir));
    assert.ok(/Unknown jog direction/.test(r.error), r.error);
  }
  assert.strictEqual(h.sent.length, 0);
  h.ask({ action: 'jog', dir: 'y+', step: 10, feed: 2000 });
  assert.ok(!/Z|M\d|S\d|G90|G0\b|G1\b/.test(h.sent[0].line), h.sent[0].line);
});

test('jog: refused, with nothing sent, whenever the machine is not idle and free (a jog still running is fine)', () => {
  for (const [name, state, why] of BLOCKED_STATES) {
    const h = boot(undefined, state);
    const r = h.ask({ action: 'jog', dir: 'x+', step: 1, feed: 2000 });
    if (name === 'jogging') {
      assert.strictEqual(r.ok, true, 'the next press while a jog runs is sent, like ncSender does');
      assert.strictEqual(h.sent.length, 1);
      continue;
    }
    assert.strictEqual(r.ok, false, name);
    assert.ok(why.test(r.error) && /was not moved/.test(r.error), name + ': ' + r.error);
    assert.strictEqual(h.sent.length, 0, name);
  }
});

test('jog: needs no calibration; zero and move still refuse while jogging', () => {
  const h = boot(undefined, Object.assign({}, IDLE, { machineStatus: 'Jog' }));
  assert.strictEqual(h.ask({ action: 'jog', dir: 'y-', step: 0.1, feed: 500 }).ok, true);
  const st = h.ask({ action: 'status' });
  assert.strictEqual(st.jogBlocked, '');
  assert.ok(/must be idle/.test(st.blocked), 'zero and move need the machine to stand still');
  const h2 = boot(CALIBRATED, Object.assign({}, IDLE, { machineStatus: 'Jog' }));
  assert.strictEqual(h2.ask({ action: 'move', target: 'tool' }).ok, false);
  assert.strictEqual(h2.ask({ action: 'zero', target: 'crosshair' }).ok, false);
  assert.strictEqual(h2.sent.length, 0);
});

test('jog: one event that arrives twice is one jog; quick presses are each sent', () => {
  const h = boot();
  assert.strictEqual(h.ask({ action: 'jog', dir: 'x+', step: 1, feed: 2000 }).ok, true);
  h.now += 30;
  const r = h.ask({ action: 'jog', dir: 'x+', step: 1, feed: 2000 });
  assert.strictEqual(r.ok, false);
  assert.ok(/a moment ago/.test(r.error));
  h.now += 100;
  assert.strictEqual(h.ask({ action: 'jog', dir: 'x+', step: 1, feed: 2000 }).ok, true, 'a second press a little later is a second step');
  assert.strictEqual(h.sent.length, 2);
  h.now -= 60000;
  assert.strictEqual(h.ask({ action: 'jog', dir: 'x-', step: 1, feed: 2000 }).ok, true, 'a clock that went back does not block jogging');
});

test('jog: the status reports the last jog, and a host fault while sending is reported, not thrown', () => {
  const h = boot();
  h.ask({ action: 'jog', dir: 'y+', step: 10, feed: 1000 });
  const st = h.ask({ action: 'status' });
  assert.deepStrictEqual({ dir: st.lastJog.dir, step: st.lastJog.step, feed: st.lastJog.feed }, { dir: 'y+', step: 10, feed: 1000 });
  const h2 = boot();
  h2.stateThrows = true;
  const r = h2.ask({ action: 'jog', dir: 'y+', step: 1, feed: 2000 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(h2.sent.length, 0);
  // Found in the bug hunt: a host that fails while sending must give an answer, not an exception.
  const h3 = boot();
  h3.sendThrows = true;
  const r3 = h3.ask({ action: 'jog', dir: 'x-', step: 1, feed: 2000 });
  assert.strictEqual(r3.ok, false);
  assert.ok(/Could not jog: host fault while sending/.test(r3.error), r3.error);
});

test('jog: the status says when and why the jog buttons are off', () => {
  assert.strictEqual(boot().ask({ action: 'status' }).jogBlocked, '');
  for (const [name, state, why] of BLOCKED_STATES) {
    const st = boot(undefined, state).ask({ action: 'status' });
    if (name === 'jogging') { assert.strictEqual(st.jogBlocked, '', name); continue; }
    assert.ok(why.test(st.jogBlocked), name + ': ' + st.jogBlocked);
  }
});

test('jog held: one jog over the travel, cancelled with 0x85 when let go', () => {
  const h = boot(CALIBRATED);
  let r = h.ask({ action: 'joghold', dir: 'x+', feed: 2000, id: 'a1' });
  assert.strictEqual(r.ok, true, r.error);
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['$J=G91 G21 X400.000 F2000'], 'no travel known: 400 mm, ncSender\'s own default');
  assert.ok(/jog while held/.test(h.sent[0].shown));
  assert.deepStrictEqual(h.ask({}).held, { id: 'a1', dir: 'x+' });
  r = h.ask({ action: 'joghold', dir: 'y+', feed: 2000, id: 'a2' });
  assert.strictEqual(r.ok, false, 'a second hold while one runs sends nothing');
  assert.strictEqual(h.sent.length, 1);
  h.ask({ action: 'jogstop' });
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['$J=G91 G21 X400.000 F2000', '\x85']);
  assert.strictEqual(h.ask({}).held, null);
});

test('jog held: let go before the press reached the plugin (the two requests overtook each other): it never moves', () => {
  const h = boot(CALIBRATED);
  h.ask({ action: 'jogstop', id: 'r1' });
  const r = h.ask({ action: 'joghold', dir: 'x+', feed: 2000, id: 'r1' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.letGo, true);
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['\x85'], 'only the cancel, never the long jog');
  assert.strictEqual(h.ask({}).held, null);
  const r2 = h.ask({ action: 'joghold', dir: 'x+', feed: 2000, id: 'r2' });
  assert.strictEqual(r2.ok, true, 'the next press works as usual');
  h.ask({ action: 'jogstop', id: 'r2' });
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['\x85', '$J=G91 G21 X400.000 F2000', '\x85']);
});

test('power saving: the window and the guide give the camera firmware\'s own rest time', () => {
  const fs2 = require('fs'), path2 = require('path');
  const h = fs2.readFileSync(path2.join(__dirname, '..', 'firmware', 'main', 'cam_power.h'), 'utf8');
  const fwRest = Number(/#define CAM_REST_AFTER_S\s+(\d+)/.exec(h)[1]);
  const page = fs2.readFileSync(path2.join(__dirname, '..', 'plugin', 'config.html'), 'utf8');
  assert.strictEqual(Number(/var CAM_REST_S = (\d+);/.exec(page)[1]), fwRest, 'the Devices page');
  // The guide takes the number from the window when it is built (docs/guide/build.mjs).
  const guide = fs2.readFileSync(path2.join(__dirname, '..', 'docs', 'guide', 'guide.html'), 'utf8');
  const build = fs2.readFileSync(path2.join(__dirname, '..', 'docs', 'guide', 'build.mjs'), 'utf8');
  assert.ok(guide.includes('about __REST__ seconds') && build.includes("REST: num('CAM_REST_S', page)"), 'the guide');
  const fwReadme = fs2.readFileSync(path2.join(__dirname, '..', 'firmware', 'README.md'), 'utf8');
  assert.ok(fwReadme.includes(fwRest + ' seconds'), 'the firmware README');
});

test('jog held: the travel comes from $130 / $131, never Z, never a made-up direction or feed', () => {
  const h = boot(CALIBRATED);
  vm.runInContext('pluginContext.getFirmwareSetting = function (n) { return n === 130 ? 1260 : n === 131 ? "850.5" : 9; }', h.sb);
  h.ask({ action: 'joghold', dir: 'x-', feed: 500, id: 't1' }); h.ask({ action: 'jogstop' });
  h.ask({ action: 'joghold', dir: 'y+', feed: 500, id: 't2' }); h.ask({ action: 'jogstop' });
  assert.deepStrictEqual(h.sent.filter((x) => x.line !== '\x85').map((x) => x.line), ['$J=G91 G21 X-1260.000 F500', '$J=G91 G21 Y850.500 F500']);
  for (const odd of ['0', '-5', '99999', 'abc', 'null', 'throw']) {
    const g = boot(CALIBRATED);
    vm.runInContext('pluginContext.getFirmwareSetting = function () { ' + (odd === 'throw' ? 'throw new Error("x")' : 'return ' + JSON.stringify(odd)) + '; }', g.sb);
    g.ask({ action: 'joghold', dir: 'x+', feed: 500, id: 'o' });
    assert.strictEqual(g.sent[0].line, '$J=G91 G21 X400.000 F500', 'a travel that makes no sense: ' + odd);
  }
  assert.ok(h.sent.every((x) => !/Z|M3|M4|S\d/.test(x.line)), 'never Z or the spindle');
});

test('jog held: stopped by the plugin itself when the window stops saying it is held', () => {
  const h = boot(CALIBRATED);
  h.ask({ action: 'joghold', dir: 'y-', feed: 1000, id: 'k1' });
  for (let t = 0; t < 3000; t += 250) { h.now += 250; h.ask({ action: 'jogkeep', id: 'k1' }); h.tick(); }
  assert.strictEqual(h.sent.length, 1, 'kept alive: still moving');
  h.now += 600; h.tick();
  assert.strictEqual(h.sent.length, 1, 'not yet: under a second without word');
  h.now += 600; h.tick();
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['$J=G91 G21 Y-400.000 F1000', '\x85'], 'over a second without word: cancelled');
  assert.ok(/stopped saying/.test(h.ask({}).lastHeldStop.why));
  h.now += 5000; h.tick();
  assert.strictEqual(h.sent.length, 2, 'cancelled once');
});

test('jog held: a "still held" for a press this script does not know cancels at once (the script restarted)', () => {
  const h = boot(CALIBRATED);
  const r = h.ask({ action: 'jogkeep', id: 'old' });
  assert.strictEqual(r.held, false);
  assert.deepStrictEqual(h.sent.map((x) => x.line), ['\x85']);
  h.ask({ action: 'jogstop' });
  assert.strictEqual(h.sent.length, 2, 'let go always sends the cancel, even with nothing known to run');
});

test('jog held: refused with nothing sent when the machine is not free, or the request is nonsense', () => {
  for (const [name, state] of BLOCKED_STATES.filter(([n]) => n !== 'jogging')) {   // a step jog still running is fine, as for a press
    const h = boot(CALIBRATED, state);
    const r = h.ask({ action: 'joghold', dir: 'x+', feed: 2000, id: 'b' });
    assert.strictEqual(r.ok, false, name);
    assert.deepStrictEqual(h.sent, [], name);
  }
  const h = boot(CALIBRATED);
  for (const bad of [{ dir: 'z+', feed: 2000, id: 'c' }, { dir: 'x+', feed: 9999, id: 'c' }, { dir: 'x+', feed: 2000 }, { dir: 'x+', feed: 2000, id: 'a b;$H' }, { dir: ['x+'], feed: 2000, id: 'c' }, {}]) {
    const r = h.ask(Object.assign({ action: 'joghold' }, bad));
    assert.strictEqual(r.ok, false, JSON.stringify(bad));
  }
  assert.deepStrictEqual(h.sent, []);
  h.sendThrows = true;
  const r = h.ask({ action: 'joghold', dir: 'x+', feed: 2000, id: 'e' });
  assert.strictEqual(r.ok, false, 'a host fault is reported');
  assert.strictEqual(h.ask({}).held, null, 'and nothing is left marked as running');
});

test('jog: the window offers exactly the steps and feeds the script accepts', () => {
  const page = fs.readFileSync(path.join(PLUGIN_DIR, 'config.html'), 'utf8');
  const arr = (src, name) => JSON.parse(new RegExp(name + ' = (\\[[^\\]]*\\])').exec(src)[1]);
  assert.deepStrictEqual(arr(page, 'JOG_STEPS'), arr(RAW_SOURCE, 'SC_JOG_STEPS'));
  assert.deepStrictEqual(arr(page, 'JOG_FEEDS'), arr(RAW_SOURCE, 'SC_JOG_FEEDS'));
  const steps = [...page.matchAll(/data-step="([\d.]+)"/g)].map((m) => Number(m[1]));
  const feeds = [...page.matchAll(/<option value="(\d+)">\d+ mm\/min<\/option>/g)].map((m) => Number(m[1]));
  assert.deepStrictEqual(steps, arr(RAW_SOURCE, 'SC_JOG_STEPS'));
  assert.deepStrictEqual(feeds, arr(RAW_SOURCE, 'SC_JOG_FEEDS'));
  const dirs = [...page.matchAll(/data-dir="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual(dirs, ['x+', 'x-', 'y+', 'y-']);
});

// ---- everything at once ------------------------------------------------------

test('whatever is asked, only the three known lines are ever sent, and only when idle and free', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const num = () => pick([0, 1, -1, 40, -20, 399.9, 400.1, 4999, 5001, 1e9, NaN, null, 'x', undefined, 0.0004, -0.0004, 123.4567]);
  for (let i = 0; i < 4000; i++) {
    const state = pick([IDLE, IDLE, IDLE].concat(BLOCKED_STATES.map((b) => b[1])));
    const saved = pick([undefined, CALIBRATED, { offset: { x: num(), y: num() } }, { offset: pick([null, 'x', 7, []]) }]);
    const h = boot(saved, state);
    const req = { action: pick(['zero', 'move', 'jog', 'status', 'x', undefined]), target: pick(['crosshair', 'point', 'tool', 'camera', 'x', undefined]), point: pick([undefined, null, { x: num(), y: num() }]),
      dir: pick(['x+', 'x-', 'y+', 'y-', 'z+', 'z-', undefined]), step: pick([0.1, 1, 10, num()]), feed: pick([500, 1000, 2000, num()]) };
    const res = h.ask(req);
    const free = state && state.connected === true && state.machineStatus === 'Idle' && state.jobStatus === null;
    const jogFree = state && state.connected === true && (state.machineStatus === 'Idle' || state.machineStatus === 'Jog') && state.jobStatus === null;
    if (req.action === 'jog' ? !jogFree : (!free || !h.cfg.offset)) assert.strictEqual(h.sent.length, 0, JSON.stringify({ req, state, saved }));
    assert.ok(h.sent.length <= 1);
    if (h.sent.length) {
      const line = h.sent[0].line;
      assert.strictEqual(res.ok, true);
      assert.ok(req.action === 'zero' ? ZERO_LINE.test(line) : req.action === 'move' ? MOVE_LINE.test(line) : req.action === 'jog' && JOG_LINE.test(line), line);
      assert.ok(!/Z|M\d|S\d/.test(line), line);
      if (req.action === 'jog') assert.ok(line.includes(req.dir.charAt(0).toUpperCase() + (req.dir.charAt(1) === '-' ? '-' : '') + req.step + ' F' + req.feed), line);
      else if (req.action === 'zero') for (const axis of ['X', 'Y']) assert.ok(Math.abs(evalWord(line, axis, true)) <= 5000, line);
      else for (const v of /X(-?[\d.]+) Y(-?[\d.]+)/.exec(line).slice(1)) assert.ok(Math.abs(Number(v)) <= 400, line);
    } else if (req.action === 'zero' || req.action === 'move' || req.action === 'jog') {
      assert.strictEqual(res.ok, false);
      assert.ok(typeof res.error === 'string' && res.error.length > 0);
    }
  }
});

// ---- words and versions ----------------------------------------------------------

const ROOT = path.join(__dirname, '..');
const readText = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('the version is the same in the manifest, the script, the README and the registry entry', () => {
  const v = MANIFEST.version;
  assert.ok(/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(v), v);
  assert.strictEqual(boot().ask({ action: 'status' }).version, v);
  const readme = readText('README.md');
  assert.ok(readme.includes('**Version ' + v + '**'), 'README names version ' + v);
  assert.ok(readme.includes('`' + MANIFEST.id + '_v' + v + '.zip`'), 'README names the zip of version ' + v);
  for (const other of readme.match(/\d+\.\d+\.\d+-beta\.\d+/g) || []) assert.strictEqual(other, v, 'README names another test version');
  assert.strictEqual(JSON.parse(readText('docs/registry-entry.json')).version, v);
  assert.strictEqual(JSON.parse(readText('docs/registry-entry.json')).id, MANIFEST.id);
});

test('the release notes are in ncSender\'s own format', () => {
  const lines = readText('latest_release.md').replace(/\s+$/, '').split('\n');
  assert.strictEqual(lines[0], "## What's Changed");
  const sections = ['### New Features', '### Improvements', '### Bug Fixes'];
  const heads = lines.slice(1).filter((l) => l.charAt(0) === '#');
  assert.ok(heads.length >= 1, 'at least one section');
  assert.deepStrictEqual(heads, sections.filter((x) => heads.indexOf(x) >= 0), 'only these sections, each once, in this order');
  let entries = 0;
  lines.slice(1).forEach((l, i) => {
    if (l === '' || l.charAt(0) === '#') return;
    // The animation of this version comes last, from the version's own tag.
    if (i + 2 === lines.length && l === '![The Spindle Camera window in version ' + MANIFEST.version + '](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-spindle-camera/v' + MANIFEST.version + '/docs/demo.gif)') return;
    assert.ok(/^- \*\*[^*:]+\*\*: \S.*\.$/.test(l), 'line ' + (i + 2) + ' is not "- **Topic**: what changed.": ' + l);
    entries++;
  });
  assert.ok(entries >= 1);
  const all = lines.join('\n');
  assert.ok(!/`/.test(all), 'no backticks');
  assert.ok(!/^\s*\|/m.test(all), 'no tables');
  assert.ok(!/[←-⇿☀-➿⬀-⯿️]|[\uD83C-\uD83E][\uDC00-\uDFFF]/.test(all), 'no emoji');
  assert.ok(!/install|\.zip/i.test(all), 'no install section');
  // A test version says so; a stable version names no test version.
  for (const other of all.match(/\d+\.\d+\.\d+(-beta\.\d+)?/g) || []) assert.ok(other === MANIFEST.version || /^2\.0\.\d+$/.test(other) || /^\d+\.\d+$/.test(other), 'names version ' + other);
});

test('the guide (PDF) is there, is for this version, and takes its numbers from the code', () => {
  const readme = readText('README.md'), page = readText('plugin/config.html');
  // The README is short: what the plugin does. Setup and use are in the guide, which the README links.
  const guide = readText('docs/guide/guide.html'), build = readText('docs/guide/build.mjs');
  assert.ok(readme.includes('(docs/Spindle-Camera-Guide.pdf)') && readme.split(/\s+/).length < 450, 'the README links the guide and stays short');
  const pdf = fs.readFileSync(path.join(__dirname, '..', 'docs', 'Spindle-Camera-Guide.pdf')).toString('latin1');
  assert.ok(pdf.slice(0, 5) === '%PDF-' && pdf.includes('/Title (Spindle Camera for ncSender ' + MANIFEST.version + ': setup and use)'), 'the PDF was built for version ' + MANIFEST.version + ' (node docs/guide/build.mjs)');
  for (const img of guide.match(/src="img\/[^"]+"/g)) assert.ok(fs.existsSync(path.join(__dirname, '..', 'docs', 'guide', img.slice(5, -1))), img);
  for (const k of guide.match(/__[A-Z]+__/g)) assert.ok(build.includes(k.slice(2, -2) + ':'), 'the build fills in ' + k);
  assert.ok(build.includes("MAXMOVE: num('SC_MAX_MOVE_MM')") && build.includes("NCS: manifest.platforms.v2") && build.includes("NCSPRO: manifest.platforms['pro-v2']") && build.includes('VERSION: manifest.version'), 'from the code');
  const num = (name) => Number(new RegExp('var ' + name + ' = (\\d+)').exec(RAW_SOURCE)[1]);
  assert.ok(guide.includes('(at most __MAXMOVE__ mm)') && num('SC_MAX_MOVE_MM') > 0, 'the longest move');
  assert.ok(readme.includes('ncSender ' + MANIFEST.platforms.v2 + ' or newer (Pro ' + MANIFEST.platforms['pro-v2'] + ' or newer)') && guide.includes('__NCS__ or newer (Pro __NCSPRO__ or newer)'), 'the ncSender versions');
  assert.strictEqual(Number(/var MAX_POINTS = (\d+)/.exec(page)[1]), num('SC_MAX_POINTS'), 'the window and the script allow the same number of points');
  assert.ok(num('SC_MAX_POINTS') === 12 && page.includes('Twelve points at most.'), 'the window says how many points');
  const arr = (name) => JSON.parse(new RegExp('var ' + name + ' = (\\[[^\\]]*\\])').exec(RAW_SOURCE)[1]);
  const steps = arr('SC_JOG_STEPS'), feeds = arr('SC_JOG_FEEDS');
  assert.ok(guide.includes('steps __STEPS__ mm, feed __FEEDS__ mm/min') && guide.includes('(at most __MAXSTEP__ mm)'), 'the jog steps and feeds');
  assert.deepStrictEqual([JSON.parse(/JOG_STEPS = (\[[^\]]*\])/.exec(page)[1]), JSON.parse(/JOG_FEEDS = (\[[^\]]*\])/.exec(page)[1])], [steps, feeds], 'the window (which the guide reads) and the script have the same steps and feeds');
  const notes = readText('latest_release.md');
  if (/Jog/.test(notes)) assert.ok(notes.includes(steps.slice(0, -1).join(', ') + ' or ' + steps[steps.length - 1] + ' mm'), 'the release notes give the same steps');
  // The colour sliders have the ends the camera firmware has.
  const fw = readText('firmware/main/cam_picture.c');
  const def = (name) => Number(new RegExp('#define ' + name + '\\s+\\(?(-?\\d+)').exec(fw)[1]);
  const ends = (id) => { const m = new RegExp('id="' + id + '" type="range" min="(-?\\d+)" max="(-?\\d+)"').exec(page); return [Number(m[1]), Number(m[2])]; };
  assert.deepStrictEqual([ends('sc-pic-red'), ends('sc-pic-blue'), ends('sc-pic-exposure'), ends('sc-pic-brightness')],
    [[def('GAIN_MIN'), def('GAIN_MAX')], [def('GAIN_MIN'), def('GAIN_MAX')], [def('EXPOSURE_MIN'), def('EXPOSURE_MAX')], [def('BRIGHT_MIN'), def('BRIGHT_MAX')]]);
  assert.ok(page.includes('var PIC_RANGE = { red: [' + def('GAIN_MIN') + ', ' + def('GAIN_MAX') + '], blue: [' + def('GAIN_MIN') + ', ' + def('GAIN_MAX') + '], exposure: [' + def('EXPOSURE_MIN') + ', ' + def('EXPOSURE_MAX') + '], brightness: [' + def('BRIGHT_MIN') + ', ' + def('BRIGHT_MAX') + '] };'), 'the window checks camera answers against the firmware limits');
  assert.ok(page.includes('Update it to camera firmware ' + /#define CAM_PICTURE_SINCE "([\d.]+)"/.exec(readText('firmware/main/cam_picture.h'))[1] + ' '), 'the firmware version the colour settings need');
  // Firmware over Wi-Fi: the window names the first firmware that can do it, and looks for firmware where the flasher is.
  const upd = readText('firmware/main/cam_update.h');
  assert.ok(page.includes('Flash camera firmware ' + /#define CAM_UPDATE_SINCE "([\d.]+)"/.exec(upd)[1] + ' or newer once by USB'), 'the first firmware that updates over Wi-Fi');
  const site = /var FW_SITE = '([^']+)';/.exec(page)[1];
  assert.ok(/^https:\/\/gedas-dev\.github\.io\/ncsender-plugin-spindle-camera\/flasher\/$/.test(site), site);
  assert.ok(readme.includes(site) && guide.includes(site), 'the README and the guide give the same flasher address');
  const list = JSON.parse(readText('docs/flasher/manifest.json'));
  assert.strictEqual(list.firmwares[0].id, /var FW_ID = '([^']+)';/.exec(page)[1], 'the newest firmware in the flasher list is the one the window looks for');
  assert.strictEqual(list.firmwares[0].version, /#define CAM_FW_VERSION "([\d.]+)"/.exec(upd)[1], 'and it is the version of the firmware source');
  for (const v of list.firmwares[0].builds['ESP32-P4'].variants) assert.ok(v.parts.some((p) => /(^|\/)app\.bin$/.test(p.path)) && ['rev3', 'rev1'].indexOf(v.id) >= 0, 'each chip revision has its app.bin');
  // Autofocus: the window asks the address the firmware answers, and starts a run the way the firmware reads it.
  const focusC = readText('firmware/main/cam_focus.c');
  assert.ok(focusC.includes('.uri = "/api/focus"') && page.includes("u.page + 'api/focus'") && page.includes("run ? '?run=1' : ''") && focusC.includes('strcmp(text, "1") == 0'), 'the focus address and the run mark');
  for (const st of ['starting', 'focusing', 'focused', 'failed', 'error', 'none']) assert.ok(focusC.includes('"' + st + '"') && /var FOC_STATES = \[[^\]]*\]/.exec(page)[0].includes("'" + st + "'"), 'state ' + st);
  assert.ok(list.firmwares.some((f) => f.version === /#define CAM_FOCUS_SINCE "([\d.]+)"/.exec(readText('firmware/main/cam_focus.h'))[1] && f.builds['ESP32-S3']), 'the first firmware with autofocus is in the flasher');
  // Chip sleep: the S3 build has it switched on, keeps awake with a computer on USB, and the window reads what the firmware says.
  const s3cfg = readText('firmware/sdkconfig.defaults.esp32s3');
  for (const k of ['CONFIG_PM_ENABLE=y', 'CONFIG_FREERTOS_USE_TICKLESS_IDLE=y', 'CONFIG_USJ_NO_AUTO_LS_ON_CONNECTION=y']) assert.ok(s3cfg.includes(k), k);
  assert.ok(!/CONFIG_PM_ENABLE/.test(readText('firmware/sdkconfig.defaults') + readText('firmware/sdkconfig.defaults.esp32p4')), 'the ESP32-P4 builds are left as they were');
  assert.ok(readText('firmware/main/cam_update.c').includes('\\"chipSleeps\\":%s') && page.includes('sleeps: r.chipSleeps === true'), 'chipSleeps');
  const example = readText('firmware/main/simple_video_server_example.c');
  assert.ok(/cam_power_awake\(true\);\s+ESP_GOTO_ON_ERROR\(ioctl\(wc->video\[i\]\.fd, VIDIOC_STREAMON/.test(example) && /wc->video\[i\]\.streaming = true;\s+cam_focus_camera_on\(\);/.test(example), 'awake and focused from power-up');
  assert.strictEqual(/var FOC_SINCE = '([\d.]+)';/.exec(page)[1], /#define CAM_FOCUS_SINCE "([\d.]+)"/.exec(readText('firmware/main/cam_focus.h'))[1], 'and the window asks cameras from that firmware on');
  assert.ok(readText('docs/guide/guide.html').includes('(camera firmware 0.5 or newer): the camera focuses by itself each time it starts'), 'the guide names the firmware that focuses');
  assert.strictEqual(new Set(list.firmwares.map((f) => f.id)).size, list.firmwares.length, 'every firmware in the flasher list has its own id (0.3 used to flash the newest)');
  // The ESP32-S3 camera board: its build is under the chip name the window looks it up by.
  const s3 = list.firmwares[0].builds['ESP32-S3'];
  assert.ok(s3 && s3.variants.length === 1 && s3.variants[0].id === 's3' && s3.variants[0].parts.some((p) => /ESP32-S3\/app\.bin$/.test(p.path)), 'the ESP32-S3 build has its app.bin');
  assert.ok(/var FW_BUILDS = \{ rev3: 'ESP32-P4', rev1: 'ESP32-P4', s3: 'ESP32-S3' \};/.test(page) && page.includes("found.builds[fwBuildChip(build)]"), 'the window picks the build list by the chip of the camera');
  assert.ok(readText('firmware/main/cam_update.c').includes('#if CONFIG_IDF_TARGET_ESP32S3\n#define BUILD_NAME "s3"'), 'and the S3 firmware calls its build s3');
  // The window's limits for the firmware file are the firmware's own.
  const chk = readText('firmware/main/cam_update_check.h');
  assert.ok(page.includes('bytes.length < ' + /#define CAM_UPDATE_HEAD_BYTES\s+(\d+)/.exec(chk)[1] + ' '), 'the smallest file the camera looks at');
  assert.ok(readText('firmware/main/cam_update.c').includes('#define UPDATE_HEADER       "X-CncCam-Update"') && page.includes("x.setRequestHeader('X-CncCam-Update', '1');"), 'the mark of an update request');
});

// ---- "Update now" in the window: runs the window's own update code against a fake ncSender ----------
// The fetches answer at once (a synchronous stand-in for promises), so every step can be checked in order.
function updWorld(html, P, closeId, opts) {
  opts = opts || {};
  const start = html.indexOf('// ---- Update this plugin from its own window');
  const from = html.indexOf('(function () {', start), end = html.indexOf('\n  })();\n', from) + 8;
  if (start < 0 || from < 0 || end < 8) throw new Error('update code not found in the window');
  const code = html.slice(from, end);
  const sync = (v, bad) => ({ then(a, b) { try { if (bad) return b ? sync(b(v)) : sync(v, true); const r = a ? a(v) : v; return r && r.then ? r : sync(r); } catch (e) { return sync(e, true); } }, catch(b) { return this.then(null, b); } });
  const w = { calls: [], job: null, info: { hasUpdate: false, currentVersion: '1.0.0' }, updateAnswer: { status: 200, body: { success: true } }, stateDown: false, closed: 0, timers: [], intervals: [] };
  const els = {};
  // as in a page, textContent and innerHTML are one content: setting either replaces it
  const elem = (id) => els[id] || (els[id] = { id, hidden: id === P + '-upd' || id === P + '-upd-list', _c: '', className: '', disabled: false, on: {},
    get textContent() { return this._c.replace(/<[^>]*>/g, ''); }, set textContent(v) { this._c = String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); },
    get innerHTML() { return this._c; }, set innerHTML(v) { this._c = String(v); },
    addEventListener(t, f) { this.on[t] = f; }, click() { if (id === closeId) w.closed++; if (this.on.click) this.on.click(); } });
  const res = (status, body) => ({ ok: status >= 200 && status < 300, status, json: () => body === undefined ? sync(new Error('no json'), true) : sync(body) });
  const fetch = (url, o) => {
    const m = (o && o.method) || 'GET'; w.calls.push(m + ' ' + url);
    if (/\/check-update$/.test(url)) return sync(res(200, w.info));
    if (/\/api\/server-state$/.test(url)) return w.stateDown ? sync(new Error('offline'), true) : sync(res(200, { jobLoaded: w.job ? { status: w.job } : null }));
    if (/\/update$/.test(url) && m === 'POST') return sync(res(w.updateAnswer.status, w.updateAnswer.body));
    return sync(res(404, {}));
  };
  const root = { querySelector: (sel) => elem(sel.slice(1)) };
  const fn = new Function('root', 'document', 'fetch', 'setTimeout', 'setInterval', 'clearInterval', 'BASE', 'apiBase', 'PLUGIN_ID', code);
  fn(root, { body: { contains: () => true } }, fetch, (f) => w.timers.push(f), (f) => { w.intervals.push(f); return 1; }, () => {}, 'http://nc', () => 'http://nc', opts.id || 'my.plugin');
  w.el = elem; w.P = P;
  w.open = () => { w.timers.splice(0).forEach((f) => f()); };   // the first check, 1.2 s after opening
  w.later = () => { w.intervals.forEach((f) => f()); };         // the 30-minute re-check
  w.text = () => elem(P + '-upd-text').textContent;
  w.go = () => elem(P + '-upd-go').click();
  w.updates = () => w.calls.filter((c) => /^POST .*\/update$/.test(c)).length;
  return w;
}
const UPD_NEW = { hasUpdate: true, currentVersion: '1.0.0', latestVersion: '1.1.0', releaseNotes: "## What's Changed\n\n### New Features\n- **Update**: from the window.\n\n### Bug Fixes\n- **Text**: <b>no</b> markup.\n" };
const UPD_CASES = [
  ['no update: nothing is shown and nothing is installed', (w, ok) => {
    w.open(); ok(w.el(w.P + '-upd').hidden === true, 'hidden'); w.go(); ok(w.updates() === 0, 'no update call');
    ok(w.calls[0] === 'GET http://nc/api/plugins/my.plugin/check-update', 'asks ncSender for this plugin: ' + w.calls[0]);
  }],
  ['an update: the banner names both versions and opening the window installs nothing', (w, ok) => {
    w.info = UPD_NEW; w.open();
    ok(w.el(w.P + '-upd').hidden === false, 'shown');
    ok(w.text() === 'Version 1.1.0 of this plugin is ready. You have 1.0.0. Your settings are kept.', w.text());
    ok(w.updates() === 0 && w.calls.every((c) => /^GET /.test(c)), 'only questions are sent');
  }],
  ["What's new shows the release notes, with any markup in them shown as text", (w, ok) => {
    w.info = UPD_NEW; w.open(); w.el(w.P + '-upd-notes').click();
    const l = w.el(w.P + '-upd-list');
    ok(l.hidden === false, 'list shown');
    ok(l.innerHTML === '<h5>New Features</h5><li><b>Update</b>: from the window.</li><h5>Bug Fixes</h5><li><b>Text</b>: &lt;b&gt;no&lt;/b&gt; markup.</li>', l.innerHTML);
    w.el(w.P + '-upd-notes').click(); ok(l.hidden === true, 'hidden again');
  }],
  ['a running or paused job blocks the update', (w, ok) => {
    w.info = UPD_NEW; w.open();
    ['running', 'paused'].forEach((j) => { w.job = j; w.go(); ok(w.text() === 'A job is running or paused. Update the plugin when the job has finished.', w.text()); });
    ok(w.updates() === 0, 'no update call');
    w.job = 'completed'; w.go(); ok(w.updates() === 1, 'a finished job does not block');
  }],
  ['if the job state cannot be read, nothing is updated', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.stateDown = true; w.go();
    ok(w.updates() === 0, 'no update call'); ok(/Couldn't ask ncSender whether a job is running/.test(w.text()), w.text());
  }],
  ['a failed update is told, with what ncSender said, and can be tried again', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.updateAnswer = { status: 400, body: { error: 'download failed' } }; w.go();
    ok(w.text() === 'The update did not work: download failed. Try again, or update under Settings > Plugins.', w.text());
    ok(w.el(w.P + '-upd-go').textContent === 'Try again', 'button');
    w.updateAnswer = { status: 500, body: undefined }; w.go(); ok(/ncSender answered 500/.test(w.text()), w.text());
    w.updateAnswer = { status: 200, body: { success: true } }; w.go(); ok(w.updates() === 3 && /^Updated to 1.1.0\./.test(w.text()), w.text());
  }],
  ['after the update: reopen the window, the button closes it, and it is not installed twice', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.go();
    ok(w.text() === 'Updated to 1.1.0. Close this window and open it again to use the new version.', w.text());
    ok(w.el(w.P + '-upd-go').textContent === 'Close', 'button reads Close');
    w.go(); ok(w.closed === 1 && w.updates() === 1, 'Close closes and does not update again');
    const before = w.calls.length; w.later(); ok(w.calls.length === before, 'no more checks after the update');
  }],
  ['an update that appears later is found by the 30-minute check', (w, ok) => {
    w.open(); ok(w.el(w.P + '-upd').hidden === true, 'nothing at first');
    w.info = UPD_NEW; w.later(); ok(w.el(w.P + '-upd').hidden === false, 'shown later');
  }],
  ['nonsense from check-update is ignored', (w, ok) => {
    w.info = UPD_NEW; w.open(); w.info = { hasUpdate: 'yes' }; w.later();
    ok(w.text() === 'Version 1.1.0 of this plugin is ready. You have 1.0.0. Your settings are kept.', 'the last good answer stays');
  }]
];
const UPD_HTML = require('fs').readFileSync(require('path').join(__dirname, '..', 'plugin', 'config.html'), 'utf8');
UPD_CASES.forEach(([name, fn]) => test('update from the window: ' + name, () => fn(updWorld(UPD_HTML, 'scu', 'sc-close'), (c, what) => { if (!c) throw new Error(what || 'condition is false'); })));
test('update from the window: only Update now installs, and only after asking about the job', () => {
  const code = UPD_HTML.slice(UPD_HTML.indexOf('// ---- Update this plugin from its own window'));
  const posts = code.split("method: 'POST'").length - 1;
  if (posts !== 1) throw new Error('one POST in the update code, found ' + posts);
  const go = code.slice(code.indexOf("el('scu-upd-go').addEventListener"));
  if (!(go.indexOf('jobBusy()') >= 0 && go.indexOf('jobBusy()') < go.indexOf("/update'"))) throw new Error('the job is asked about before the update');
  if (/window\.(confirm|alert)\(/.test(code)) throw new Error('no browser dialogs');
});

// ---- run ---------------------------------------------------------------------

test('release: a push never replaces the files of a version that is already published', () => {
  const w = require('fs').readFileSync(require('path').join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  const step = w.slice(w.indexOf('- name: Create or update release'), w.indexOf('- name: Announce on Discord'));
  const want = [/REBUILD: \$\{\{ github\.event_name == 'workflow_dispatch' && !inputs\.announce \}\}/, /if \[ "\$REBUILD" = "true" \]; then\s+gh release upload "\$TAG" dist\/\* --clobber/];
  if (!want.every((re) => re.test(step)) || step.split('--clobber').length !== 2) throw new Error('only Run workflow may build a published version again');
});

let failed = 0;
for (const t of tests) {
  try { t.fn(); console.log('ok   ' + t.name); }
  catch (e) { failed++; console.log('FAIL ' + t.name + '\n     ' + String(e && e.message ? e.message : e).split('\n').join('\n     ')); }
}
console.log('\n' + (tests.length - failed) + ' of ' + tests.length + ' tests passed.');
process.exit(failed ? 1 : 0);
