// Records docs/demo.gif: the real plugin window (plugin/config.html) running
// against the simulated ncSender, with a simulated camera picture that moves
// when the simulated machine jogs.
// Usage: node tests/make-demo.mjs      (needs Chrome, ffmpeg and "npm install")
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'docs', 'demo.gif');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-demo-'));
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });

// ---- the simulated camera: a board seen from above, 8 px per mm ---------------
const S = 8;
const painter = await browser.newPage();
await painter.setViewport({ width: 1280, height: 720 });
const grain = Array.from({ length: 70 }, (_, i) => `<path d="M-900 ${i * 34 - 800} C -200 ${i * 34 - 818}, 700 ${i * 34 - 780}, 2200 ${i * 34 - 804}" fill="none"/>`).join('');
await painter.setContent(`<body style="margin:0;overflow:hidden"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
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
  </g>
  <text x="28" y="696" font-family="sans-serif" font-size="26" font-weight="600" fill="#2a1c0e" stroke="#ecd9b8" stroke-width="6" paint-order="stroke">Simulated camera</text>
</svg></body>`);
// The camera is over machine x,y. The mark is at 140,80.
async function picture(x, y) {
  await painter.evaluate((tx, ty) => document.getElementById('world').setAttribute('transform', 'translate(' + tx + ',' + ty + ')'), 640 + (140 - x) * S, 360 - (80 - y) * S);
  return painter.screenshot({ type: 'jpeg', quality: 82 });
}

const start = { x: 127, y: 73 };
const host = await startSim({ port: 8090, cameraPort: 81, frame: await picture(start.x, start.y) });
const sim = host.sim;
sim.settings = { camera: '127.0.0.1', offset: { x: 40, y: -20, z: -10, at: Date.now() } };
sim.state.mpos = { x: start.x, y: start.y, z: -10 };
host.restart();

const page = await browser.newPage();
await page.setViewport({ width: 1240, height: 750 });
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
async function pointAt(sel) {
  const p = await page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.evaluate((x, y) => { const c = document.getElementById('demo-pointer'); c.style.left = x + 'px'; c.style.top = y + 'px'; }, p.x, p.y);
  for (let i = 0; i < 4; i++) { await sleep(100); await snap(0.1); }
}
async function click(sel) {
  await pointAt(sel);
  await page.evaluate(() => { document.getElementById('demo-pointer').style.transform = 'scale(.6)'; });
  await sleep(90); await snap(0.12);
  await page.click(sel);
  await page.evaluate(() => { document.getElementById('demo-pointer').style.transform = ''; });
  await sleep(250); await snap(0.5);
}
// Jog the simulated machine in small steps; the picture follows.
async function jog(x, y, steps = 10) {
  const from = { ...sim.state.mpos };
  for (let i = 1; i <= steps; i++) {
    const k = (1 - Math.cos(Math.PI * i / steps)) / 2;
    const px = Math.round((from.x + (x - from.x) * k) * 1000) / 1000, py = Math.round((from.y + (y - from.y) * k) * 1000) / 1000;
    sim.state.mpos = { x: px, y: py, z: from.z };
    host.setFrame(await picture(px, py));
    await sleep(520);                   // the stream and the position readout catch up
    await snap(0.14);
  }
  await sleep(500);
}
async function zoom(v) {
  await page.$eval('#sc-zoom', (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  await sleep(120); await snap(0.14);
}

// 1. Jog the crosshair onto the mark.
await hold(1.2);
await jog(140, 80, 12);
await hold(0.8);

// 2. Zoom in to see it is exact, and back.
await pointAt('#sc-zoom');
for (const v of [1.5, 2, 2.5, 3, 3.5, 4]) await zoom(v);
await hold(1.2);
for (const v of [3, 2, 1]) await zoom(v);
await sleep(1300);                      // let the view settings save

// 3. Set X/Y zero there.
await click('#sc-tab-zero');
await click('#sc-zero-cross');
await hold(1.4);
await click('#sc-confirm-yes');
await page.waitForFunction(() => /zero is set/.test(document.getElementById('sc-msg').textContent), { timeout: 6000 });
await hold(2.0);

// 4. Measure the hole: three points on its rim.
await click('#sc-tab-measure');
for (const [x, y] of [[180, 95], [170, 105], [160, 95]]) {
  await jog(x, y, 9);
  await click('#sc-point-add');
}
await page.waitForFunction(() => { const b = document.getElementById("sc-zero-centre"); return b && !b.disabled; }, { timeout: 8000 });
await hold(4);

await browser.close();
await host.close();

// ---- frames -> gif -------------------------------------------------------------
const list = frames.map(([f, d]) => `file '${f}'\nduration ${d}`).join('\n') + `\nfile '${frames[frames.length - 1][0]}'\n`;
fs.writeFileSync(path.join(TMP, 'list.txt'), list);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(TMP, 'list.txt'),
  '-vf', 'fps=10,scale=930:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
  '-loop', '0', OUT]);
fs.rmSync(TMP, { recursive: true, force: true });
console.log(frames.length + ' frames, ' + frames.reduce((a, f) => a + f[1], 0).toFixed(1) + ' s -> ' + OUT + ' (' + (fs.statSync(OUT).size / 1e6).toFixed(2) + ' MB)');
