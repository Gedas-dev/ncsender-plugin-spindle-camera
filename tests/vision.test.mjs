// The Vision page, end to end: the real window against a simulated ncSender and a simulated camera
// looking at a simulated bed through a lens the plugin does not know. Calibrate, find a hole and a corner,
// set zero, read tags, trace a plate over several pictures and cut it, align a program to two tags.
// Every number is checked against the true scene. Usage: node tests/vision.test.mjs
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
import { SCV, truthLens, bedScene, render, jpeg } from './vision-bed.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
function check(name, ok, info) { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (info !== undefined ? ': ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const lens = truthLens(), scene = bedScene();
const start = { x: 100, y: 100, z: -30 };
const host = await startSim({ port: 8102, cameraPort: 81, cameraPagePort: 80, cameraHost: '127.0.0.2', frame: await jpeg(render(scene, lens, start, { ss: 1 })) });
const sim = host.sim;
sim.picture.firmware = { version: '0.5.0' };
sim.state.mpos = Object.assign({}, start);
sim.capture = async () => { sim.snapshots = (sim.snapshots || 0) + 1; return jpeg(render(scene, lens, sim.state.mpos)); };
sim.settings = { camera: '127.0.0.2', offset: { x: 40, y: -20 } };
host.restart();
// The live picture follows the machine.
let shownAt = '';
const live = setInterval(async () => {
  const k = JSON.stringify(sim.state.mpos);
  if (k === shownAt) return;
  shownAt = k;
  host.setFrame(await jpeg(render(scene, lens, sim.state.mpos, { ss: 1 })));
}, 250);
async function moveTo(x, y) { sim.state.mpos = { x, y, z: sim.state.mpos.z }; await sleep(1800); }

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
await sleep(2500);
const msg = () => page.$eval('#sc-msg', (e) => e.textContent);
async function waitMsg(re, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = await msg(); if (re.test(m)) return m; await sleep(300); } return await msg(); }
async function yes() { await page.waitForSelector('#sc-confirm:not([hidden])', { timeout: 3000 }); await page.click('#sc-confirm-yes'); }
// Click the picture where machine point P (crosshair frame) shows, with the machine at sim.state.mpos.
async function clickAt(P) {
  const m = sim.state.mpos, q = SCV.mmToPix(lens, P[0] - m.x, P[1] - m.y, 1);
  const r = await page.$eval('#sc-stage', (e) => { const b = e.getBoundingClientRect(), i = document.getElementById('sc-img'); return { l: b.left, t: b.top, W: b.width, H: b.height, nw: i.naturalWidth, nh: i.naturalHeight }; });
  const k = Math.min(r.W / r.nw, r.H / r.nh);
  await page.mouse.click(r.l + r.W / 2 + (q[0] - r.nw / 2) * k, r.t + r.H / 2 + (q[1] - r.nh / 2) * k);
}

// ---- the page ----
await page.click('#sc-pages button[data-page="vision"]'); await sleep(400);
check('Vision page: its own five tabs, the camera tabs hidden, picture stays', await page.evaluate(() => {
  const vis = (el) => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
  return [...document.querySelectorAll('.sc-vtabs .sc-tab')].map((t) => t.textContent).join(',') === 'Find,Tags,Trace,Align,Scale' && vis(document.querySelector('.sc-vtabs')) && !vis(document.querySelector('.sc-tabs:not(.sc-vtabs)')) && vis(document.getElementById('sc-stage'));
}));
check('before calibration, every tab says to calibrate first', (await page.$eval('#sv-find-need', (e) => e.textContent)).includes('Calibrate the picture first'));

// ---- Scale: calibrate the picture with tag 0 under the camera ----
await page.click('#sc-tab-scale'); await sleep(300);
const linesBefore = sim.sent.length;
await page.click('#sv-cal-go'); await yes();
const calMsg = await waitMsg(/Picture calibrated|No tag|stopped|could not|refused/i, 240000);
check('calibration finishes', /Picture calibrated/.test(calMsg), calMsg);
await sleep(1500);                                 // the window saves its settings half a second later
const L = sim.settings.lens;
check('calibration saved in the settings, at the camera\'s picture size', !!L && L.w === 1280 && L.h === 720, L ? [L.w, L.h] : Object.keys(sim.settings));
if (L) {
  let worst = 0;
  for (let v = 0; v <= 720; v += 60) for (let u = 0; u <= 1280; u += 80) { const a = SCV.pixToMm(L, u, v), b = SCV.pixToMm(lens, u, v); worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1])); }
  check('the calibrated picture matches the true lens within 0.03 mm everywhere (corners included)', worst < 0.03, worst.toFixed(4) + ' mm');
  check('the tag\'s real size is measured', near(L.tag, 12, 0.02), L.tag);
}
const moves = sim.sent.slice(linesBefore).map((l) => l.line);
check('calibration moves are X/Y jogs only, and it ends where it started', moves.length >= 25 && moves.every((l) => /^\$J=G91 G21 X-?\d+\.\d{3} Y-?\d+\.\d{3} F1500$/.test(l)) && near(sim.state.mpos.x, 100, 1e-6) && near(sim.state.mpos.y, 100, 1e-6), moves.length + ' moves');

// ---- Find: hole ----
await page.click('#sc-tab-find'); await sleep(300);
await moveTo(scene.hole.at[0] + 3, scene.hole.at[1] - 2);
await page.click('#sv-tools button[data-tool="hole"]');
await clickAt(scene.hole.at); await waitMsg(/^$/, 8000); await sleep(600);
const holeTitle = await page.$eval('#sv-res-title', (e) => e.textContent);
const holeKv = await page.$eval('#sv-res-kv', (e) => e.textContent);
const d = parseFloat((/Ø ([\d.]+)/.exec(holeTitle) || [])[1]);
check('Hole: diameter 10 mm within 0.03', near(d, 10, 0.03), holeTitle);
const wx = parseFloat((/X (-?[\d.]+)/.exec(holeKv) || [])[1]), wy = parseFloat((/Y (-?[\d.]+)/.exec(holeKv) || [])[1]);
check('Hole: centre in work coordinates (tool there) within 0.02 mm', near(wx, scene.hole.at[0] - 40, 0.02) && near(wy, scene.hole.at[1] + 20, 0.02), holeKv);
await page.click('#sv-zero'); await yes(); await sleep(1500);
check('Set X/Y zero at the hole: the tool over the hole now reads 0, 0', near(scene.hole.at[0] - 40 - sim.state.wco.x, 0, 0.02) && near(scene.hole.at[1] + 20 - sim.state.wco.y, 0, 0.02), sim.state.wco);
check('the zero line names what it is at', /X\/Y zero at hole centre\)$/.test(sim.sent[sim.sent.length - 1].shown), sim.sent[sim.sent.length - 1].shown);

// ---- Find: corner of the plate (turned 7°) ----
const corner = scene.plate[2];
await moveTo(corner[0] - 8, corner[1] - 6);
await page.click('#sv-tools button[data-tool="corner"]');
await clickAt([corner[0] - 0.8, corner[1] - 0.8]); await sleep(2500);
const cTitle = await page.$eval('#sv-res-title', (e) => e.textContent);
const turn = parseFloat((/turned (-?[\d.]+)/.exec(cTitle) || [])[1]);
check('Corner: the plate is turned 7°, within 0.1°', near(turn, 7, 0.1), cTitle);
// Crosshair here: one X/Y jog onto the corner.
const before = sim.sent.length;
await page.click('#sv-go-cross'); await yes(); await sleep(1500);
check('Crosshair here: the crosshair goes onto the corner (0.02 mm)', near(sim.state.mpos.x, corner[0], 0.02) && near(sim.state.mpos.y, corner[1], 0.02) && sim.sent.length === before + 1, [sim.state.mpos.x - corner[0], sim.state.mpos.y - corner[1]]);

// ---- Find: measure between two spots ----
await moveTo(108, 95);
await page.click('#sv-tools button[data-tool="measure"]');
await clickAt([100, 100]); await sleep(2000); await clickAt([116, 90]); await sleep(2000);
const mTitle = await page.$eval('#sv-res-title', (e) => e.textContent);
check('Measure: tag 0 centre to tag 5 centre is 18.868 mm (clicked by hand, 0.1)', near(parseFloat((/([\d.]+) mm/.exec(mTitle) || [])[1]), Math.hypot(16, 10), 0.1), mTitle);

// ---- Tags ----
await page.click('#sc-tab-tags'); await sleep(300);
await page.click('#sv-tag-look'); await waitMsg(/tags? found|No tags/, 10000);
const tagRows = await page.$$eval('#sv-tag-list tr[data-i]', (r) => r.map((x) => [...x.cells].map((c) => c.textContent).join('|')));
check('Tags: #0 and #5 are found', tagRows.length === 2 && /#0/.test(tagRows[0]) && /#5/.test(tagRows[1]), tagRows);
const tagNote = await page.$eval('#sv-tag-note', (e) => e.textContent);
const dist = parseFloat((/: ([\d.]+) mm at/.exec(tagNote) || [])[1]), ang = parseFloat((/at (-?[\d.]+)°/.exec(tagNote) || [])[1]);
check('Tags: distance 0 to 5 is 18.868 mm within 0.01, angle -32.005° within 0.05', near(dist, Math.hypot(16, 10), 0.01) && near(ang, Math.atan2(-10, 16) * 180 / Math.PI, 0.05), tagNote);
check('Tags: tag 0 lies at 3.000° within 0.1', near(parseFloat(tagRows[0].split('|')[2]), 3, 0.1), tagRows[0]);
// Both tags for Align.
await page.click('#sv-tag-list tr[data-i="0"]'); await page.click('#sv-tag-use'); await sleep(200);
await page.click('#sv-tag-list tr[data-i="1"]'); await page.click('#sv-tag-use'); await sleep(200);

// ---- Align a program to the two tags ----
sim.program = { name: 'part.nc', text: 'G21 G90\nG0 X0 Y0\nG1 X18.868 Y0 F500\nG1 X18.868 Y5\nG2 X0 Y5 I-9.434 J0\nM30\n' };
await page.click('#sc-tab-align'); await sleep(300);
await page.click('#sv-prog-get'); await waitMsg(/Got/, 5000);
await page.evaluate(() => { const set = (k, v) => { const el = document.querySelector('#sv-refs input[data-k="' + k + '"]'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }; set('x0', 0); set('y0', 0); });
await sleep(200);
await page.evaluate(() => { const el = document.querySelector('#sv-refs input[data-k="x1"]'); el.value = 18.868; el.dispatchEvent(new Event('change', { bubbles: true })); });
await page.evaluate(() => { const el = document.querySelector('#sv-refs input[data-k="y1"]'); el.value = 0; el.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(600);
const alignKv = await page.$eval('#sv-align-kv', (e) => e.textContent);
const rot = parseFloat((/Turn(-?[\d.]+)°/.exec(alignKv) || [])[1]);
check('Align: turn -32.005° within 0.05', near(rot, Math.atan2(-10, 16) * 180 / Math.PI, 0.05), alignKv);
await page.click('#sv-align-show'); await sleep(800);
check('Align: the program is drawn over the picture', await page.$eval('#sc-vis', (e) => e.querySelectorAll('path[stroke="#ff9f43"]').length > 0));
// While the window asks for the same picture again the browser gives its size as 0 for a moment: the drawing
// must stay, and not blink.
await page.evaluate(() => { window.__blinks = 0; const v = document.getElementById('sc-vis'), i = document.getElementById('sc-img');
  new MutationObserver(() => { if (!v.innerHTML) window.__blinks++; }).observe(v, { childList: true });
  ['naturalWidth', 'naturalHeight'].forEach((k) => Object.defineProperty(i, k, { configurable: true, get: () => 0 })); });
await sleep(2500);
const blink = await page.evaluate(() => { const i = document.getElementById('sc-img'), r = [window.__blinks, document.querySelectorAll('#sc-vis path[stroke="#ff9f43"]').length > 0]; delete i.naturalWidth; delete i.naturalHeight; return r; });
check('Align: the drawing stays while the picture is asked for again', blink[0] === 0 && blink[1], blink);
await page.click('#sv-align-load'); await yes(); await waitMsg(/Loaded/, 5000);
const loaded = sim.loads && sim.loads[sim.loads.length - 1];
check('Align: loaded as "part (aligned).nc" with a header', !!loaded && loaded.name === 'part (aligned).nc' && /^\(Aligned by Spindle Camera/.test(loaded.text), loaded && loaded.name);
if (loaded) {
  const w = sim.state.wco, first = /G0 X(-?[\d.]+) Y(-?[\d.]+)/.exec(loaded.text);
  // Program X0 Y0 goes where the tool stands over tag 0: (100, 100) - offset - wco.
  check('Align: program X0 Y0 lands on tag 0 (tool frame) within 0.02 mm', !!first && near(+first[1], 100 - 40 - w.x, 0.02) && near(+first[2], 100 + 20 - w.y, 0.02), first && first.slice(1));
}

// ---- Align, two-sided: the plate's corner is the corner side 1 was lined up on, now at the front right ----
{
  await page.click('#sc-tab-find'); await sleep(300);
  await moveTo(corner[0] - 8, corner[1] - 6);
  await page.click('#sv-tools button[data-tool="corner"]');
  await clickAt([corner[0] - 0.8, corner[1] - 0.8]); await sleep(2500);
  await page.click('#sv-use'); await sleep(300);
  await page.click('#sc-tab-align'); await sleep(300);
  await page.click('#sv-align-mode [data-mode="flip"]'); await sleep(300);
  const flipNeeds = await page.$eval('#sv-align-note', (e) => e.textContent);
  const setv = (id, v) => page.$eval('#' + id, (e, v) => { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
  await setv('sv-flip-w', '50'); await setv('sv-flip-h', '30'); await sleep(300);
  check('Two-sided: it first asks for the material size, then says which corner to measure (the front right one, turned left to right)',
    /size of the material/.test(flipNeeds) && /now at the front right/.test(await page.$eval('#sv-flip-do', (e) => e.textContent)) && /50\.000, 0\.000/.test(await page.$eval('#sv-refs', (e) => e.textContent)), [flipNeeds, await page.$eval('#sv-refs', (e) => e.textContent)]);
  // Changing the side forgets the measured corner: it is another corner now.
  await page.click('#sv-flip-side [data-side="fb"]'); await sleep(300);
  const afterSide = [await page.$eval('#sv-flip-do', (e) => e.textContent), await page.$eval('#sv-align-load', (e) => e.disabled)];
  check('Two-sided: turned front to back it asks for the back left corner, and the corner measured before is not used for it', /now at the back left/.test(afterSide[0]) && afterSide[1] === true, afterSide);
  await page.click('#sv-flip-side [data-side="lr"]'); await sleep(200);
  await page.click('#sc-tab-find'); await sleep(300);
  await clickAt([corner[0] - 0.8, corner[1] - 0.8]); await sleep(2500);
  await page.click('#sv-use'); await sleep(300);
  await page.click('#sc-tab-align'); await sleep(400);
  const kv2 = await page.$eval('#sv-align-kv', (e) => e.textContent), rot2 = parseFloat((/Turn(-?[\d.]+)°/.exec(kv2) || [])[1]);
  check('Two-sided: the program is turned like the plate, 7° within 0.1°', near(rot2, 7, 0.1), kv2);
  const nLoads = sim.loads.length;
  // The camera offset check: not done, the load warns; failed, the load is refused; passed, no warning.
  const chk = () => page.evaluate(() => [document.getElementById('sv-flip-chk').getAttribute('data-state'), document.getElementById('sv-flip-chk-state').textContent]);
  const confirmText = () => page.evaluate(() => (document.getElementById('sc-confirm').hidden ? null : document.getElementById('sc-confirm-text').textContent + ' [' + document.getElementById('sc-confirm-yes').textContent + ']'));
  const c0 = await chk();
  await page.click('#sv-align-load'); await sleep(300);
  const w0 = await confirmText(); await page.click('#sc-confirm-no'); await sleep(200);
  check('Two-sided, offset check: not done yet it says so, and loading warns that the sides can miss each other and asks "Load anyway"', c0[0] === 'none' && /Not checked/.test(c0[1]) && /has not been checked/.test(w0 || '') && /0\.4 mm/.test(w0 || '') && /\[Load anyway\]$/.test(w0 || '') && sim.loads.length === nLoads, [c0, w0]);
  await page.click('#sv-flip-chk-off'); await sleep(300);
  await page.$eval('#sc-msg', (e) => { e.textContent = ''; });
  await page.click('#sv-align-load'); await sleep(400);
  const cOff = await chk(), wOff = await confirmText(), mOff = await page.$eval('#sc-msg', (e) => e.textContent);
  check('Two-sided, offset check: after "It is off" nothing can be loaded, with the reason and no question', cOff[0] === 'off' && wOff === null && /check failed/.test(mOff) && sim.loads.length === nLoads, [cOff, wOff, mOff]);
  const sentBefore = sim.sent.length;
  await page.click('#sv-flip-chk-move'); await sleep(300);
  const wMove = await confirmText(); await page.click('#sc-confirm-no'); await sleep(200);
  check('Two-sided, offset check: Move the camera over the tool point asks first and sends nothing when cancelled', /Move the camera over the point the tool is over now\?.*Z does not move/.test(wMove || '') && sim.sent.length === sentBefore, wMove);
  await page.click('#sv-flip-chk-ok'); await sleep(300);
  await page.click('#sv-align-load'); await sleep(300);
  const cOk = await chk(), wOk = await confirmText();
  check('Two-sided, offset check: once passed, loading asks the plain question', cOk[0] === 'ok' && /^Load the program turned/.test(wOk || '') && /\[Load\]$/.test(wOk || ''), [cOk, wOk]);
  await yes(); await waitMsg(/Loaded/, 5000);
  const l2 = sim.loads[sim.loads.length - 1], w = sim.state.wco, g0 = l2 && /G0 X(-?[\d.]+) Y(-?[\d.]+)/.exec(l2.text);
  // The program's (50, 0) is the measured corner; its X0 Y0 lies 50 mm back along the plate's front edge.
  const c7 = Math.cos(7 * Math.PI / 180), s7 = Math.sin(7 * Math.PI / 180), ex = corner[0] - 40 - w.x - 50 * c7, ey = corner[1] + 20 - w.y - 50 * s7;
  check('Two-sided: the program\'s X50 Y0 lands on the measured corner, so its X0 Y0 is 50 mm back along the turned edge (0.1 mm)', sim.loads.length === nLoads + 1 && !!g0 && near(+g0[1], ex, 0.1) && near(+g0[2], ey, 0.1), g0 && [+g0[1] - ex, +g0[2] - ey]);
  await page.click('#sv-align-mode [data-mode="two"]'); await sleep(300);
  check('Two-sided: back on Two points the extra fields are gone', await page.$eval('#sv-flip', (e) => e.hidden) === true);
}

// ---- Align: a ready file from this computer, and its points picked in the drawing ----
{
  const fsx = await import('node:fs'), osx = await import('node:os'), pathx = await import('node:path');
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'sc-file-')), file = pathx.join(dir, 'panel side 2.nc');
  fsx.writeFileSync(file, ['G21 G90', 'G0 X10 Y10', 'G1 Z-1 F300', 'G1 X110 Y10', 'G1 X110 Y60', 'G1 X10 Y60', 'G1 X10 Y10', 'G0 Z5', 'G0 X33 Y35', 'G1 Z-1', 'G2 X33 Y35 I-3 J0', 'G0 Z5', 'G0 X93 Y35', 'G1 Z-1', 'G3 X93 Y35 I-3 J0', 'G0 Z5', 'M30'].join('\n'));
  const asked = sim.loads.length;
  await (await page.$('#sv-prog-file')).uploadFile(file); await waitMsg(/Opened/, 5000);
  const st = () => page.evaluate(() => ({ name: document.getElementById('sv-prog-name').textContent, marks: document.querySelectorAll('#sv-prog-svg .sv-pm').length, shown: !document.getElementById('sv-prog').hidden, d: [...document.querySelectorAll('#sv-refs input')].map((e) => +e.value) }));
  const s0 = await st();
  check('Open a file: the program comes from this computer, is drawn with its marks, and nothing is loaded into ncSender yet', /^panel side 2\.nc: X 10\.000\.\.110\.000/.test(s0.name) && s0.shown && s0.marks === 7 && sim.loads.length === asked, s0);
  const g = await page.evaluate(() => { const s = document.getElementById('sv-prog-svg'), r = s.getBoundingClientRect(), vb = s.viewBox.baseVal, k = Math.min(r.width / vb.width, r.height / vb.height);
    return { ox: r.left + (r.width - vb.width * k) / 2, oy: r.top + (r.height - vb.height * k) / 2, k, vx: vb.x, vy: vb.y, marks: [...s.querySelectorAll('.sv-pm')].map((c) => [+c.getAttribute('cx'), +c.getAttribute('cy')]) }; });
  const at = (m, dx, dy) => page.mouse.click(g.ox + (m[0] - g.vx) * g.k + dx, g.oy + (m[1] - g.vy) * g.k + dy);
  await at(g.marks.find((m) => Math.abs(m[0] - 30) < 0.01), 3, -2); await sleep(300);
  await at(g.marks.find((m) => Math.abs(m[0] - 90) < 0.01), -2, 3); await sleep(300);
  const s1 = await st();
  check('Open a file: a click near each hole in the drawing makes its centre point 1 and point 2 of the program', near(s1.d[0], 30, 0.001) && near(s1.d[1], 35, 0.001) && near(s1.d[2], 90, 0.001) && near(s1.d[3], 35, 0.001), s1.d);
  await page.mouse.click(g.ox + 3, g.oy + 3); await sleep(300);
  check('Open a file: a click far from every mark changes nothing and says so', /Click nearer/.test(await page.$eval('#sc-msg', (e) => e.textContent)) && JSON.stringify((await st()).d) === JSON.stringify(s1.d));
  // Not a program: refused, the program opened before stays.
  const bad = pathx.join(dir, 'notes.txt'); fsx.writeFileSync(bad, 'hello\nno moves here\n');
  await (await page.$('#sv-prog-file')).uploadFile(bad); await waitMsg(/No X\/Y moves/, 5000);
  check('Open a file: a file without X/Y moves is refused and the program opened before stays', /^panel side 2\.nc/.test((await st()).name));
  fsx.rmSync(dir, { recursive: true, force: true });
}

// ---- Trace the plate over several pictures, then cut it ----
await page.click('#sc-tab-trace'); await sleep(300);
// Even out the light: white paper under the camera, lighter in the middle than at the corners.
{
  const realCapture = sim.capture;
  sim.capture = async () => { const w = 1280, h = 720, d = new Uint8Array(w * h); for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) { const rx = (u - w / 2) / (w / 2), ry = (v - h / 2) / (w / 2); d[v * w + u] = Math.round(230 * (1 - 0.5 * (rx * rx + ry * ry))); } return jpeg({ w, h, d }); };
  await page.click('#sv-flat-box summary'); await sleep(200);
  await page.click('#sv-flat-take');
  const fm = await waitMsg(/Light measured|could not|too|nearly/i, 15000);
  for (let i = 0; i < 20 && !(sim.settings.vision && sim.settings.vision.flat); i++) await sleep(250);
  const fl = sim.settings.vision && sim.settings.vision.flat;
  check('Even out the light: measured on white paper, saved in the settings, and the window says how dark the corners are', /Light measured: the darkest part of the picture gets 3\d %/.test(fm) && !!fl && fl.w === 1280 && fl.h === 720 && fl.v.length === fl.cols * fl.rows, [fm, fl && [fl.cols, fl.rows, Math.min(...fl.v)]]);
  check('Even out the light: the state says it is in use', /in use/.test(await page.$eval('#sv-flat-state', (e) => e.textContent)));
  await page.click('#sv-flat-forget'); await sleep(600);
  check('Even out the light: Forget it removes it from the settings', sim.settings.vision.flat === null, sim.settings.vision.flat);
  sim.capture = realCapture;
}
await page.click('#sv-area-mode button[data-area="area"]'); await sleep(200);
await moveTo(118, 100); await page.click('#sv-corner1');
await moveTo(182, 140); await page.click('#sv-corner2'); await sleep(300);
const areaKv = await page.$eval('#sv-area-kv', (e) => e.textContent);
check('Trace: the area plan counts its pictures', /\d+ pictures/.test(areaKv), areaKv);
const lb = sim.sent.length;
await page.click('#sv-trace-go'); await yes();
const tMsg = await waitMsg(/Traced|stopped|could not/i, 240000);
check('Trace: finishes', /Traced/.test(tMsg), tMsg);
check('Trace: the machine is back at the second corner and only X/Y jogs were sent', near(sim.state.mpos.x, 182, 1e-6) && near(sim.state.mpos.y, 140, 1e-6) && sim.sent.slice(lb).every((l) => /^\$J=G91 G21 X-?\d+\.\d{3} Y-?\d+\.\d{3} F1500$/.test(l.line)));
const pathsNote = await page.$eval('#sv-paths-note', (e) => e.textContent);
check('Trace: outlines found', /outlines? found/.test(pathsNote), pathsNote);
check('Trace: the plate is found as a dark part by itself, and the edge level follows the edges', /A dark part \(found by itself\)/.test(pathsNote) && (await page.$eval('#sv-level-text', (e) => e.textContent)) === 'auto', pathsNote);
await page.screenshot({ path: 'tests/shots/vision-trace.png' });
check('Trace: the kept plate outline is drawn over the picture, though its corners are out of view (found in the bug hunt)', await page.$eval('#sc-vis', (e) => [...e.querySelectorAll('path[stroke="#2ee6a6"]')].some((p) => (p.getAttribute('d').match(/L/g) || []).length > 20)));
// A click inside the plate, away from its lines, keeps only the plate and its holes.
await moveTo(150, 120);
await clickAt([150, 110]);
const pickMsg = await waitMsg(/Kept this part/, 4000);
check('Trace: a click inside the plate keeps only the plate and its hole and slot', /Kept this part and its 2 holes/.test(pickMsg), pickMsg);
await moveTo(182, 140);
await page.click('#sv-keep-big'); await sleep(400);
await page.click('#sv-trace-steps button[data-tstep="3"]'); await sleep(300);
await page.evaluate(() => { const set = (k, v) => { const el = document.getElementById('sv-c-' + k); el.value = v; el.dispatchEvent(new Event('change')); }; set('tool', 3); set('depth', 3); set('step', 1.5); set('tabs', 4); set('rpm', 16000); });
await page.click('#sv-cut-load'); await yes(); await waitMsg(/Loaded/, 8000);
const cut = sim.loads[sim.loads.length - 1];
check('Trace cut: loaded into ncSender', !!cut && /^Spindle Camera trace .*\.nc$/.test(cut.name), cut && cut.name);
if (cut) {
  const pts0 = [...cut.text.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  // A straight side is one G1 move now (lines and arcs): points every 0.5 mm along each move as well.
  const pts = [];
  for (let i = 0; i < pts0.length; i++) { pts.push(pts0[i]); const a = pts0[i], b = pts0[i + 1]; if (!b) break; const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 70) for (let t = 0.5; t < L; t += 0.5) pts.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]); }
  // Work -> machine crosshair frame: + wco + offset. The outer path should be 1.5 mm outside the plate.
  const w = sim.state.wco, toFrame = (p) => [p[0] + w.x + 40, p[1] + w.y - 20];
  const P = scene.plate, segD = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const ins = (p) => { let c = false; for (let a = 0, b = 3; a < 4; b = a++) if ((P[a][1] > p[1]) !== (P[b][1] > p[1]) && p[0] < (P[b][0] - P[a][0]) * (p[1] - P[a][1]) / (P[b][1] - P[a][1]) + P[a][0]) c = !c; return c; };
  // Along the sides, not within 3 mm of a corner: a sharp corner comes out slightly rounded (README).
  const outer = pts.map(toFrame).filter((p) => !ins(p) && Math.min(...P.map((c) => Math.hypot(p[0] - c[0], p[1] - c[1]))) > 3).map((p) => Math.min(...[0, 1, 2, 3].map((i) => segD(p, P[i], P[(i + 1) % 4]))));
  const straight = outer.filter((x) => x < 2.2);
  check('Trace cut: along the sides the outside path runs 1.5 mm from the true plate edge (0.04 mm)', straight.length > 20 && Math.min(...straight) > 1.46 && Math.max(...straight) < 1.54, [Math.min(...straight).toFixed(3), Math.max(...straight).toFixed(3), straight.length]);
  check('Trace cut: 2 passes, 4 tabs, spindle 16000, ends with M5 and M30', /\(.*tool 3\.000 mm, depth 3\.000 mm in 2 passes, 4 tabs/.test(cut.text) && /M3 S16000/.test(cut.text) && /M5\nM30\n$/.test(cut.text));
  check('Trace cut: the hole is cut too, inside it', pts.map(toFrame).some((p) => Math.hypot(p[0] - scene.hole.at[0], p[1] - scene.hole.at[1]) < 4));
}

// Loading is refused while a job runs, and when ncSender cannot say whether one does.
{
  const n0 = sim.loads.length;
  sim.job = 'running';
  await page.$eval('#sc-msg', (e) => { e.textContent = ''; });
  await page.click('#sv-cut-load'); await yes(); const m1 = await waitMsg(/running|Loaded/, 8000);
  sim.job = null; sim.stateDown = true;
  await page.$eval('#sc-msg', (e) => { e.textContent = ''; });
  await page.click('#sv-cut-load'); await yes(); const m2 = await waitMsg(/Could not read|Loaded/, 8000);
  sim.stateDown = false;
  check('Loading: refused while a job runs, and when the job state cannot be read; nothing was loaded', /running or paused/.test(m1) && /Could not read/.test(m2) && sim.loads.length === n0, [m1, m2, sim.loads.length - n0]);
}

check('no page errors', errors.length === 0, errors);
clearInterval(live);
await browser.close();
await host.close();
console.log(`\n${count - fails} of ${count} vision checks passed`);
process.exit(fails ? 1 : 0);
