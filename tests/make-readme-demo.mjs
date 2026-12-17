// Records docs/demo.gif, the one animation in the README: every main feature in one
// loop, at a medium pace, in the owner's ncSender colours (blue accent, never the
// default green). Usage: node tests/make-readme-demo.mjs
// (Built from make-demo.mjs.) Records the animations for the README from the real plugin (plugin/config.html
// and plugin/overlay.html) running against the simulated ncSender, with a
// simulated camera picture that moves when the simulated machine jogs:
//   docs/demo.gif          jog, zoom, set zero, measure
//   docs/demo-float.gif    the floating camera window
//   docs/demo-colour.gif   white balance from white paper
//   docs/demo-firmware.gif new camera firmware over Wi-Fi
//   docs/how-it-works.svg  the looping scene of the small window, as an animated picture
// Usage: node tests/make-demo.mjs      (needs Chrome, ffmpeg and "npm install")
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startSim, makeFirmware } from './sim-ncsender.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.join(HERE, '..', 'docs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-demo-'));
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });

// ---- the simulated camera: a board seen from above, 8 px per mm ---------------
const S = 8;
// It has a browser of its own, so painting a frame never waits for the plugin's page.
const studio = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });
const painter = await studio.newPage();
await painter.setViewport({ width: 1280, height: 720 });
const grain = Array.from({ length: 70 }, (_, i) => `<path d="M-900 ${i * 34 - 800} C -200 ${i * 34 - 818}, 700 ${i * 34 - 780}, 2200 ${i * 34 - 804}" fill="none"/>`).join('');
await painter.setContent(`<body style="margin:0;overflow:hidden"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
  <!-- The colour the camera gives: its red and blue gains multiply red and blue. -->
  <filter id="cast" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feColorMatrix id="castm" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0"/></filter>
  <g filter="url(#cast)">
  <rect width="1280" height="720" fill="#b98a54"/>
  <g id="world">
    <g stroke="#a47743" stroke-width="3">${grain}</g>
    <!-- a pencil cross with a V-bit mark at machine 140,80 -->
    <path d="M-34 0H34M0 -34V34" stroke="#3b2a18" stroke-width="2.5"/>
    <circle r="7" fill="#2a1c0e"/><circle r="2.5" fill="#0d0805"/>
    <!-- a 20 mm hole, centre 30 mm right and 15 mm up from the mark -->
    <circle cx="${30 * S}" cy="${-15 * S}" r="${10 * S}" fill="#5d4326" stroke="#2a1c0e" stroke-width="5"/>
    <circle cx="${30 * S}" cy="${-15 * S}" r="${10 * S - 9}" fill="#3a2915"/>
    <!-- the edge of the board -->
    <rect x="${-42 * S}" y="${-60 * S}" width="${14 * S}" height="${140 * S}" fill="#2b3138"/>
    <path d="M${-28 * S} ${-60 * S}V${80 * S}" stroke="#2a1c0e" stroke-width="5"/>
    <!-- a sheet of white paper under the crosshair, for the white balance -->
    <rect id="paper" x="-230" y="-170" width="460" height="340" fill="#f3f3ee" stroke="#c9c9c0" stroke-width="2" transform="rotate(-4)" style="display:none"/>
  </g>
  </g>
  <text x="28" y="696" font-family="sans-serif" font-size="26" font-weight="600" fill="#2a1c0e" stroke="#ecd9b8" stroke-width="6" paint-order="stroke">Simulated camera</text>
</svg></body>`);
// The camera is over machine x,y. The mark is at 140,80.
// Without white balance this sensor's picture is yellow-green; it is right at red 1.29 and blue 1.905.
const CAST = { red: 0.62 / 0.80, blue: 0.42 / 0.80 };
let gains = { red: 1290, blue: 1905 }, paperShown = false;
async function picture(x, y) {
  await painter.evaluate((tx, ty, r, b, paper) => {
    document.getElementById('world').setAttribute('transform', 'translate(' + tx + ',' + ty + ')');
    document.getElementById('castm').setAttribute('values', r + ' 0 0 0 0  0 1 0 0 0  0 0 ' + b + ' 0 0  0 0 0 1 0');
    document.getElementById('paper').style.display = paper ? '' : 'none';
  }, 640 + (140 - x) * S, 360 - (80 - y) * S, Math.min(1.6, CAST.red * gains.red / 1000), Math.min(1.6, CAST.blue * gains.blue / 1000), paperShown);
  return painter.screenshot({ type: 'jpeg', quality: 82 });
}

const start = { x: 120, y: 60 };
const host = await startSim({ port: 8090, cameraPort: 81, frame: await picture(start.x, start.y) });
const sim = host.sim;
// This camera sees 8 pixels per mm, straight down: a picture calibration that fits it.
sim.settings = { camera: '127.0.0.1', offset: { x: 40, y: -20, z: -10, at: Date.now() }, lens: { w: 1280, h: 720, n: 1280, cx: 640, cy: 360, k1: 0, k2: 0, g: [160, 0, 0, -160, 0, 0], z0: -10, d0: null, tag: 20, rms: 0.01, max: 0.02, at: Date.now() } };
sim.capture = () => picture(sim.state.mpos.x, sim.state.mpos.y);
sim.state.mpos = { x: start.x, y: start.y, z: -10 };
sim.picture.red = gains.red; sim.picture.blue = gains.blue;
sim.firmware.version = '0.7'; sim.focus.has = true; sim.focus.runMs = 1800;
sim.settings.zoom = 1.5;
sim.site.manifest = { firmwares: [{ id: 'cnc-cam', version: '0.7', builds: { 'ESP32-P4': { variants: [{ id: 'rev3', parts: [{ path: 'firmware/cnccam-0.7/ESP32-P4-rev3/app.bin', address: 65536 }] }] } } }] };      // a camera that was balanced before
host.restart();

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 760 });
await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
// The owner's ncSender theme, read from a screenshot of the machine's screen.
const THEME = ':root, body.theme-dark { --color-accent: #4090f7; --color-bg: #090b0f; --color-surface: #1c222d; --color-surface-muted: #222a37; }';
await page.addStyleTag({ content: THEME });

await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 8000 });
await page.waitForFunction(() => !document.getElementById('sc-zero-cross').disabled, { timeout: 8000 });

// A pointer drawn in the page, so the clicks can be followed.
await page.evaluate(() => {
  const c = document.createElement('div');
  c.id = 'demo-pointer';
  c.style.cssText = 'position:fixed;left:900px;top:420px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,255,255,.35);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.6);z-index:99999;pointer-events:none;transition:left .35s ease,top .35s ease,transform .12s ease';
  document.body.appendChild(c);
});

let n = 0;
const frames = [];                       // [file, seconds]
async function snap(seconds = 0.12) {
  const file = path.join(TMP, 'f' + String(n++).padStart(4, '0') + '.png');
  await page.screenshot({ path: file });
  frames.push([file, seconds]);
}
async function hold(seconds) { await snap(seconds); }
// Record what happens in the window for a while (the motion in it), about 9 frames a second.
async function watch(seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) { await sleep(60); await snap(0.11); }
}
async function pointAt(sel) {
  const p = await page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.evaluate((x, y) => { const c = document.getElementById('demo-pointer'); c.style.left = x + 'px'; c.style.top = y + 'px'; }, p.x, p.y);
  for (let i = 0; i < 4; i++) { await sleep(100); await snap(0.1); }
}
async function click(sel) {
  await pointAt(sel);
  await page.evaluate(() => { document.getElementById('demo-pointer').style.transform = 'scale(.6)'; });
  await sleep(90); await snap(0.12);
  await page.waitForFunction((sel) => !document.querySelector(sel).disabled, { timeout: 6000 }, sel);
  await page.click(sel);
  await page.evaluate(() => { document.getElementById('demo-pointer').style.transform = ''; });
  await watch(0.45); await snap(0.4);
}
// Jog the simulated machine in small steps; the picture follows.
async function jog(x, y, steps = 10) {
  const from = { ...sim.state.mpos };
  sim.state.machineStatus = 'Jog';     // what the controller reports while it jogs
  for (let i = 1; i <= steps; i++) {
    const k = (1 - Math.cos(Math.PI * i / steps)) / 2;
    const px = Math.round((from.x + (x - from.x) * k) * 1000) / 1000, py = Math.round((from.y + (y - from.y) * k) * 1000) / 1000;
    sim.state.mpos = { x: px, y: py, z: from.z };
    host.setFrame(await picture(px, py));
    await sleep(520);                   // the stream and the position readout catch up
    await snap(0.14);
  }
  sim.state.machineStatus = 'Idle';
  await sleep(500); await snap(0.3);
}
async function zoom(v) {
  await page.$eval('#sc-zoom', (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await sleep(120); await snap(0.14);
}


async function caption(text) {
  await page.evaluate((t) => {
    let c = document.getElementById('demo-cap');
    if (!c) { c = document.createElement('div'); c.id = 'demo-cap'; c.style.cssText = 'position:fixed;left:50%;top:78px;transform:translateX(-50%);padding:9px 20px;border-radius:999px;background:#4090f7;color:#fff;font:700 19px Inter,system-ui,sans-serif;z-index:99998;pointer-events:none;box-shadow:0 6px 20px rgba(0,0,0,.5)'; document.body.appendChild(c); }
    c.textContent = t; c.style.display = t ? '' : 'none';
  }, text);
}
async function press(sel, times) {
  for (let i = 0; i < times; i++) {
    await click(sel);
    host.setFrame(await picture(sim.state.mpos.x, sim.state.mpos.y));
    await sleep(450); await snap(0.2);
  }
}
const pageTab = (name) => '#sc-pages [data-page="' + name + '"]';

// 1. Jog the crosshair onto the mark.
await caption('Jog the crosshair onto a mark');
await hold(1.4);
await click('#sc-tab-jog');
await click('#sc-jog-steps [data-step="10"]');
await press('#sc-jog-xp', 2);
await press('#sc-jog-yp', 2);
await hold(1.0);

// 2. Zoom in and back.
await caption('Zoom in to check');
await click('#sc-tab-view');
await pointAt('#sc-zoom');
for (const v of [2, 2.5, 3, 3.5, 4]) await zoom(v);
await hold(1.2);
for (const v of [3, 2, 1.5]) await zoom(v);
await sleep(1300);

// 2b. Drag the divider between the picture and the settings.
await caption('Drag the divider to resize the picture');
await pointAt('#sc-split');
{
  const b = await (await page.$('#sc-split')).boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  const to = async (dx) => { await page.mouse.move(x + dx, y, { steps: 2 }); await page.evaluate(([px, py]) => { const c = document.getElementById('demo-pointer'); if (c) { c.style.left = px + 'px'; c.style.top = py + 'px'; } }, [x + dx, y]); await sleep(130); await snap(0.14); };
  for (let dx = 0; dx >= -260; dx -= 65) await to(dx);
  await hold(1.0);
  for (let dx = -260; dx <= 0; dx += 65) await to(dx);
  await page.mouse.up();
  await page.$eval('#sc-split', (e) => e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  await hold(0.8);
}

// 3. Set X/Y zero there.
await caption('Set X/Y zero at the crosshair');
await click('#sc-tab-zero');
await watch(0.8);
await click('#sc-zero-cross');
await hold(1.4);
await click('#sc-confirm-yes');
await watch(1.6);
await hold(1.0);

// 4. Measure a hole from three points.
await caption('Measure a hole from three points');
await click('#sc-tab-measure');
for (const [x, y] of [[180, 95], [170, 105], [160, 95]]) {
  await jog(x, y, 5);
  await click('#sc-point-add');
  await watch(0.4);
}
await page.waitForFunction(() => { const b = document.getElementById("sc-zero-centre"); return b && !b.disabled; }, { timeout: 8000 });
await hold(2.6);

// 5. Autofocus.
await caption('Autofocus');
await click('#sc-tab-colour');
await page.waitForFunction(() => !document.getElementById('sc-focus').hidden, { timeout: 8000 });
await page.$eval('#sc-focus-go', (e) => e.scrollIntoView({ block: 'center' }));
await hold(0.8);
await click('#sc-focus-go');
await watch(2.4);
await hold(1.4);

// 6. Camera power from an output.
await caption('Keep the camera powered from an output');
await click('#sc-tab-camera');
await click('#sc-power-sum');
await page.$eval('#sc-power', (e) => e.scrollIntoView({ block: 'center' }));
await pointAt('#sc-power-out');
await page.select('#sc-power-out', 'x1');
await watch(0.5); await hold(1.6);
await click('#sc-confirm-yes');
await watch(1.5); await hold(1.4);

// 7. Vision and Devices pages.
await caption('Vision: trace parts, over several pictures');
await click(pageTab('vision'));
await click('#sc-tab-trace');
await click('#sv-area-mode [data-area="area"]');
await jog(158, 88, 3); await sleep(900); await click('#sv-corner1');
await jog(182, 102, 3); await sleep(900); await click('#sv-corner2');
await click('#sv-trace-go'); await hold(0.9);
{
  // The live picture follows the machine while it takes the pictures.
  const follow = setInterval(async () => { host.setFrame(await picture(sim.state.mpos.x, sim.state.mpos.y)); }, 400);
  await click('#sc-confirm-yes');
  await page.waitForFunction(() => !document.getElementById('sv-trace-stop').hidden, { timeout: 5000 });
  await pointAt('#sv-trace-stop'); await hold(0.8);
  await page.waitForFunction(() => /Traced/.test(document.getElementById('sc-msg').textContent), { timeout: 60000 });
  clearInterval(follow);
}
await hold(2.2);
await click('#sv-trace-steps [data-tstep="3"]'); await click('#sv-cut-show'); await hold(1.6);
await caption('Align: open your file and click its reference points');
await click('#sc-tab-align');
{
  const f = path.join(TMP, 'panel.nc');
  fs.writeFileSync(f, ['G21 G90', 'G0 X10 Y10', 'G1 Z-1 F300', 'G1 X110 Y10', 'G1 X110 Y60', 'G1 X10 Y60', 'G1 X10 Y10', 'G0 Z5', 'G0 X33 Y35', 'G1 Z-1', 'G2 X33 Y35 I-3 J0', 'G0 Z5', 'G0 X93 Y35', 'G1 Z-1', 'G3 X93 Y35 I-3 J0', 'G0 Z5', 'M30'].join('\n'));
  await pointAt('#sv-prog-open');
  await (await page.$('#sv-prog-file')).uploadFile(f);
  await watch(0.8); await hold(1.4);
  const g = await page.evaluate(() => { const s = document.getElementById('sv-prog-svg'), r = s.getBoundingClientRect(), vb = s.viewBox.baseVal, k = Math.min(r.width / vb.width, r.height / vb.height);
    return { ox: r.left + (r.width - vb.width * k) / 2, oy: r.top + (r.height - vb.height * k) / 2, k, vx: vb.x, vy: vb.y }; });
  for (const hx of [30, 90]) {
    const x = g.ox + (hx - g.vx) * g.k, y = g.oy + (g.vy + (0) + ((await page.evaluate(() => document.getElementById('sv-prog-svg').viewBox.baseVal.height)) - 0) * 0 + 0) * 0 + (await page.evaluate((hx) => { const c = [...document.querySelectorAll('#sv-prog-svg .sv-pm')].find((e) => Math.abs(+e.getAttribute('cx') - hx) < 0.01); const b = c.getBoundingClientRect(); return b.top + b.height / 2; }, hx));
    await page.evaluate(([px, py]) => { const c = document.getElementById('demo-pointer'); c.style.left = px + 'px'; c.style.top = py + 'px'; }, [x, y]);
    await watch(0.5); await page.mouse.click(x, y); await watch(0.4); await hold(1.0);
  }
  await hold(1.0);
}
await caption('Two-sided work: line both sides up on one corner');
await click('#sv-align-mode [data-mode="flip"]');
await page.$eval('#sv-flip-w', (e) => { e.value = 300; e.dispatchEvent(new Event('change', { bubbles: true })); });
await page.$eval('#sv-flip-h', (e) => { e.value = 200; e.dispatchEvent(new Event('change', { bubbles: true })); });
await watch(0.5); await hold(1.6);
await click('#sv-flip-side [data-side="fb"]'); await hold(1.8);
await click('#sv-align-mode [data-mode="two"]');
await caption('A picture that stops is noticed');
await click(pageTab('camera'));
sim.streamFrozen = true; sim.cameraHung = true;
await page.waitForFunction(() => /stopped/.test(document.getElementById('sc-nopic-title').textContent), { timeout: 30000 });
await hold(2.0);
sim.streamFrozen = false; sim.cameraHung = false;
await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 30000 });
await hold(0.8);
await caption('Devices: camera status and firmware');
await click(pageTab('devices'));
await watch(1.0); await hold(1.8);
await click(pageTab('camera'));

// 8. The floating window on top of ncSender.
await caption('Floating camera window');
await click('#sc-tab-view');
await page.$eval('#sc-float', (e) => e.scrollIntoView({ block: 'center' }));
await click('#sc-float');
await watch(0.8);
await click('#sc-close');
await page.waitForSelector('#floating-panel', { timeout: 8000 });
const panel = await (await page.$('#floating-panel')).contentFrame();
await panel.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 10000 });
await watch(0.6);
await jog(150, 86, 5);
await jog(140, 80, 5);
await hold(2.0);

// All of it in about 70 seconds: every step a little quicker than it was recorded.
frames.forEach((f) => { f[1] *= 0.64; });
gif('demo.gif', 660, 6);

await browser.close();
await studio.close();
await host.close();
fs.rmSync(TMP, { recursive: true, force: true });

// ---- frames -> gif -------------------------------------------------------------
function gif(name, width, fps = 10) {
  const out = path.join(DOCS, name);
  const list = frames.map(([f, d]) => `file '${f}'\nduration ${d}`).join('\n') + `\nfile '${frames[frames.length - 1][0]}'\n`;
  fs.writeFileSync(path.join(TMP, 'list.txt'), list);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(TMP, 'list.txt'),
    '-vf', 'fps=' + fps + ',scale=' + width + ':-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    '-loop', '0', out]);
  console.log(name + ': ' + frames.length + ' frames, ' + frames.reduce((a, f) => a + f[1], 0).toFixed(1) + ' s, ' + (fs.statSync(out).size / 1e6).toFixed(2) + ' MB');
  frames.forEach(([f]) => fs.rmSync(f, { force: true }));
  frames.length = 0;
}
