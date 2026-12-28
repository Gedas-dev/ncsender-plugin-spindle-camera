/*
 * Spindle Camera - ncSender plugin (server side).
 *
 * Runs inside ncSender's embedded JS engine. It keeps the camera settings and
 * the camera-to-tool offset, reports the machine position to the camera
 * window, and sets the X/Y work zero when the user asks for it.
 *
 * What it sends to the controller. These only after the user pressed a button
 * in the camera window, with the machine connected and idle and no job running
 * or paused:
 *   - one G10 L20 (set work zero, X and Y only),
 *   - one X/Y jog by the camera offset, to put the tool where the crosshair
 *     was, or the camera where the tool was,
 *   - one X or Y jog step, or one jog that lasts while a jog button is held
 *     (like ncSender's own), and
 *   - X/Y jogs to a place in the picture. Calibrating the picture and tracing
 *     a bigger area send a row of these, one after the other, after one press;
 *     Stop, closing the window, an alarm or a hold ends the row.
 * And by itself, on a timer:
 *   - the jog cancel (0x85) when the window goes away while a jog button is
 *     held, and
 *   - M64 P<n> for the camera's own power, only when the user has chosen an
 *     output for it, and only with the machine idle and no job. (An output of
 *     the Wireless I/O board is kept on at any time: nothing of that goes to
 *     the controller.)
 * It never moves Z and never starts the spindle.
 *
 * It does not hook the G-code or the command pipeline, so a fault here cannot
 * block machine commands.
 */

var SC_VERSION = '0.10.0';
var SC_MAX_POINTS = 12;
// ncSender's job states in which no job is active ('' = no job loaded or no state).
var SC_JOB_OVER = ['', 'stopped', 'completed', 'error'];
// Camera power: a controller output (M64 P0 to P7) that feeds the camera its 5 V and is kept on.
var SC_POWER_MAX = 7;
var SC_POWER_GAP_MS = 5000;        // never sent more often than this
// Or an output of the ncWirelessIO board (OUT1 to OUT4), reached through ncSender's Wireless USB.
var SC_XIO_NAME = 'xio';
var SC_XIO_OUTPUTS = 4;
var SC_MAX_MM = 5000;          // no position or offset on a real machine is this large
var SC_ZERO_GAP_MS = 1500;     // ignore a second "set zero" inside this time (double click)
var SC_MOVE_GAP_MS = 1500;     // the same for a second "move"
// A move that has just been sent does not show yet: ncSender can still say Idle, with the old position.
// Until then no zero is set and no move is worked out from that position.
var SC_SETTLE_MS = 600;
var SC_MOVE_FEED = 1500;       // mm/min for the X/Y move
var SC_MAX_MOVE_MM = 400;      // a camera offset is never larger than this
var SC_GOTO_GAP_MS = 250;      // two "go to" lines at least this far apart (the window waits for idle in between)
var SC_GOTO_FEED = 1500;       // mm/min for a "go to" in X and Y
var SC_GOTO_WHY = { crosshair: 'crosshair to the point', tool: 'tool to the point', calibrate: 'picture for the scale', trace: 'picture for the trace', back: 'back to the start', tags: 'picture for the tags' };
var SC_TAG_SIZES = [10, 15, 20, 30, 40];   // mm, the black square of a printed tag
var SC_SIDES = ['outside', 'inside', 'on'];
// The jog buttons: the same line and the same first steps as ncSender's own jog panel.
var SC_JOG_STEPS = [0.1, 1, 10];       // mm
var SC_JOG_FEEDS = [500, 1000, 2000];  // mm/min (2000 is ncSender's own default)
var SC_JOG_DIRS = ['x-', 'x+', 'y-', 'y+'];
var SC_JOG_GAP_MS = 100;       // an event that comes twice inside this time is one press
// Press and hold: the machine moves until the button is let go, like ncSender's own jog panel.
// It is sent as one jog over the machine's travel ($130 / $131, or 400 mm when that is not known) and
// stopped with a jog cancel (0x85) when the button is let go. The window says "still held" every
// 250 ms; when that stops for SC_JOG_KEEP_MS (window closed, computer asleep), the jog is cancelled here.
var SC_JOG_KEEP_MS = 1000;
var SC_JOG_TRAVEL = 400;       // mm, ncSender's own default when the travel is not known
var SC_JOG_CANCEL = '\x85';
var SC_CROSSHAIRS = ['both', 'cross', 'circle', 'off'];
var SC_COLORS = ['green', 'red', 'yellow', 'cyan', 'white'];

// Floating camera window (ncSender Pro's floating panel). The panel is a fixed
// box, SC_FLOAT_W x SC_FLOAT_H (must match "overlay" in manifest.json). The
// page draws the picture at the chosen width in the bottom-right of the box.
var SC_FLOAT_W = 640, SC_FLOAT_H = 360, SC_FLOAT_MIN = 240, SC_FLOAT_DEFAULT = 400;
// The camera window counts as open while it keeps asking; then the floating
// window lets go of the camera, so only one of the two is a viewer.
var SC_WINDOW_ALIVE_MS = 1500;
// The floating window's page asks for the status every 0.7 s while it is on a
// screen. When it has been quiet this long, ncSender is not showing the panel
// (it can close the panel when this script restarts), so it is shown again:
// a few tries close together, then one try now and then.
var SC_PANEL_QUIET_MS = 1600;
var SC_PANEL_RETRY_MS = 2000;
var SC_PANEL_TRIES = 5;
var SC_PANEL_SLOW_MS = 30000;

var SC = {
  cfg: null,
  lastZero: null,              // { at, target, x, y, command }
  lastZeroAt: 0,
  lastMove: null,              // { at, target, dx, dy, command }
  lastMoveAt: 0,
  lastGotoAt: 0,
  lastGoto: null,
  lastJog: null,               // { at, dir, step, feed, command }
  lastJogAt: 0,
  held: null,                  // a jog that runs while a button is held: { id, dir, feed, at, keptAt, command }
  lastHeldStop: null,          // { at, why } why the last held jog was stopped
  windowAt: 0,                 // when the camera window last asked for the status
  panelApplied: false,         // the floating window was shown or hidden after this start
  panelError: '',              // what ncSender said when showing or hiding it failed
  panelSince: 0,               // when it was last switched on, resized or applied after a start
  power: { sent: false, at: 0, out: null, command: '', count: 0 },   // the camera power output: see scPowerStep
  xio: { problem: '', on: false },                                   // the camera's Wireless I/O output, as last read
  xioSeen: { outs: {}, drawbars: 0 },                                // the board's last status
  panelOwnBox: false,          // ncSender shows the floating page in a box of another size than 640 x 360
  panelSeenAt: 0,              // when its page last asked for the status from a visible panel
  panelTryAt: 0,               // when it was last shown
  panelTries: 0,               // how often it was shown since its page was last seen
  panelStored: false           // on/off and size are kept in the plugin's own storage (no restart on a change)
};

function scNum(v, fallback, min, max) {
  // Only a number or a number written as text counts. (Anything else, such as a
  // list or an object, could even throw when it is turned into a number.)
  var n = typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) : NaN);
  if (!isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

// A coordinate in mm: a finite number inside the sane range, or null.
function scCoord(v) {
  if (typeof v !== 'number' || !isFinite(v)) return null;
  if (v < -SC_MAX_MM || v > SC_MAX_MM) return null;
  return Math.round(v * 1000) / 1000;
}

function scXY(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var x = scCoord(raw.x), y = scCoord(raw.y);
  if (x === null || y === null) return null;
  return { x: x, y: y };
}

function scXYZ(raw) {
  var p = scXY(raw);
  if (!p) return null;
  var z = scCoord(raw.z);
  p.z = z === null ? 0 : z;
  return p;
}

// The camera offset: how far the machine moves from "tool on the mark" to
// "crosshair on the mark". Saved by the camera window after calibration.
function scOffset(raw) {
  var p = scXY(raw);
  if (!p) return null;
  var z = scCoord(raw.z);
  return {
    x: p.x,
    y: p.y,
    z: z,                                                     // machine Z during calibration, for the user's reference
    at: typeof raw.at === 'number' && isFinite(raw.at) && raw.at > 0 ? raw.at : 0
  };
}

// The picture calibration: how pixels become millimetres. Saved by the camera window.
// Every number is checked; a calibration with anything out of place is dropped as a whole.
function scLens(raw) {
  if (!raw || typeof raw !== 'object') return null;
  function fin(v, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi; }
  if (!fin(raw.w, 16, 10000) || !fin(raw.h, 16, 10000) || !fin(raw.n, 16, 10000)) return null;
  if (!fin(raw.cx, -raw.w, 2 * raw.w) || !fin(raw.cy, -raw.h, 2 * raw.h) || !fin(raw.k1, -5, 5) || !fin(raw.k2, -5, 5)) return null;
  if (!raw.g || typeof raw.g.length !== 'number' || raw.g.length !== 6) return null;
  var g = [];
  for (var i = 0; i < 6; i++) { if (!fin(raw.g[i], -1e5, 1e5)) return null; g.push(raw.g[i]); }
  // The map must not squash the picture flat.
  if (Math.abs(g[0] * g[3] - g[1] * g[2]) < 1e-6) return null;
  return {
    w: Math.round(raw.w), h: Math.round(raw.h), n: raw.n, cx: raw.cx, cy: raw.cy, k1: raw.k1, k2: raw.k2, g: g,
    z0: fin(raw.z0, -SC_MAX_MM, SC_MAX_MM) ? raw.z0 : 0,                       // machine Z at calibration
    d0: fin(raw.d0, 1, 2000) ? raw.d0 : null,                                    // camera to the surface then, if measured
    tag: fin(raw.tag, 1, 500) ? raw.tag : null,                                  // the calibration tag's real size, mm
    rms: fin(raw.rms, 0, 100) ? raw.rms : null,
    max: fin(raw.max, 0, 100) ? raw.max : null,
    at: fin(raw.at, 1, 1e15) ? raw.at : 0
  };
}

// The light across the picture, from a picture of white paper (Trace, Even out the light): a coarse grid of
// how bright each part of the picture comes out against its middle. Anything odd: none.
function scFlat(f) {
  if (!f || typeof f !== 'object') return null;
  var cols = f.cols, rows = f.rows, v = f.v, i;
  if (typeof cols !== 'number' || typeof rows !== 'number' || cols !== Math.floor(cols) || rows !== Math.floor(rows) || cols < 2 || rows < 2 || cols > 128 || rows > 128) return null;
  if (typeof f.w !== 'number' || typeof f.h !== 'number' || f.w < 16 || f.h < 16 || f.w > 8192 || f.h > 8192 || f.w !== Math.floor(f.w) || f.h !== Math.floor(f.h)) return null;
  if (!v || typeof v.length !== 'number' || v.length !== cols * rows) return null;
  var out = [];
  for (i = 0; i < v.length; i++) {
    if (typeof v[i] !== 'number' || !(v[i] >= 0.15 && v[i] <= 5)) return null;
    out.push(Math.round(v[i] * 1000) / 1000);
  }
  return { w: f.w, h: f.h, cols: cols, rows: rows, v: out };
}

// Settings of the Vision page: tag size, the trace and the cut. Anything out of range takes its default.
function scVision(raw) {
  if (!raw || typeof raw !== 'object') raw = {};
  var c = raw.cut && typeof raw.cut === 'object' ? raw.cut : {};
  var tag = typeof raw.tagSize === 'number' ? raw.tagSize : 20;
  return {
    tagSize: SC_TAG_SIZES.indexOf(tag) >= 0 ? tag : 20,
    surface: Math.round(scNum(raw.surface, 0, -50, 200) * 1000) / 1000,    // how far the work surface is above the calibration surface, mm
    // trace: the part is darker than what is round it (true), lighter (false), or found by itself ('auto').
    // Settings saved before 0.9.0 keep the true or false they had.
    dark: raw.dark === true || raw.dark === false ? raw.dark : 'auto',
    minArea: Math.round(scNum(raw.minArea, 2, 0, 10000) * 100) / 100,      // mm2: smaller outlines are left out
    shapes: raw.shapes !== false,                                          // trace: outlines as straight lines and true arcs
    by: raw.by === 'light' || raw.by === 'colour' ? raw.by : 'auto',        // trace by brightness, by colour, or whichever shows the part best
    flat: scFlat(raw.flat),                                                // the light across the picture, from white paper
    cut: {
      side: SC_SIDES.indexOf(c.side) >= 0 ? c.side : 'outside',
      tool: Math.round(scNum(c.tool, 3.175, 0.1, 50) * 1000) / 1000,
      depth: Math.round(scNum(c.depth, 3, 0.05, 100) * 1000) / 1000,
      step: Math.round(scNum(c.step, 1, 0.05, 50) * 1000) / 1000,
      feed: Math.round(scNum(c.feed, 800, 10, 20000)),
      plunge: Math.round(scNum(c.plunge, 200, 10, 20000)),
      safe: Math.round(scNum(c.safe, 5, 0.5, 100) * 1000) / 1000,
      rpm: Math.round(scNum(c.rpm, 18000, 0, 100000)),
      leave: Math.round(scNum(c.leave, 0, -5, 5) * 1000) / 1000,
      tabs: Math.round(scNum(c.tabs, 0, 0, 12)),
      tabW: Math.round(scNum(c.tabW, 4, 0.5, 50) * 1000) / 1000,
      tabH: Math.round(scNum(c.tabH, 1, 0.1, 50) * 1000) / 1000,
      climb: c.climb !== false
    }
  };
}

function buildInitialConfig(raw) {
  if (!raw || typeof raw !== 'object') raw = {};
  var camera = typeof raw.camera === 'string' ? raw.camera.replace(/^\s+|\s+$/g, '') : '';
  if (camera.length > 200) camera = camera.substring(0, 200);
  var rotate = typeof raw.rotate === 'number' || typeof raw.rotate === 'string' ? parseInt(raw.rotate, 10) : 0;
  if (rotate !== 90 && rotate !== 180 && rotate !== 270) rotate = 0;
  var points = [];
  if (raw.points && typeof raw.points.length === 'number') {
    // Never walk further than a real list of points can be, whatever "length" says.
    var count = Math.min(raw.points.length, SC_MAX_POINTS * 4);
    for (var i = 0; i < count && points.length < SC_MAX_POINTS; i++) {
      var p = scXY(raw.points[i]);
      if (p) points.push(p);
    }
  }
  var cfg = {
    camera: camera || 'cnc-cam.local',
    rotate: rotate,
    flipH: raw.flipH === true,
    flipV: raw.flipV === true,
    crosshair: SC_CROSSHAIRS.indexOf(raw.crosshair) >= 0 ? raw.crosshair : 'both',
    color: SC_COLORS.indexOf(raw.color) >= 0 ? raw.color : 'green',
    circle: Math.round(scNum(raw.circle, 20, 2, 95)),         // circle diameter, % of the picture height
    zoom: Math.round(scNum(raw.zoom, 1, 1, 8) * 10) / 10,
    offset: scOffset(raw.offset),                             // null until the camera is calibrated
    toolMark: scXYZ(raw.toolMark),                            // step 1 of calibration, kept across a restart
    points: points,                                           // saved crosshair positions (machine X/Y)
    lens: scLens(raw.lens),                                   // null until the picture is calibrated (Vision > Scale)
    vision: scVision(raw.vision),
    powerOut: scPowerOut(raw.powerOut),                       // controller output kept on for the camera's power; null = off
    powerXio: null,                                           // or a Wireless I/O output, 0 to 3 (OUT1 to OUT4); null = off
    float: raw.float === true,                                // the floating camera window; off until switched on
    floatSize: Math.round(scNum(raw.floatSize, SC_FLOAT_DEFAULT, SC_FLOAT_MIN, SC_FLOAT_W))   // its width in pixels
  };
  // One or the other: a Wireless I/O output, when chosen, is the camera's power, and nothing goes to the controller.
  cfg.powerXio = scPowerXio(raw.powerXio);
  if (cfg.powerXio !== null) cfg.powerOut = null;
  // On/off and size of the floating window are kept in the plugin's own storage
  // when ncSender has it; what is kept there is newer than these settings.
  var kept = scFloatStored();
  if (kept) { cfg.float = kept.on; cfg.floatSize = kept.size; }
  SC.panelStored = !!kept;
  SC.cfg = cfg;
  return cfg;
}

// The number of the controller output that powers the camera: 0 to SC_POWER_MAX, or null for "not used".
function scPowerOut(v) {
  if (typeof v === 'string' && /^[0-9]$/.test(v)) v = parseInt(v, 10);
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0 && v <= SC_POWER_MAX ? v : null;
}

function scPowerXio(v) {
  if (typeof v === 'string' && /^[0-9]$/.test(v)) v = parseInt(v, 10);
  return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0 && v < SC_XIO_OUTPUTS ? v : null;
}

/* ---------- camera power on the Wireless I/O board (ncWirelessIO) ----------
 * The board has four low-voltage outputs, reached through ncSender's Wireless USB (pluginContext.dongle).
 * "out <n> 1" switches one on; the board reports every output about every 2 s in a status line
 * ("... out0=1 out1=0 ... dr=1"), which ncSender keeps as the device's last message. So here the real
 * state is read: whenever the camera's output is reported off, it is switched on again. Nothing goes to
 * the machine controller. "dr=" lists the outputs the Pneumatic ATC uses as a drawbar (the tool clamp):
 * those are never switched from here. The plugin never sends "out <n> 0".
 */
function scXioApi() {
  var g = null;
  try { g = pluginContext.dongle; } catch (e) { g = null; }
  return g && typeof g.send === 'function' && typeof g.getDevices === 'function' ? g : null;
}
// { linked, outs: { 0: true, ... }, drawbars: mask }, or null when ncSender has no Wireless USB for plugins.
function scXioBoard() {
  var api = scXioApi();
  if (!api) return null;
  var list = null;
  try { list = api.getDevices(); } catch (e) { list = null; }
  var board = { linked: false, outs: {}, drawbars: SC.xioSeen.drawbars };
  if (!list || typeof list.length !== 'number') return board;
  for (var i = 0; i < list.length && i < 64; i++) {
    var dev = list[i];
    if (!dev || String(dev.name || '').toLowerCase() !== SC_XIO_NAME) continue;
    board.linked = dev.connected === true;
    var text = typeof dev.lastMessage === 'string' ? dev.lastMessage.slice(0, 400) : '';
    var re = /(^|\s)out(\d)=([01])(?=\s|$)/g, m, outs = {}, any = false;
    while ((m = re.exec(text)) !== null) {
      var n = parseInt(m[2], 10);
      if (n < SC_XIO_OUTPUTS) { outs[n] = m[3] === '1'; any = true; }
    }
    // ncSender keeps only the board's last line, and not every line has the outputs: the last ones seen are kept.
    if (any) SC.xioSeen.outs = outs;
    var dr = /(^|\s)dr=([0-9a-fA-F]{1,2})(?=\s|$)/.exec(text);
    if (dr) SC.xioSeen.drawbars = parseInt(dr[2], 16) & 15;
    board.outs = board.linked ? SC.xioSeen.outs : {};
    board.drawbars = SC.xioSeen.drawbars;
    break;
  }
  return board;
}
// Why this output cannot be switched from here, or ''.
function scXioProblem(board, n) {
  if (!board) return "This ncSender can't switch the Wireless I/O board from a plugin. Update ncSender.";
  if (board.drawbars & (1 << n)) return 'OUT' + (n + 1) + " is the Pneumatic ATC's tool clamp. It is never switched from here: pick another output.";
  if (!board.linked) return "The Wireless I/O board isn't linked to ncSender. Check that it has power and is paired with the Wireless USB.";
  return '';
}
function scXioSend(n, now) {
  scXioApi().send(SC_XIO_NAME, 'out ' + n + ' 1');
  SC.power = { sent: true, at: now, out: n, command: 'Wireless I/O OUT' + (n + 1) + ' on', count: (SC.power ? SC.power.count : 0) + 1 };
}
function scXioStep(now) {
  var n = SC.cfg.powerXio;
  var board = scXioBoard();
  var problem = scXioProblem(board, n);
  SC.xio = { problem: problem, on: !problem && board.outs[n] === true };
  if (problem || SC.xio.on) return;
  // Reported off, or not reported yet: switch it on, at most every SC_POWER_GAP_MS.
  if (SC.power.at && now - SC.power.at < SC_POWER_GAP_MS && now >= SC.power.at) return;
  scXioSend(n, now);
}

// Keep the camera's power output on. "M64 Pn" is sent only with the machine connected, idle and no job
// active: once after the machine connects (or this script starts), and again after an alarm, a door or
// sleep state, a lost connection or a job, because any of those may have switched the output off.
// It only ever switches the output on. Nothing is sent in Check mode or while a job runs or is paused.
function scPowerLine(out) { return 'M64 P' + out; }
function scPowerSend(out, why, now) {
  var line = scPowerLine(out);
  var shown = line + ' (Spindle Camera: camera power on, ' + why + ')';
  pluginContext.sendCommand(line, shown);
  SC.power = { sent: true, at: now, out: out, command: shown, count: (SC.power ? SC.power.count : 0) + 1 };
}
function scPowerIdle(m) {
  return m.connected && m.status.indexOf('Idle') === 0 && SC_JOB_OVER.indexOf(m.job) >= 0;
}
function scPowerStep(now) {
  if (SC.cfg && SC.cfg.powerXio !== null) { scXioStep(now); return; }
  if (!SC.cfg || SC.cfg.powerOut === null) return;
  var m = scMachine();
  var st = m.status;
  if (!m.connected || m.job === 'running' || m.job === 'paused' || st === '' ||
      st.indexOf('Alarm') === 0 || st.indexOf('Door') === 0 || st.indexOf('Sleep') === 0) {
    SC.power.sent = false;           // the output may be off after this: switch it on again when idle
    return;
  }
  if (SC.power.sent && SC.power.out === SC.cfg.powerOut) return;
  if (!scPowerIdle(m)) return;
  if (SC.power.at && now - SC.power.at < SC_POWER_GAP_MS && now >= SC.power.at) return;
  scPowerSend(SC.cfg.powerOut, 'kept on', now);
}
// The window's "Switch on now" button.
function scPowerNow(now) {
  if (SC.cfg && SC.cfg.powerXio !== null) {
    var problem = scXioProblem(scXioBoard(), SC.cfg.powerXio);
    if (problem) return { ok: false, error: problem + ' Nothing was sent.' };
    if (SC.power.at && now - SC.power.at < 1000 && now >= SC.power.at) return { ok: false, error: 'It was sent a moment ago.' };
    scXioSend(SC.cfg.powerXio, now);
    return { ok: true, command: SC.power.command };
  }
  if (!SC.cfg || SC.cfg.powerOut === null) return { ok: false, error: 'No output is chosen for the camera power. Nothing was sent.' };
  var m = scMachine();
  if (!m.connected) return { ok: false, error: 'The machine is not connected. Nothing was sent.' };
  if (!scPowerIdle(m)) return { ok: false, error: 'The machine must be idle with no job active. Nothing was sent.' };
  if (SC.power.at && now - SC.power.at < 1000 && now >= SC.power.at) return { ok: false, error: 'It was sent a moment ago.' };
  scPowerSend(SC.cfg.powerOut, 'switched on from the window', now);
  return { ok: true, command: SC.power.command };
}

// What the machine is doing now, from ncSender's last status report.
function scMachine() {
  var s = null;
  try { s = pluginContext.getServerState(); } catch (e) { s = null; }
  s = s || {};
  var connected = s.connected === true;
  var mpos = connected ? scXYZ(s.mpos) : null;
  var wco = connected ? scXYZ(s.wco) : null;
  return {
    connected: connected,
    status: typeof s.machineStatus === 'string' ? s.machineStatus : '',
    // No job state at all means no job. A state that is not text is not understood.
    job: s.jobStatus === null || s.jobStatus === undefined ? '' : (typeof s.jobStatus === 'string' ? s.jobStatus : '?'),
    mpos: mpos,
    wco: wco
  };
}

// Why the position cannot be trusted or the zero cannot be set right now.
// '' when the machine is connected, idle and not in a job.
function scBlocked(m, allowJog) {
  if (!m.connected) return 'The machine is not connected.';
  if (m.job === 'running' || m.job === 'paused') return 'A job is running or paused.';
  // Only the job states known to mean "no job is active" let anything through.
  if (SC_JOB_OVER.indexOf(m.job) < 0) return 'The job state is not known (' + m.job + '), so nothing is sent.';
  // A jog that is still running is no reason to refuse the next jog press (ncSender allows it too).
  if (m.status.indexOf('Idle') !== 0 && !(allowJog && m.status.indexOf('Jog') === 0)) return 'The machine must be idle. It is now: ' + (m.status || 'unknown') + '.';
  if (!m.mpos) return 'The machine position is not known.';
  return '';
}

function scFmt(v) {
  var s = (Math.round(v * 1000) / 1000).toFixed(3);
  return s === '-0.000' ? '0.000' : s;
}

// One G10 L20 word that means the same in mm mode (G21) and inch mode (G20).
// #<_metric> is 1 in G21 and 0 in G20, so the divisor is 1 or 25.4. The
// units mode itself is left alone. A controller without expressions rejects
// the whole line, and then nothing is changed.
function scWord(axis, mm) {
  // Written as 0+v or 0-v so the expression needs no signed number.
  return axis + '[0' + (mm < 0 ? '-' : '+') + scFmt(Math.abs(mm)) + '/[25.4-24.4*#<_metric>]]';
}

// The work coordinates the TOOL has right now, if X/Y zero is to be at the
// point the camera saw. Returns { x, y } or { error }.
//   crosshair: the point is under the crosshair now.
//   point:     the crosshair was on it when the machine was at "point".
function scZeroValues(target, point, m) {
  var cfg = SC.cfg;
  if (!cfg || !cfg.offset) return { error: 'Calibrate the camera first.' };
  var x, y;
  if (target === 'crosshair') {
    x = cfg.offset.x;
    y = cfg.offset.y;
  } else if (target === 'point') {
    var p = scXY(point);
    if (!p) return { error: 'That point is not valid.' };
    if (!m.mpos) return { error: 'The machine position is not known.' };
    x = m.mpos.x - p.x + cfg.offset.x;
    y = m.mpos.y - p.y + cfg.offset.y;
  } else if (target === 'at') {
    // X0 Y0 goes where the tool would stand at machine position "point" (found in the picture by the window).
    var t = scXY(point);
    if (!t) return { error: 'That point is not valid.' };
    if (!m.mpos) return { error: 'The machine position is not known.' };
    x = m.mpos.x - t.x;
    y = m.mpos.y - t.y;
  } else {
    return { error: 'Unknown request.' };
  }
  x = scCoord(x);
  y = scCoord(y);
  if (x === null || y === null) return { error: 'The result is outside the machine. Nothing was changed.' };
  return { x: x, y: y };
}

// True just after this plugin sent a move, while the position ncSender reports may still be the old one.
function scJustMoved(now) {
  var at = Math.max(SC.lastMoveAt, SC.lastGotoAt, SC.lastJogAt);
  return at > 0 && now >= at && now - at < SC_SETTLE_MS;
}

function scSetZero(payload, now) {
  var m = scMachine();
  var why = scBlocked(m);
  if (why) return { ok: false, error: why + ' Nothing was changed.' };
  if (scJustMoved(now)) return { ok: false, error: 'The machine was told to move a moment ago. Wait until it stands still. Nothing was changed.' };
  if (SC.lastZeroAt && now - SC.lastZeroAt < SC_ZERO_GAP_MS && now >= SC.lastZeroAt) {
    return { ok: false, error: 'Zero was set a moment ago. Nothing was changed.' };
  }
  var target = payload && payload.target;
  var v = scZeroValues(target, payload && payload.point, m);
  if (v.error) return { ok: false, error: v.error };

  var line = 'G10 L20 P0 ' + scWord('X', v.x) + ' ' + scWord('Y', v.y);
  var shown = 'G10 L20 P0 X' + scFmt(v.x) + ' Y' + scFmt(v.y) + ' (Spindle Camera: X/Y zero at ' +
    (target === 'crosshair' ? 'crosshair' : target === 'at' ? (scWhy(payload && payload.what) || 'point in the picture') : 'saved point') + ')';
  pluginContext.sendCommand(line, shown);
  SC.lastZeroAt = now;
  SC.lastZero = { at: now, target: target, x: v.x, y: v.y, command: shown };
  return { ok: true, x: v.x, y: v.y, command: shown };
}

// The X/Y distance to jog so that
//   'tool':   the tool comes to the point that is under the crosshair now;
//   'camera': the crosshair comes to the point the tool is over now.
// Returns { dx, dy } or { error }.
function scMoveValues(target) {
  var cfg = SC.cfg;
  if (!cfg || !cfg.offset) return { error: 'Calibrate the camera first.' };
  var sign;
  if (target === 'tool') sign = -1;
  else if (target === 'camera') sign = 1;
  else return { error: 'Unknown request.' };
  var dx = scCoord(sign * cfg.offset.x), dy = scCoord(sign * cfg.offset.y);
  if (dx === null || dy === null) return { error: 'The camera offset is not valid.' };
  if (Math.abs(dx) > SC_MAX_MOVE_MM || Math.abs(dy) > SC_MAX_MOVE_MM) {
    return { error: 'The camera offset is larger than ' + SC_MAX_MOVE_MM + ' mm, so the move was refused. Calibrate again.' };
  }
  return { dx: dx, dy: dy };
}

// Jogs X and Y only. A jog carries its own G91 and G21, so it does not change
// the controller's distance or units mode, obeys the soft limits, and can be
// cancelled like any other jog.
function scMove(payload, now) {
  var m = scMachine();
  var why = scBlocked(m);
  if (why) return { ok: false, error: why + ' The machine was not moved.' };
  if (SC.lastMoveAt && now - SC.lastMoveAt < SC_MOVE_GAP_MS && now >= SC.lastMoveAt) {
    return { ok: false, error: 'A move was sent a moment ago. Nothing more was sent.' };
  }
  var target = payload && payload.target;
  var v = scMoveValues(target);
  if (v.error) return { ok: false, error: v.error };
  if (v.dx === 0 && v.dy === 0) return { ok: false, error: 'The camera offset is zero, so there is nothing to move.' };

  var line = '$J=G91 G21 X' + scFmt(v.dx) + ' Y' + scFmt(v.dy) + ' F' + SC_MOVE_FEED;
  var shown = line + ' (Spindle Camera: ' + (target === 'tool' ? 'tool to crosshair point' : 'camera to tool point') + ')';
  pluginContext.sendCommand(line, shown);
  SC.lastMoveAt = now;
  SC.lastMove = { at: now, target: target, dx: v.dx, dy: v.dy, command: shown };
  return { ok: true, dx: v.dx, dy: v.dy, command: shown };
}

// A short description from the window, only letters, digits, spaces and a few signs, for the console line.
function scWhy(v) {
  if (typeof v !== 'string') return '';
  var s = v.replace(/[^A-Za-z0-9 .,:#+\-]/g, '').replace(/^\s+|\s+$/g, '');
  return s.length > 40 ? s.substring(0, 40) : s;
}

// Jogs X and Y so the machine stands at machine position x, y: the crosshair onto a point in the picture,
// the tool over it, or the next picture of a calibration or a trace. X and Y only, never Z, at most
// SC_MAX_MOVE_MM in each axis, only with the machine idle and no job.
function scGoto(payload, now) {
  var m = scMachine();
  var why = scBlocked(m);
  if (why) return { ok: false, error: why + ' The machine was not moved.' };
  if (SC.lastGotoAt && now - SC.lastGotoAt < SC_GOTO_GAP_MS && now >= SC.lastGotoAt) return { ok: false, error: 'A move was sent a moment ago. Nothing more was sent.' };
  var other = Math.max(SC.lastMoveAt, SC.lastJogAt);
  if (other > 0 && now >= other && now - other < SC_SETTLE_MS) return { ok: false, error: 'A move was sent a moment ago. Nothing more was sent.' };
  var reason = payload && SC_GOTO_WHY.hasOwnProperty(payload.why) ? payload.why : '';
  if (!reason) return { ok: false, error: 'Unknown request.' };
  if (reason === 'tool' && !(SC.cfg && SC.cfg.offset)) return { ok: false, error: 'Calibrate the camera offset first (Camera > Calibrate).' };
  var p = scXY(payload && payload.to);
  if (!p) return { ok: false, error: 'That point is not valid.' };
  var dx = scCoord(p.x - m.mpos.x), dy = scCoord(p.y - m.mpos.y);
  if (dx === null || dy === null) return { ok: false, error: 'That point is not valid.' };
  if (Math.abs(dx) > SC_MAX_MOVE_MM || Math.abs(dy) > SC_MAX_MOVE_MM) return { ok: false, error: 'That is more than ' + SC_MAX_MOVE_MM + ' mm away, so the move was refused.' };
  if (Math.abs(dx) < 0.0005 && Math.abs(dy) < 0.0005) return { ok: true, dx: 0, dy: 0, command: '' };
  var line = '$J=G91 G21 X' + scFmt(dx) + ' Y' + scFmt(dy) + ' F' + SC_GOTO_FEED;
  var shown = line + ' (Spindle Camera: ' + SC_GOTO_WHY[reason] + ')';
  pluginContext.sendCommand(line, shown);
  SC.lastGotoAt = now;
  SC.lastGoto = { at: now, why: reason, dx: dx, dy: dy, command: shown };
  return { ok: true, dx: dx, dy: dy, command: shown };
}

// One X or Y jog step, like a press on ncSender's own jog panel. Only the
// listed steps and feeds are accepted, X and Y only, never Z.
function scPick(list, v) {
  if (typeof v !== 'number') return null;
  for (var i = 0; i < list.length; i++) if (list[i] === v) return list[i];
  return null;
}

function scJog(payload, now) {
  var m = scMachine();
  var why = scBlocked(m, true);
  if (why) return { ok: false, error: why + ' The machine was not moved.' };
  var dir = payload && typeof payload.dir === 'string' ? payload.dir : '';
  if (SC_JOG_DIRS.indexOf(dir) < 0) return { ok: false, error: 'Unknown jog direction. The machine was not moved.' };
  var step = scPick(SC_JOG_STEPS, payload.step);
  if (step === null) return { ok: false, error: 'That step size is not allowed. The machine was not moved.' };
  var feed = scPick(SC_JOG_FEEDS, payload.feed);
  if (feed === null) return { ok: false, error: 'That feed rate is not allowed. The machine was not moved.' };
  if (SC.lastJogAt && now - SC.lastJogAt < SC_JOG_GAP_MS && now >= SC.lastJogAt) {
    return { ok: false, error: 'A jog was sent a moment ago. Nothing more was sent.' };
  }
  var axis = dir.charAt(0).toUpperCase();
  var dist = (dir.charAt(1) === '-' ? '-' : '') + String(step);
  var line = '$J=G91 G21 ' + axis + dist + ' F' + feed;
  var shown = line + ' (Spindle Camera: jog)';
  pluginContext.sendCommand(line, shown);
  SC.lastJogAt = now;
  SC.lastJog = { at: now, dir: dir, step: step, feed: feed, command: shown };
  return { ok: true, command: shown };
}

// The machine's travel on an axis, from its controller settings ($130 X, $131 Y).
function scTravel(axis) {
  var v = null;
  try { v = typeof pluginContext.getFirmwareSetting === 'function' ? pluginContext.getFirmwareSetting(axis === 'X' ? 130 : 131) : null; } catch (e) { v = null; }
  v = typeof v === 'string' ? parseFloat(v) : v;
  return typeof v === 'number' && isFinite(v) && v > 0 && v <= SC_MAX_MM ? v : SC_JOG_TRAVEL;
}

function scJogCancel(why, now) {
  pluginContext.sendCommand(SC_JOG_CANCEL, 'Jog cancel (Spindle Camera: ' + why + ')');
  SC.held = null;
  SC.lastHeldStop = { at: now, why: why };
}

// A press and hold on a jog button: one jog over the whole travel, cancelled when it is let go.
function scJogHold(payload, now) {
  var m = scMachine();
  var why = scBlocked(m, true);
  if (why) return { ok: false, error: why + ' The machine was not moved.' };
  var dir = payload && typeof payload.dir === 'string' ? payload.dir : '';
  if (SC_JOG_DIRS.indexOf(dir) < 0) return { ok: false, error: 'Unknown jog direction. The machine was not moved.' };
  var feed = scPick(SC_JOG_FEEDS, payload.feed);
  if (feed === null) return { ok: false, error: 'That feed rate is not allowed. The machine was not moved.' };
  var id = payload && typeof payload.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(payload.id) ? payload.id : '';
  if (!id) return { ok: false, error: 'The press could not be told apart. The machine was not moved.' };
  if (SC.held) return { ok: false, error: 'A held jog is still running. Nothing more was sent.' };
  // The button was let go before this press reached the plugin (the two requests can overtake each
  // other): the jog is not started at all, so the machine never moves after the button is released.
  if (SC.jogLetGo && SC.jogLetGo.id === id) return { ok: false, letGo: true, error: 'The button was already let go. The machine was not moved.' };
  var axis = dir.charAt(0).toUpperCase();
  var line = '$J=G91 G21 ' + axis + (dir.charAt(1) === '-' ? '-' : '') + scFmt(scTravel(axis)) + ' F' + feed;
  var shown = line + ' (Spindle Camera: jog while held)';
  pluginContext.sendCommand(line, shown);
  SC.held = { id: id, dir: dir, feed: feed, at: now, keptAt: now, command: shown };
  SC.lastJogAt = now;
  SC.lastJog = { at: now, dir: dir, step: null, feed: feed, command: shown };
  return { ok: true, command: shown };
}

// "Still held": keeps the held jog going. An unknown press (this script restarted since) is stopped at once.
function scJogKeep(payload, now) {
  var id = payload && typeof payload.id === 'string' ? payload.id : '';
  if (SC.held && SC.held.id === id) { SC.held.keptAt = now; return { ok: true, held: true }; }
  scJogCancel('the held jog is not known here', now);
  return { ok: true, held: false };
}

// Let go: the jog is cancelled. Always sent, so a jog started before this script restarted stops too.
function scJogStop(payload, now) {
  var id = payload && typeof payload.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(payload.id) ? payload.id : '';
  if (id) SC.jogLetGo = { id: id, at: now };
  scJogCancel('button let go', now);
  return { ok: true };
}

// Called by ncSender for POST /api/plugins/community.spindle-camera/request
// ---- Floating camera window ---------------------------------------------------
// The page (overlay.html) shows the camera on top of ncSender. The panel has no
// frame: "shape" tells ncSender which part of the fixed box is the picture, so
// the rest stays click-through.
//
// Showing it is a plugin setting. Saving a setting restarts this script, so the
// state is applied once after every start: on shows the panel, off hides it.
// The timer below does only that. It never sends anything to the machine.

function scHasOverlay() {
  try { return typeof pluginContext !== 'undefined' && !!pluginContext.overlay; } catch (e) { return false; }
}

function scPanelShape(size) {
  // ncSender shows the page in a box of another size than this plugin asked for: the picture fills it all.
  if (SC.panelOwnBox) return 'inset(0px 0px 0px 0px round 10px)';
  var w = Math.min(SC_FLOAT_W, Math.max(SC_FLOAT_MIN, Math.round(size)));
  var h = Math.round(w * 9 / 16);
  return 'inset(' + (SC_FLOAT_H - h) + 'px 0px 0px ' + (SC_FLOAT_W - w) + 'px round 10px)';
}

// On/off and size are kept in the plugin's own storage when ncSender has it:
// changing them then needs no settings save, and so no restart of this script.
function scStorage() {
  try {
    var st = typeof pluginContext !== 'undefined' ? pluginContext.storage : null;
    return st && typeof st.get === 'function' && typeof st.set === 'function' ? st : null;
  } catch (e) { return null; }
}

// What the storage holds for the floating window, or null. Never throws.
function scFloatStored() {
  try {
    var st = scStorage();
    if (!st) return null;
    var all = st.get();
    var f = all && typeof all === 'object' ? all.float : null;
    if (!f || typeof f !== 'object' || typeof f.on !== 'boolean') return null;
    return { on: f.on, size: Math.round(scNum(f.size, SC_FLOAT_DEFAULT, SC_FLOAT_MIN, SC_FLOAT_W)) };
  } catch (e) { return null; }
}

function scFloatStore(on, size) {
  try {
    var st = scStorage();
    if (!st) return false;
    var all = st.get();
    if (!all || typeof all !== 'object' || Object.prototype.toString.call(all) === '[object Array]') all = {};
    all.float = { on: on, size: size };
    return st.set(all) === true;
  } catch (e) { return false; }
}

function scPanelShow(now) {
  SC.panelTryAt = now;
  SC.panelTries++;
  try {
    pluginContext.overlay.set({ shape: scPanelShape(SC.cfg.floatSize) });
    pluginContext.overlay.show();
    SC.panelError = '';
  } catch (e) { SC.panelError = String(e && e.message ? e.message : e); }
}

// The floating page says how large its box really is. When that is not the box this plugin asked for,
// the cut-out is opened to the whole box (and put back when the box is the usual one again).
function scPanelBox(w, h) {
  if (typeof w !== 'number' || typeof h !== 'number' || !isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return;
  var own = Math.abs(w - SC_FLOAT_W) > 2 || Math.abs(h - SC_FLOAT_H) > 2;
  if (own === SC.panelOwnBox) return;
  SC.panelOwnBox = own;
  if (!SC.cfg || !SC.cfg.float || !scHasOverlay()) return;
  try { pluginContext.overlay.set({ shape: scPanelShape(SC.cfg.floatSize) }); SC.panelError = ''; }
  catch (e) { SC.panelError = String(e && e.message ? e.message : e); }
}

function scPanelHide() {
  try { pluginContext.overlay.hide(); SC.panelError = ''; }
  catch (e) { SC.panelError = String(e && e.message ? e.message : e); }
}

// Once after every start: on shows the panel, off hides it. After that only a
// panel that is on and has gone quiet is shown again. Nothing here goes to the machine.
function scPanelStep(now) {
  if (!SC.cfg || !scHasOverlay()) return;
  if (!SC.panelApplied) {
    SC.panelApplied = true;
    SC.panelSince = now;
    SC.panelTries = 0;
    if (SC.cfg.float) scPanelShow(now); else scPanelHide();
    return;
  }
  if (!SC.cfg.float) return;
  var last = Math.max(SC.panelSeenAt, SC.panelSince);
  if (now - last < SC_PANEL_QUIET_MS) return;
  if (now - SC.panelTryAt < (SC.panelTries < SC_PANEL_TRIES ? SC_PANEL_RETRY_MS : SC_PANEL_SLOW_MS)) return;
  scPanelShow(now);
}

function scTick() {
  var now = Date.now();
  // A held jog that the window has stopped asking for is cancelled: the window may be gone.
  try { if (SC.held && (now - SC.held.keptAt > SC_JOG_KEEP_MS || now < SC.held.keptAt)) scJogCancel('the window stopped saying the button is held', now); } catch (e2) { SC.held = null; }
  try { scPanelStep(now); } catch (e) { SC.panelError = String(e && e.message ? e.message : e); }
  try { scPowerStep(now); } catch (e3) {}
}

// Switch the floating window on or off, or change its size, without a restart.
// The choice is kept in the plugin storage first. If that is not possible
// (an ncSender without plugin storage), nothing changes here and "stored" is
// false: the asking page then saves it in the settings, which restarts this script.
function scFloat(payload, now) {
  if (!SC.cfg) return { ok: false, error: 'The plugin has no settings yet.' };
  if (!scHasOverlay()) return { ok: false, error: 'This ncSender has no floating panel.' };
  var on = payload && typeof payload.on === 'boolean' ? payload.on : SC.cfg.float;
  var size = Math.round(scNum(payload ? payload.size : null, SC.cfg.floatSize, SC_FLOAT_MIN, SC_FLOAT_W));
  SC.panelStored = scFloatStore(on, size);
  if (SC.panelStored) {
    SC.cfg.float = on;
    SC.cfg.floatSize = size;
    SC.panelApplied = true;
    SC.panelSince = now;
    SC.panelTries = 0;
    if (on) scPanelShow(now); else scPanelHide();
  }
  var answer = scStatus(now);
  answer.stored = SC.panelStored;
  return answer;
}

function onRequest(payload) {
  var now = Date.now();
  var action = payload && payload.action;
  if (action === 'zero') {
    try { return scSetZero(payload, now); }
    catch (e) { return { ok: false, error: 'Could not set zero: ' + String(e && e.message ? e.message : e) }; }
  }
  if (action === 'move') {
    try { return scMove(payload, now); }
    catch (e2) { return { ok: false, error: 'Could not move: ' + String(e2 && e2.message ? e2.message : e2) }; }
  }
  if (action === 'goto') {
    try { return scGoto(payload, now); }
    catch (e6) { return { ok: false, error: 'Could not move: ' + String(e6 && e6.message ? e6.message : e6) }; }
  }
  if (action === 'jog') {
    try { return scJog(payload, now); }
    catch (e4) { return { ok: false, error: 'Could not jog: ' + String(e4 && e4.message ? e4.message : e4) }; }
  }
  if (action === 'joghold' || action === 'jogkeep' || action === 'jogstop') {
    try { return action === 'joghold' ? scJogHold(payload, now) : action === 'jogkeep' ? scJogKeep(payload, now) : scJogStop(payload, now); }
    catch (e5) { SC.held = null; return { ok: false, error: 'Could not jog: ' + String(e5 && e5.message ? e5.message : e5) }; }
  }
  if (action === 'power') {
    try { return scPowerNow(now); }
    catch (e4) { return { ok: false, error: 'The command could not be sent. Nothing was changed.' }; }
  }
  if (action === 'float') {
    try { return scFloat(payload, now); }
    catch (e3) { return { ok: false, error: 'Could not change the floating window: ' + String(e3 && e3.message ? e3.message : e3) }; }
  }
  if (payload && payload.from === 'window') SC.windowAt = now;
  // The floating window's page is on a screen and can be seen: no need to show it again.
  if (payload && payload.from === 'float' && payload.seen !== false) { SC.panelSeenAt = now; SC.panelTries = 0; }
  if (payload && payload.from === 'float') scPanelBox(payload.boxW, payload.boxH);
  return scStatus(now);
}

function scStatus(now) {
  var m = scMachine();
  return {
    ok: true,
    version: SC_VERSION,
    overlay: scHasOverlay(),
    panelError: SC.panelError,
    windowOpen: SC.windowAt > 0 && now - SC.windowAt <= SC_WINDOW_ALIVE_MS && now >= SC.windowAt,
    machine: m,
    blocked: scBlocked(m),
    jogBlocked: scBlocked(m, true),
    calibrated: !!(SC.cfg && SC.cfg.offset),
    lastZero: SC.lastZero,
    lastMove: SC.lastMove,
    lastGoto: SC.lastGoto || null,
    lastJog: SC.lastJog,
    held: SC.held ? { id: SC.held.id, dir: SC.held.dir } : null,
    lastHeldStop: SC.lastHeldStop,
    power: SC.cfg && SC.cfg.powerXio !== null ? { xio: SC.cfg.powerXio, sent: SC.xio.on === true, problem: SC.xio.problem || '', command: SC.power.command || '' }
      : SC.cfg && SC.cfg.powerOut !== null ? { out: SC.cfg.powerOut, sent: SC.power.sent === true && SC.power.out === SC.cfg.powerOut, command: SC.power.command || '' } : null,
    cfg: SC.cfg
  };
}

// Note: the host's log function is deliberately not used anywhere in this file.
// Calling it crashes the packaged (native) ncSender build.

// The only timer: it cancels a held jog the window no longer holds, and shows or hides the floating camera window.
try { if (typeof pluginContext !== 'undefined' && pluginContext.setInterval) pluginContext.setInterval(scTick, 500); } catch (e) {}
