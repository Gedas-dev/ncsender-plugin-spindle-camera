// What was fixed in 0.8.0, each in the real window against the simulated ncSender, camera and bed.
// Usage: node tests/fixes.test.mjs   (on a Mac: see tests/mac-preload.mjs)
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
import { SCV, truthLens, bedScene, render, jpeg } from './vision-bed.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
function check(name, ok, info) { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (info !== undefined ? ': ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const lens = truthLens(), scene = bedScene(), start = { x: 150, y: 120, z: -30 };
const host = await startSim({ port: 8118, cameraPort: 81, cameraPagePort: 80, cameraHost: '127.0.0.12', frame: await jpeg(render(scene, lens, start, { ss: 1 })) });
const sim = host.sim;
sim.picture.firmware = { version: '0.5.0' };
sim.state.mpos = { ...start }; sim.state.wco = { x: 50, y: 30, z: -40 };
sim.capture = async () => jpeg(render(scene, lens, sim.state.mpos, { ss: 1, d0: 100, z0: -30 }));
const base = { camera: '127.0.0.12', offset: { x: 40, y: -20 }, lens: { ...lens, z0: -30, d0: null, tag: 12, rms: 0.01, max: 0.02, at: 1 } };
sim.settings = JSON.parse(JSON.stringify(base));
host.restart();
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const p = await browser.newPage(); await p.setViewport({ width: 1440, height: 900 });
const errors = []; p.on('pageerror', (e) => errors.push(e.message));
const open = async () => { await p.goto(host.url, { waitUntil: 'domcontentloaded' }); await p.waitForSelector('#sc-root'); await sleep(2500); };
const click = (s) => p.$eval(s, (e) => e.click()), T = (s) => p.$eval(s, (e) => e.textContent), off = (s) => p.$eval(s, (e) => e.disabled), hidden = (s) => p.$eval(s, (e) => e.hidden);
const msg = async (re, ms) => { const t = Date.now(); let m; while (Date.now() - t < ms) { m = await T('#sc-msg'); if (re.test(m)) return m; await sleep(100); } return m; };
const vis = async (pane) => { await click('#sc-pages [data-page=vision]'); await click('#sc-tab-' + pane); await sleep(300); };
const set = (s, v) => p.$eval(s, (e, v) => { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
const clickAt = async (P) => {
  const m = sim.state.mpos, q = SCV.mmToPix(lens, P[0] - m.x, P[1] - m.y, 1);
  const r = await p.$eval('#sc-stage', (e) => { const b = e.getBoundingClientRect(), i = document.getElementById('sc-img'); return { l: b.left, t: b.top, W: b.width, H: b.height, nw: i.naturalWidth, nh: i.naturalHeight }; });
  const k = Math.min(r.W / r.nw, r.H / r.nh); await p.mouse.click(r.l + r.W / 2 + (q[0] - r.nw / 2) * k, r.t + r.H / 2 + (q[1] - r.nh / 2) * k); await sleep(2500);
};
const box = (t) => { const a = [...t.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]); return [Math.min(...a.map((q) => q[0])), Math.max(...a.map((q) => q[0])), Math.min(...a.map((q) => q[1])), Math.max(...a.map((q) => q[1]))]; };
const loads = () => (sim.loads || []).length;
await open();

// ---- the work zero is known, or nothing is loaded ----
await vis('trace'); await click('#sv-trace-go'); await msg(/Traced/, 20000);
await click('#sv-keep-big'); await click('#sv-trace-steps [data-tstep="3"]'); await sleep(300);
await click('#sv-cut-load'); await sleep(200); await click('#sc-confirm-yes'); await msg(/Loaded/, 5000);
const good = box(sim.loads.at(-1).text);
check('work zero: a trace cut is loaded in work coordinates', loads() === 1 && good[0] > 25 && good[1] < 95, good);
sim.state.connected = false; await sleep(1300);
const n1 = loads();
check('work zero: with the machine not connected Load is off and says why', await off('#sv-cut-load') && /work zero is not known now/.test(await T('#sv-cut-note')));
await p.$eval('#sv-cut-load', (e) => { e.disabled = false; e.click(); }); await sleep(400);
check('work zero: and pressed all the same it loads nothing', loads() === n1 && /work zero is not known/.test(await T('#sc-msg')) && await hidden('#sc-confirm'));
sim.state.connected = true; sim.state.wco = null; await sleep(1300);
check('work zero: the same when the controller has not reported it', await off('#sv-cut-load'));
sim.state.wco = { x: 50, y: 30, z: -40 }; await sleep(1300);
check('work zero: known again, Load is on again', !(await off('#sv-cut-load')));
await click('#sv-cut-load'); await sleep(200); sim.state.wco = { x: 60, y: 30, z: -40 }; await sleep(1300); await click('#sc-confirm-yes'); await sleep(800);
check('work zero: changed while the question was open, nothing is loaded and it says so', loads() === n1 && /has changed since you pressed Load/.test(await T('#sc-msg')), await T('#sc-msg'));
sim.state.wco = { x: 50, y: 30, z: -40 }; await sleep(1200);

// ---- tabs and outlines that run off the picture are told before loading ----
await set('#sv-c-tabs', 12); await sleep(300); await click('#sv-cut-load'); await sleep(300);
const q1 = await T('#sc-confirm-text'); await click('#sc-confirm-no');
check('tabs: a path too short for all of them is told before loading', /too short for all 12 tabs/.test(q1) && /^Load anyway$/.test(await T('#sc-confirm-yes')), q1);
await set('#sv-c-tabs', 0);
sim.state.mpos = { x: 178, y: 120, z: -30 }; await sleep(1200);
await click('#sv-trace-steps [data-tstep="1"]'); await click('#sv-trace-go'); await sleep(300); await msg(/Traced/, 20000); await sleep(400);
await click('#sv-keep-all'); await click('#sv-trace-steps [data-tstep="3"]'); await sleep(300); await click('#sv-cut-load'); await sleep(300);
const q2 = await T('#sc-confirm-text'); await click('#sc-confirm-no');
check('trace: an outline that runs off the picture is told before loading', /off the edge of the picture/.test(q2), q2.slice(0, 120));

// ---- two-sided: a corner is a corner, and the right one ----
{
  const c = scene.plate[0]; sim.state.mpos = { x: c[0] + 8, y: c[1] + 6, z: -30 }; host.setFrame(await jpeg(render(scene, lens, sim.state.mpos, { ss: 1 }))); await sleep(1500);
  sim.program = { name: 'side2.nc', text: 'G21 G90 G55\nG0 X0 Y0\nG1 X50 Y0 F500\nG1 X50 Y30\nM30\n' };
  await vis('align'); await click('#sv-prog-get'); await msg(/Got/, 4000); await click('#sv-align-mode [data-mode=flip]');
  await set('#sv-flip-w', 60); await set('#sv-flip-h', 36);
  await click('#sc-tab-find'); await click('#sv-tools [data-tool=edge]'); await sleep(200);
  await clickAt([c[0] + 12 * Math.cos(7 * Math.PI / 180), c[1] + 12 * Math.sin(7 * Math.PI / 180)]);
  const title = await T('#sv-res-title'); await click('#sv-use'); await sleep(200); const said = await T('#sc-msg'); await click('#sc-tab-align'); await sleep(400);
  check('two-sided: an edge is refused as the corner, with what to do', /^Edge/.test(title) && /Choose Corner under Find/.test(said) && await off('#sv-align-load'), said);
  // Set as a point in another mode it is not taken over either.
  await click('#sv-align-mode [data-mode=one]'); await click('#sc-tab-find'); await click('#sv-use'); await click('#sc-tab-align'); await sleep(200);
  const oneOn = !(await off('#sv-align-load')); await click('#sv-align-mode [data-mode=flip]'); await sleep(300);
  check('two-sided: nor when it was measured for One point', oneOn && await off('#sv-align-load') && /Measure the front right corner/.test(await T('#sv-align-note')), await T('#sv-align-note'));
  await click('#sc-tab-find'); await click('#sv-tools [data-tool=corner]'); await sleep(200); await clickAt([c[0] - 0.5, c[1] - 0.5]); await click('#sv-use'); await click('#sc-tab-align'); await sleep(400);
  const cornerOn = !(await off('#sv-align-load'));
  await click('#sv-flip-chk-ok'); await click('#sv-align-load'); await sleep(300); const q3 = await T('#sc-confirm-text'); await click('#sc-confirm-no');
  check('align: a program in G55 is told before loading', /uses G55/.test(q3), q3.slice(0, 100));
  await set('#sv-flip-ref', 'br'); await sleep(400);
  check('two-sided: a corner is taken; choosing another reference corner asks for that one', cornerOn && await off('#sv-align-load') && /now at the front left/.test(await T('#sv-flip-do')) && /Measure the front left corner/.test(await T('#sv-align-note')), await T('#sv-align-note'));
  const n = loads(); sim.state.connected = false; await sleep(1300); await click('#sv-align-mode [data-mode=one]'); await sleep(300);
  check('align: with the machine not connected nothing can be loaded', await off('#sv-align-load') && loads() === n && /work zero is not known/.test(await T('#sv-align-note')));
  sim.state.connected = true; await sleep(1200);
}

// ---- the height of a tag, pressed twice ----
sim.settings = { ...JSON.parse(JSON.stringify(base)), lens: { ...base.lens, d0: 100 }, vision: { tagSize: 12, surface: 0, dark: true, minArea: 2, cut: {} } }; sim.settings.vision.tagSize = 10; sim.settings.lens.tag = 10; host.restart();
sim.state.mpos = { x: 100, y: 100, z: -30 }; host.setFrame(await jpeg(render(scene, lens, sim.state.mpos, { ss: 1 }))); await open(); await vis('tags');
await click('#sv-tag-look'); await msg(/found/, 8000); await sleep(300);
if (!(await hidden('#sv-tag-surface'))) {
  // (The tags here are 12 mm and the calibration says 10: they look like tags 17 mm closer to the camera.)
  const [h0, h1] = await p.evaluate(() => [0, 1].map(() => { document.getElementById('sv-tag-surface').click(); return +document.getElementById('sv-surface').value; })); await click('#sv-tag-surface'); await sleep(2500);
  const h2 = await p.$eval('#sv-surface', (e) => +e.value); await click('#sv-tag-surface'); await sleep(2500); const h3 = await p.$eval('#sv-surface', (e) => +e.value);
  check('tags: "Use its height" gives the same height however often it is pressed', near(h0, 16.67, 0.3) && near(h1, h0, 0.001) && near(h2, h1, 0.05) && near(h3, h1, 0.05), [h0, h1, h2, h3]);
} else check('tags: the height button is there', false, await T('#sv-tag-note'));

// ---- a machine with coarse steps ----
sim.settings = JSON.parse(JSON.stringify(base)); delete sim.settings.lens; host.restart(); sim.step = 0.04;
sim.state.mpos = { x: 100, y: 100, z: -30 }; host.setFrame(await jpeg(render(scene, lens, sim.state.mpos, { ss: 1 }))); sim.capture = async () => jpeg(render(scene, lens, sim.state.mpos));
await open(); await vis('scale'); await click('#sv-cal-go'); await sleep(200); await click('#sc-confirm-yes');
const cal = await msg(/Picture calibrated|did not arrive|stopped|No tag/i, 240000); await sleep(1500);
let worst = sim.settings.lens ? 0 : 99;
if (sim.settings.lens) for (let v = 0; v <= 720; v += 120) for (let u = 0; u <= 1280; u += 160) { const a = SCV.pixToMm(sim.settings.lens, u, v), b = SCV.pixToMm(lens, u, v); worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1])); }
check('coarse steps (0.04 mm): the calibration finishes and is right within 0.03 mm', /Picture calibrated/.test(cal) && worst < 0.03, [cal, worst.toFixed(4)]);
sim.step = 0;

// ---- closing the window during a trace, and Stop on the Trace tab ----
sim.settings = JSON.parse(JSON.stringify(base)); host.restart();
const area = async () => {
  sim.state.mpos = { ...start }; await open(); await vis('trace'); await click('#sv-area-mode [data-area=area]'); await sleep(700); await click('#sv-corner1');
  sim.state.mpos = { x: 250, y: 200, z: -30 }; await sleep(1200); await click('#sv-corner2'); await sleep(500); await click('#sv-trace-go'); await sleep(200); await click('#sc-confirm-yes'); await sleep(3000);
};
for (const wait of [0, 170, 390]) {
  await area(); await sleep(wait); const before = sim.sent.length; await p.evaluate(() => window.closePlugin()); await sleep(100); const at = sim.sent.length; await sleep(4000);
  check('closing the window during a trace: no further move (' + wait + ' ms)', before > 0 && sim.sent.length === at, sim.sent.slice(at).map((l) => l.line));
}
await area();
const stopShown = !(await hidden('#sv-trace-stop')); await click('#sv-trace-stop'); const stopped = await msg(/Stopped/, 15000); await sleep(1500); const quiet = sim.sent.length; await sleep(2500);
check('Stop is on the Trace tab while it runs; it stops, goes back to the start, and sends nothing more', stopShown && /back where it started/.test(stopped) && near(sim.state.mpos.x, 250, 0.01) && near(sim.state.mpos.y, 200, 0.01) && sim.sent.length === quiet && await hidden('#sv-trace-stop'), stopped);

// ---- a picture that stands still ----
sim.state.mpos = { ...start }; await open();
const live = () => T('#sc-cam-text'), until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return Math.round((Date.now() - t) / 1000); await sleep(200); } return null; };
check('a live picture stays live for 15 s', (await live()) === 'Camera live' && (await until(async () => (await live()) !== 'Camera live', 15000)) === null);
sim.cameraHung = true; sim.streamFrozen = true;
const s1 = await until(async () => (await live()) !== 'Camera live', 30000);
check('a camera that hangs is not called live any more within 20 s', s1 !== null && s1 <= 20, [s1, await T('#sc-nopic-title')]);
sim.cameraHung = false; sim.streamFrozen = false;
check('and it comes back by itself', (await until(async () => (await live()) === 'Camera live', 20000)) !== null);
// The stream freezes while the camera's web address still answers.
let k = 0; const noise = setInterval(async () => { const g = render(scene, lens, sim.state.mpos, { ss: 1 }); g.d[(++k * 7919) % g.d.length] ^= 64; if (k % 2) for (let i = 360 * 1280 + 620; i < 360 * 1280 + 660; i++) g.d[i] ^= 32; host.setFrame(await jpeg(g)); }, 500);
await sleep(3000); const open1 = sim.streams; await sleep(14000);
check('a picture that moves a little is left alone', (await live()) === 'Camera live' && sim.streams === open1);
sim.streamFrozen = true; const s2 = await until(async () => (await live()) !== 'Camera live', 30000);
check('a picture that freezes while the camera still answers is noticed within 20 s', s2 !== null && s2 <= 20, [s2, await T('#sc-nopic-title')]);
sim.streamFrozen = false;
check('and comes back too', (await until(async () => (await live()) === 'Camera live', 20000)) !== null);
clearInterval(noise); await sleep(300); host.setFrame(await jpeg(render(scene, lens, start, { ss: 1 })));
check('a picture without any change (a covered lens) stays live', (await until(async () => (await live()) !== 'Camera live', 25000)) === null);
// Changing now and then starts the count again: asked for again several times, it is still live.
for (let i = 0; i < 4; i++) { const g = render(scene, lens, start, { ss: 1 }); for (let j = 360 * 1280 + 600; j < 360 * 1280 + 680; j++) g.d[j] = i % 2 ? 0 : 255; host.setFrame(await jpeg(g)); if (await until(async () => (await live()) !== 'Camera live', 11000) !== null) { k = -1; break; } }
check('also after it was asked for again several times', k !== -1 && (await until(async () => (await live()) !== 'Camera live', 12000)) === null);
await sleep(2000); sim.cameraHung = true; await sleep(5500); sim.cameraHung = false;
check('one web request that is not answered does not stop a picture that moves', (await until(async () => (await live()) !== 'Camera live', 9000)) === null);

{
  // Slow answers while Vision takes its pictures are no reason to call the picture stopped.
  const cap = sim.capture; let n = 0; sim.capture = async () => { n++; sim.cameraHung = true; await sleep(5000); sim.cameraHung = false; return cap(); };
  await vis('trace'); await click('#sv-area-mode [data-area=area]'); await sleep(300); await click('#sv-corner1'); sim.state.mpos = { x: 245, y: 120, z: -30 }; await sleep(1200); await click('#sv-corner2'); await sleep(400);
  await click('#sv-trace-go'); await sleep(200); await click('#sc-confirm-yes');
  const gone = await until(async () => (await live()) !== 'Camera live' || n >= 3, 60000);
  check('a camera that is busy with snapshots, 5 s each, stays live', gone !== null && n >= 3 && (await live()) === 'Camera live', [n, await live()]);
  await click('#sv-trace-stop'); sim.cameraHung = false; sim.capture = cap; await msg(/Stopped/, 20000); await sleep(1500);
}

// ---- a save that fails ----
{
  let refuse = 2, puts = 0; sim.hook = async (kind, req, res) => { if (kind !== 'settings-put') return false; puts++; if (refuse > 0) { refuse--; req.resume(); res.writeHead(500); res.end('{}'); return true; } return false; };
  await click('#sc-pages [data-page=camera]'); await click('#sc-tab-view'); await set('#sc-color', 'red'); const m = await msg(/Could not save/, 4000);
  const ok = await msg(/saved now/, 20000); await sleep(2500); await click('#sc-tab-zero'); await sleep(500);
  check('a save that fails is tried again until it works, and zero is not blocked after it', /Trying again/.test(m) && /saved now/.test(ok) && puts === 3 && sim.settings.color === 'red' && !(await off('#sc-zero-cross')), [m, ok, puts, sim.settings.color]);
  sim.hook = null;
}
check('no page errors', errors.length === 0, errors);
await browser.close(); await host.close();
console.log(`\n${count - fails} of ${count} checks of the fixes passed`);
process.exit(fails ? 1 : 0);
