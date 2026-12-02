// Opens the plugin window (plugin/config.html) in headless Chrome against the
// simulated ncSender, clicks through every tab and button, and saves
// screenshots to tests/shots/ to be looked at.
// Usage: node tests/page.test.mjs      (needs Chrome and "npm install")
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';

let fails = 0, count = 0;
function check(name, got, want) {
  count++;
  const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '\n     got:  ' + JSON.stringify(got) + '\n     want: ' + String(want instanceof RegExp ? want : JSON.stringify(want))));
  if (!ok) fails++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });

// A test picture for the fake camera: a board with a drilled mark at the centre.
const painter = await browser.newPage();
await painter.setViewport({ width: 1280, height: 720 });
await painter.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
  <rect width="1280" height="720" fill="#b98a54"/>
  <g stroke="#a47743" stroke-width="3">${Array.from({ length: 24 }, (_, i) => `<path d="M0 ${i * 31 + 8} C 320 ${i * 31 - 6}, 900 ${i * 31 + 22}, 1280 ${i * 31 + 4}" fill="none"/>`).join('')}</g>
  <rect x="150" y="110" width="330" height="210" fill="none" stroke="#3b2a18" stroke-width="4"/>
  <circle cx="640" cy="360" r="15" fill="#2a1c0e"/><circle cx="640" cy="360" r="5" fill="#0d0805"/>
  <circle cx="930" cy="470" r="70" fill="none" stroke="#3b2a18" stroke-width="4"/>
  <text x="40" y="690" font-family="sans-serif" font-size="30" fill="#3b2a18">TEST PICTURE (simulated camera)</text>
</svg></body>`);
const frame = await painter.screenshot({ type: 'jpeg', quality: 80 });
await painter.close();

const host = await startSim({ port: 8090, cameraPort: 81, frame });
const sim = host.sim;
sim.settings = { camera: '127.0.0.1' };          // the fake camera answers on 127.0.0.1:81/stream
host.restart();

const page = await browser.newPage();
await page.setViewport({ width: 1320, height: 900 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const text = (id) => page.$eval('#' + id, (e) => e.textContent.replace(/\s+/g, ' ').trim());
const disabled = (id) => page.$eval('#' + id, (e) => e.disabled);
const tab = async (name) => { await page.click('#sc-tab-' + name); await sleep(80); };
// A screenshot of the plugin window with a little of the page around it.
const shot = async (name) => {
  const b = await page.$eval('#dialog', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const vp = page.viewport();
  const x = Math.max(0, b.x - 12), y = Math.max(0, b.y - 12);
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), captureBeyondViewport: true,
    clip: { x, y, width: Math.min(vp.width - x, b.w + 24), height: b.h + 24 } });
};
const waitText = (id, re, ms = 6000) => page.waitForFunction((id, src) => new RegExp(src).test(document.getElementById(id).textContent), { timeout: ms }, id, re.source);
const moveTo = async (x, y, z) => { sim.state.mpos = { x, y, z: z === undefined ? sim.state.mpos.z : z }; await sleep(900); };
const confirmYes = async () => { await page.waitForSelector('#sc-confirm:not([hidden])'); await page.click('#sc-confirm-yes'); };

await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');

// ---- View --------------------------------------------------------------------
await waitText('sc-cam-text', /Camera live/);
await waitText('sc-mach-text', /Idle/);
check('camera pill', await text('sc-cam-text'), 'Camera live');
check('machine pill', await text('sc-mach-text'), 'Idle');
check('position readout', await text('sc-pos'), 'X100.000Y100.000Z-30.000');
check('camera stream address', await page.$eval('#sc-img', (e) => e.src), 'http://127.0.0.1:81/stream');
check('snapshot link', await page.$eval('#sc-snap', (e) => e.href), 'http://127.0.0.1/api/capture_image?source=0');
check('picture is shown (no overlay)', await page.$eval('#sc-nopic', (e) => getComputedStyle(e).display), 'none');
check('crosshair is drawn', await page.$eval('#sc-cross', (e) => e.querySelectorAll('line').length + ',' + e.querySelectorAll('circle').length), '8,3');
await shot('1-view');

await page.select('#sc-crosshair', 'cross');
await page.select('#sc-color', 'red');
await page.select('#sc-rotate', '90');
await page.click('#sc-fliph');
await page.$eval('#sc-zoom', (e) => { e.value = '2.5'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(1200);
check('view settings are saved to ncSender', [sim.settings.crosshair, sim.settings.color, sim.settings.rotate, sim.settings.flipH, sim.settings.zoom], ['cross', 'red', 90, true, 2.5]);
check('picture is turned, mirrored and zoomed', await page.$eval('#sc-img', (e) => e.style.transform), /^rotate\(90deg\) scale\(-1\.40\d*, ?1\.40\d*\)$/);
check('cross only: no ring', await page.$eval('#sc-cross', (e) => e.querySelectorAll('line').length + ',' + e.querySelectorAll('circle').length), '8,1');
await shot('2-view-turned-zoomed');
await page.select('#sc-crosshair', 'both'); await page.select('#sc-color', 'green'); await page.select('#sc-rotate', '0'); await page.click('#sc-fliph');
await page.$eval('#sc-zoom', (e) => { e.value = '1'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(1200);

// ---- Zero, before calibration -------------------------------------------------
await tab('zero');
check('zero is off before calibration', [await disabled('sc-zero-cross'), await disabled('sc-move-tool'), await disabled('sc-move-cam')], [true, true, true]);
check('and says why', await text('sc-zero-why'), 'Calibrate the camera first, under Setup.');
await shot('3-zero-not-calibrated');

// ---- Setup: calibrate ---------------------------------------------------------
await tab('setup');
check('step 2 is off until step 1 is done', [await disabled('sc-cal-tool'), await disabled('sc-cal-cam')], [false, true]);
await shot('4-setup-start');
await page.click('#sc-cal-tool');
await waitText('sc-msg', /Tool position saved/);
check('tool mark shown', await text('sc-cal-info'), /Tool mark\s*X 100\.000\s+Y 100\.000/);
await page.click('#sc-cal-cam');
check('refuses when the machine has not moved', await text('sc-msg'), /has not moved/);
await moveTo(140, 80, -10);
await page.click('#sc-cal-cam');
await waitText('sc-msg', /Camera calibrated/);
check('offset shown', await text('sc-cal-info'), /Camera offset\s*X \+40\.000 mm\s+Y -20\.000 mm/);
await sleep(1200);
check('offset saved to ncSender', [sim.settings.offset.x, sim.settings.offset.y, sim.settings.offset.z, sim.settings.toolMark], [40, -20, -10, null]);
check('both steps ticked', await page.$$eval('.sc-steps li', (l) => l.map((e) => e.className)), ['sc-done', 'sc-done']);
await shot('5-setup-calibrated');

// ---- Zero ---------------------------------------------------------------------
await tab('zero');
await page.waitForFunction(() => !document.getElementById('sc-zero-cross').disabled, { timeout: 6000 });
check('nothing was sent to the controller so far', sim.sent.length, 0);
await page.click('#sc-zero-cross');
await page.waitForSelector('#sc-confirm:not([hidden])');
check('zero asks first', await text('sc-confirm-text'), /Set work X0 Y0 at the point under the crosshair\? The machine does not move and Z is not changed\./);
await shot('6-zero-confirm');
await page.click('#sc-confirm-no');
check('cancel sends nothing', sim.sent.length, 0);
await page.click('#sc-zero-cross');
await confirmYes();
await waitText('sc-msg', /X\/Y zero is set at the crosshair point/);
check('one G10 line sent', sim.sent.map((s) => s.line), ['G10 L20 P0 X[0+40.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]']);

await sleep(1600);
await page.click('#sc-move-tool');
await page.waitForSelector('#sc-confirm:not([hidden])');
check('move says how far', await text('sc-confirm-text'), /The machine will move X -40\.000 mm and Y \+20\.000 mm\. Z does not move/);
await shot('7-move-confirm');
await page.click('#sc-confirm-yes');
await waitText('sc-msg', /Move sent/);
check('one jog sent', sim.sent[1].line, '$J=G91 G21 X-40.000 Y20.000 F1500');
await waitText('sc-pos', /X100\.000Y100\.000/);
check('tool is back over the mark', [sim.state.mpos.x, sim.state.mpos.y, sim.state.mpos.z], [100, 100, -10]);
await sleep(1600);
await page.click('#sc-move-cam');
await confirmYes();
await waitText('sc-msg', /Move sent/);
check('camera is back over the mark', [sim.sent[2].line, sim.state.mpos.x, sim.state.mpos.y], ['$J=G91 G21 X40.000 Y-20.000 F1500', 140, 80]);

// ---- Zero while a job runs ----------------------------------------------------
sim.state.jobStatus = 'running'; sim.state.machineStatus = 'Run';
await waitText('sc-zero-why', /job is running or paused/);
check('all three buttons are off during a job', [await disabled('sc-zero-cross'), await disabled('sc-move-tool'), await disabled('sc-move-cam')], [true, true, true]);
check('machine pill shows the job', await text('sc-mach-text'), 'Run · job running');
await shot('8-zero-job-running');
const before = sim.sent.length;
const direct = await page.evaluate(() => fetch('/api/plugins/community.spindle-camera/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'move', target: 'tool' }) }).then((r) => r.json()));
check('a request that skips the buttons is refused too', [direct.ok, sim.sent.length - before], [false, 0]);
sim.state.jobStatus = null; sim.state.machineStatus = 'Idle';
await waitText('sc-mach-text', /^Idle$/);

// ---- Measure ------------------------------------------------------------------
await tab('measure');
check('no points yet', await text('sc-points'), '');
await moveTo(10, 0); await page.click('#sc-point-add'); await sleep(150);
await moveTo(0, 10); await page.click('#sc-point-add'); await sleep(150);
check('two points: distance and angle', await text('sc-two'), /P1 to P2.*Distance\s*14\.142 mm.*X \/ Y\s*-10\.000 \/ \+10\.000 mm.*Angle from X\+\s*135\.00°.*Off square by\s*-45\.00°/);   // 135 is 45 short of 180
await moveTo(-10, 0); await page.click('#sc-point-add'); await sleep(150);
check('three points on a 20 mm circle about 0,0', await text('sc-three'), /Diameter\s*20\.000 mm.*Centre\s*X 0\.000\s+Y 0\.000/);
await sleep(1200);
check('points saved to ncSender', sim.settings.points, [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }]);
await shot('9-measure');
await page.waitForFunction(() => { const b = document.getElementById('sc-zero-centre'); return b && !b.disabled; }, { timeout: 6000 });
await page.click('#sc-zero-centre');
await confirmYes();
await waitText('sc-msg', /zero is set at the circle centre/);
// Machine at -10,0; centre seen at 0,0; offset 40,-20: tool reads -10-0+40, 0-0-20.
check('zero at the circle centre', sim.sent[sim.sent.length - 1].line, 'G10 L20 P0 X[0+30.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]');
await sleep(1600);
await page.click('#sc-points [data-zero="0"]');
await confirmYes();
await waitText('sc-msg', /zero is set at point P1/);
check('zero at point P1', sim.sent[sim.sent.length - 1].line, 'G10 L20 P0 X[0+20.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]');
await moveTo(5, 0); await page.click('#sc-point-add'); await sleep(150);
await moveTo(0, 0); await page.click('#sc-point-add'); await sleep(150);
check('three points in a line make no circle', await text('sc-three'), /in a line/);
check('and no button to zero at a centre', await page.$('#sc-zero-centre'), null);
await moveTo(100, 1); await page.click('#sc-point-add'); await sleep(150);
check('a nearly square edge shows how far off it is', await text('sc-two'), /P5 to P6.*Distance\s*100\.005 mm.*Angle from X\+\s*0\.57\u00b0.*Off square by\s*0\.57\u00b0/);
await page.click('#sc-points [data-del="5"]'); await sleep(150);
check('a point can be deleted', await page.$$eval('#sc-points tr', (r) => r.length - 1), 5);
await page.click('#sc-point-clear'); await sleep(150);
check('all points can be cleared', await text('sc-points'), '');

// ---- Not connected ------------------------------------------------------------
sim.state.connected = false;
await waitText('sc-mach-text', /not connected/);
check('no position when not connected', await text('sc-pos'), '');
check('cannot save a point when not connected', await disabled('sc-point-add'), true);
sim.state.connected = true;
await waitText('sc-mach-text', /^Idle$/);

// ---- Setup: clear, and a camera that does not answer ---------------------------
await tab('setup');
await page.click('#sc-cal-clear');
await confirmYes();
await sleep(1300);
check('calibration cleared in ncSender', [sim.settings.offset, sim.settings.toolMark], [null, null]);
await page.$eval('#sc-camera', (e) => { e.value = 'not a camera!'; });
await page.click('#sc-camera-save');
check('a bad address is refused', await text('sc-msg'), 'That camera address is not valid.');
await page.$eval('#sc-camera', (e) => { e.value = 'http://127.0.0.1:8999/stream'; });
await page.click('#sc-camera-save');
await waitText('sc-cam-text', /No picture/);
await waitText('sc-nopic-text', /No answer from http:\/\/127\.0\.0\.1:8999\/stream/);
check('says the camera does not answer', await text('sc-nopic-text'), /Check that the camera has power and is on the same network/);
await shot('10-setup-no-camera');
await page.$eval('#sc-camera', (e) => { e.value = 'http://127.0.0.1:81/stream'; });
await page.click('#sc-camera-save');
await waitText('sc-cam-text', /Camera live/);
check('a full stream address works, and has no snapshot link', await page.$eval('#sc-snap', (e) => e.style.display), 'none');

// ---- Light theme, and a narrow window -----------------------------------------
await tab('view');
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
await shot('11-view-light');
await tab('setup'); await shot('12-setup-light');
await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
await page.setViewport({ width: 700, height: 1250 });
await sleep(300);
await tab('zero'); await shot('13-narrow');
await page.setViewport({ width: 1320, height: 900 });

// ---- Closing the window -------------------------------------------------------
await sleep(600);
check('one video connection while open', sim.streams, 1);
await page.evaluate(() => window.closePlugin());
await sleep(1200);
const calls = sim.requests;
await sleep(1500);
check('polling stops after the window is closed', sim.requests - calls, 0);
check('the video connection is closed', sim.streams, 0);
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
check('opens again cleanly', await text('sc-mach-text'), 'Idle');

check('no page errors', errors.filter((e) => !/ERR_CONNECTION_REFUSED|Failed to load resource/.test(e)), []);

await browser.close();
await host.close();
console.log('\n' + (count - fails) + ' of ' + count + ' page checks passed. Screenshots are in tests/shots/.');
process.exit(fails ? 1 : 0);
