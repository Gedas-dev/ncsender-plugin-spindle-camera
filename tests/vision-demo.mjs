// Records docs/vision.gif from the real window against a simulated ncSender and a simulated
// camera over a simulated bed (already calibrated): read the tags, find a hole, trace a plate,
// show the cut path round it and load it into ncSender.
// Usage: node tests/vision-demo.mjs      (needs Chrome, ffmpeg and "npm install")
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
import { SCV, truthLens, bedScene, render, jpeg } from './vision-bed.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCS = path.join(HERE, '..', 'docs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-vdemo-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const lens = truthLens(), scene = bedScene(), start = { x: 108, y: 95, z: -30 };
const host = await startSim({ port: 8105, cameraPort: 81, cameraPagePort: 80, cameraHost: '127.0.0.4', frame: await jpeg(render(scene, lens, start, { ss: 1 })) });
const sim = host.sim;
sim.picture.firmware = { version: '0.5.0' };
sim.state.mpos = Object.assign({}, start);
sim.capture = async () => jpeg(render(scene, lens, sim.state.mpos));
sim.settings = { camera: '127.0.0.4', offset: { x: 40, y: -20 }, lens: Object.assign({}, lens, { z0: -30, d0: null, tag: 12, rms: 0.004, max: 0.009, at: Date.now() }) };
host.restart();

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 760 });
await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root'); await sleep(2500);
await page.evaluate(() => {
  const c = document.createElement('div');
  c.id = 'demo-pointer';
  c.style.cssText = 'position:fixed;left:900px;top:420px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,255,255,.35);border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.6);z-index:99999;pointer-events:none;transition:left .35s ease,top .35s ease,transform .12s ease';
  document.body.appendChild(c);
});

let n = 0;
const frames = [];
async function snap(seconds = 0.12) { const f = path.join(TMP, 'f' + String(n++).padStart(4, '0') + '.png'); await page.screenshot({ path: f }); frames.push([f, seconds]); }
async function watch(seconds) { const end = Date.now() + seconds * 1000; while (Date.now() < end) { await sleep(80); await snap(0.12); } }
async function pointTo(x, y) { await page.evaluate((x, y) => { const c = document.getElementById('demo-pointer'); c.style.left = x + 'px'; c.style.top = y + 'px'; }, x, y); for (let i = 0; i < 4; i++) { await sleep(100); await snap(0.1); } }
async function press(x, y, act) {
  await pointTo(x, y);
  await page.evaluate(() => { document.getElementById('demo-pointer').style.transform = 'scale(.6)'; });
  await sleep(90); await snap(0.12);
  await act();
  await page.evaluate(() => { document.getElementById('demo-pointer').style.transform = ''; });
  await watch(0.4); await snap(0.4);
}
async function click(sel) {
  const p = await page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await press(p.x, p.y, () => page.click(sel));
}
async function clickPicture(P) {
  const m = sim.state.mpos, q = SCV.mmToPix(lens, P[0] - m.x, P[1] - m.y, 1);
  const r = await page.$eval('#sc-stage', (e) => { const b = e.getBoundingClientRect(), i = document.getElementById('sc-img'); return { l: b.left, t: b.top, W: b.width, H: b.height, nw: i.naturalWidth, nh: i.naturalHeight }; });
  const k = Math.min(r.W / r.nw, r.H / r.nh), x = r.l + r.W / 2 + (q[0] - r.nw / 2) * k, y = r.t + r.H / 2 + (q[1] - r.nh / 2) * k;
  await press(x, y, () => page.mouse.click(x, y));
}
async function jog(x, y, steps = 8) {
  const from = { ...sim.state.mpos };
  for (let i = 1; i <= steps; i++) {
    const k = (1 - Math.cos(Math.PI * i / steps)) / 2;
    sim.state.mpos = { x: from.x + (x - from.x) * k, y: from.y + (y - from.y) * k, z: from.z };
    host.setFrame(await jpeg(render(scene, lens, sim.state.mpos, { ss: 1 })));
    await sleep(450); await snap(0.14);
  }
}

await snap(0.8);
await click('#sc-pages button[data-page="vision"]');
// Tags
await click('#sc-tab-tags');
await click('#sv-tag-look');
await watch(1.2); await snap(1.4);
// Find a hole on the plate
await jog(150, 120);
await click('#sc-tab-find');
await click('#sv-tools button[data-tool="hole"]');
await clickPicture(scene.hole.at);
await watch(1.0); await snap(1.6);
// Trace it and cut round it
// The plate is larger than one picture: trace an area between two corners; the machine takes the pictures.
await click('#sc-tab-trace');
await click('#sv-area-mode button[data-area="area"]');
await jog(118, 100, 5); await click('#sv-corner1');
await jog(182, 140, 6); await click('#sv-corner2');
await snap(0.8);
await click('#sv-trace-go');
await click('#sc-confirm-yes');
// The machine stepping through the pictures, sped up.
const followed = setInterval(async () => { try { host.setFrame(await jpeg(render(scene, lens, sim.state.mpos, { ss: 1 }))); } catch (e) { /* next */ } }, 300);
const endBy = Date.now() + 240000;
while (!/Traced|stopped|could not/i.test(await page.$eval('#sc-msg', (e) => e.textContent)) && Date.now() < endBy) { await sleep(700); await snap(0.12); }
clearInterval(followed);
await watch(0.6); await snap(1.2);
await click('#sv-keep-big');
await snap(1.6);
await jog(152, 116, 6);
await click('#sv-trace-steps button[data-tstep="3"]');
await click('#sv-cut-show');
await snap(1.4);
await click('#sv-cut-load');
await click('#sc-confirm-yes');
await page.waitForFunction(() => /Loaded/.test(document.getElementById('sc-msg').textContent), { timeout: 8000 });
await watch(0.5); await snap(2.2);

const out = path.join(DOCS, 'vision.gif');
fs.writeFileSync(path.join(TMP, 'list.txt'), frames.map(([f, d]) => `file '${f}'\nduration ${d}`).join('\n') + `\nfile '${frames[frames.length - 1][0]}'\n`);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(TMP, 'list.txt'),
  '-vf', 'fps=6,scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', '-loop', '0', out]);
console.log('vision.gif: ' + frames.length + ' frames, ' + frames.reduce((a, f) => a + f[1], 0).toFixed(1) + ' s, ' + (fs.statSync(out).size / 1e6).toFixed(2) + ' MB, ' + (sim.loads || []).length + ' program(s) loaded');
fs.rmSync(TMP, { recursive: true, force: true });
await browser.close(); await host.close();
process.exit(0);
