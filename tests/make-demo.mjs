// Records the animations for the README from the real plugin (plugin/config.html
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
sim.settings = { camera: '127.0.0.1', offset: { x: 40, y: -20, z: -10, at: Date.now() } };
sim.state.mpos = { x: start.x, y: start.y, z: -10 };
sim.picture.red = gains.red; sim.picture.blue = gains.blue;      // a camera that was balanced before
host.restart();

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 760 });
await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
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

// 1. Jog the crosshair onto the mark with the jog buttons, in 10 mm steps.
await hold(1.2);
async function press(sel, times) {
  for (let i = 0; i < times; i++) {
    await click(sel);
    host.setFrame(await picture(sim.state.mpos.x, sim.state.mpos.y));
    await sleep(450); await snap(0.15);
  }
}
await click('#sc-tab-jog');
await click('#sc-jog-steps [data-step="10"]');
await press('#sc-jog-xp', 2);
await press('#sc-jog-yp', 2);
await hold(0.8);
await click('#sc-tab-view');

// 2. Zoom in to see it is exact, and back.
await pointAt('#sc-zoom');
for (const v of [1.5, 2, 2.5, 3, 3.5, 4]) await zoom(v);
await hold(1.2);
for (const v of [3, 2, 1]) await zoom(v);
await sleep(1300);                      // let the view settings save

// 3. Set X/Y zero there. The small window goes from the "How it works" loop to the live map.
await click('#sc-tab-zero');
await watch(1.5);
await click('#sc-motion-mode');
await watch(0.8);
await click('#sc-zero-cross');
await hold(1.4);
await click('#sc-confirm-yes');
await watch(2.2);                       // the rings at the camera in the motion window
await hold(1.0);

// 4. Measure the hole: three points on its rim.
await click('#sc-tab-measure');
for (const [x, y] of [[180, 95], [170, 105], [160, 95]]) {
  await jog(x, y, 9);
  await click('#sc-point-add');
  await watch(0.7);
}
await page.waitForFunction(() => { const b = document.getElementById("sc-zero-centre"); return b && !b.disabled; }, { timeout: 8000 });
await hold(4);

gif('demo.gif', 760, 8);            // the longest one: smaller and fewer frames a second keep it under about 2 MB

// ======== docs/demo-float.gif: the floating camera window ==============================
await click('#sc-tab-view');
await page.$eval('#sc-float', (e) => e.scrollIntoView({ block: 'center' }));
await hold(0.8);
await click('#sc-float');
await watch(1.2);
await click('#sc-close');
await page.waitForSelector('#floating-panel', { timeout: 8000 });
const panel = await (await page.$('#floating-panel')).contentFrame();
await panel.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 10000 });
await watch(1.0);
await jog(150, 86, 8);
await jog(140, 80, 8);
// The pointer is in the ncSender page; the buttons are inside the floating window.
async function clickInPanel(sel) {
  const at = await page.evaluate(() => { const r = document.getElementById('floating-panel').getBoundingClientRect(); return { x: r.left, y: r.top }; });
  const b = await panel.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.evaluate((x, y) => { const c = document.getElementById('demo-pointer'); c.style.left = x + 'px'; c.style.top = y + 'px'; }, at.x + b.x, at.y + b.y);
  for (let i = 0; i < 4; i++) { await sleep(100); await snap(0.1); }
  await panel.click(sel);
  await watch(1.6);
}
await clickInPanel('#b-size');
await clickInPanel('#b-size');
await clickInPanel('#b-size');
await hold(1.5);
await clickInPanel('#b-hide');
await page.waitForFunction(() => !document.getElementById('floating-panel'), { timeout: 8000 });
await hold(1.2);
gif('demo-float.gif', 760);

// ======== docs/demo-colour.gif: white balance from a sheet of white paper =================
gains = { red: 1000, blue: 1000 };       // a camera that was never balanced: a yellow picture
sim.picture.red = 1000; sim.picture.blue = 1000;
paperShown = true;
sim.capture = async (pic) => { gains = { red: pic.red, blue: pic.blue }; return picture(sim.state.mpos.x, sim.state.mpos.y); };
host.setFrame(await picture(sim.state.mpos.x, sim.state.mpos.y));
await page.evaluate(() => window.openPlugin());
await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 8000 });
await click('#sc-tab-colour');
await page.waitForFunction(() => !document.getElementById('sc-pic-white').disabled, { timeout: 8000 });
await page.$eval('#sc-pic-white', (e) => e.scrollIntoView({ block: 'start' }));
// While the balance runs, the video follows the camera's gains.
let follow = true;
const follower = (async () => { while (follow) { gains = { red: sim.picture.red, blue: sim.picture.blue }; host.setFrame(await picture(sim.state.mpos.x, sim.state.mpos.y)); await sleep(150); } })();
await watch(1.8);
await click('#sc-pic-white');
await page.waitForFunction(() => /White balance set/.test(document.getElementById('sc-msg').textContent), { timeout: 30000 }).catch(() => {});
const until = Date.now() + 2500;
while (Date.now() < until) { await sleep(60); await snap(0.11); }
follow = false; await follower;
await hold(2.5);
gif('demo-colour.gif', 760);

// ======== docs/demo-firmware.gif: new camera firmware over Wi-Fi ============================
paperShown = false;
sim.capture = null;
host.setFrame(await picture(sim.state.mpos.x, sim.state.mpos.y));
sim.firmware.version = '0.3'; sim.firmware.rebootMs = 3500;
sim.site.manifest = { firmwares: [{ id: 'cnc-cam', version: '0.4', builds: { 'ESP32-P4': { variants: [{ id: 'rev3', parts: [{ path: 'firmware/cnccam-0.4/ESP32-P4-rev3/app.bin', address: 65536 }] }] } } }] };
sim.site.files = { 'firmware/cnccam-0.4/ESP32-P4-rev3/app.bin': makeFirmware({ version: '0.4', size: 1350000 }) };
await page.evaluate(() => window.closePlugin());
await sleep(400);
await page.evaluate(() => window.openPlugin());
await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 8000 });
await click('#sc-tab-camera');
await page.waitForFunction(() => /runs firmware/.test(document.getElementById('sc-fw-now').textContent), { timeout: 8000 });
await page.$eval('#sc-fw-now', (e) => e.scrollIntoView({ block: 'center' }));
await watch(1.4);
await click('#sc-fw-check');
await page.waitForFunction(() => /is available/.test(document.getElementById('sc-fw-note').textContent), { timeout: 8000 });
await hold(1.6);
await click('#sc-fw-go');
await hold(2.2);
await click('#sc-confirm-yes');
const fwUntil = Date.now() + 30000;
while (Date.now() < fwUntil && !/now runs firmware/.test(await page.$eval('#sc-msg', (e) => e.textContent))) { await sleep(120); await snap(0.14); }
await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 15000 }).catch(() => {});
await watch(0.8);
await hold(3);
gif('demo-firmware.gif', 760);

await browser.close();
await studio.close();
await host.close();
fs.rmSync(TMP, { recursive: true, force: true });

// ======== docs/how-it-works.svg: the small window's looping scene as an animated picture =====
// Taken from plugin/config.html, so the README shows exactly what the plugin shows.
{
  const html = fs.readFileSync(path.join(HERE, '..', 'plugin', 'config.html'), 'utf8');
  const scene = /<svg class="sc-scene"[^>]*>([\s\S]*?)<\/svg>/.exec(html)[1];
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>')).split('\n')
    .filter((l) => /\.sc-scene |@keyframes sc-s-/.test(l) && !/\.sc-motion/.test(l))
    .map((l) => l.replace(/#sc-root /g, '').trim()).join('\n    ');
  fs.writeFileSync(path.join(DOCS, 'how-it-works.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260" class="sc-scene" role="img">
  <title>How it works: the tool touches a mark, the crosshair is jogged onto the mark, then onto a corner, and X0 Y0 is set there</title>
  <style>
    ${css}
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
  </style>
  <clipPath id="frame"><rect width="400" height="260" rx="10"/></clipPath>
  <g clip-path="url(#frame)">${scene}</g>
</svg>
`);
  console.log('docs/how-it-works.svg written');
}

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
