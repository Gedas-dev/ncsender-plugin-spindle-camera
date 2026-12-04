// The Devices page at every screen size, and the README animation of an update from it.
// Usage: node tests/devices-shots.mjs     (needs Chrome and "npm install"; ports 8092, 80 and 81)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { startSim, makeFirmware } from './sim-ncsender.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'shots', 'devices'); fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const painter = await browser.newPage(); await painter.setViewport({ width: 1280, height: 720 });
await painter.setContent('<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#b98a54"/><circle cx="640" cy="360" r="15" fill="#2a1c0e"/></svg></body>');
const frame = await painter.screenshot({ type: 'jpeg', quality: 80 }); await painter.close();
const host = await startSim({ port: 8092, frame });
const sim = host.sim;
sim.settings = { camera: '127.0.0.1' }; host.restart();
const publish = (version) => { sim.site.manifest = { firmwares: [{ id: 'cnc-cam', kind: 'camera', version, builds: { 'ESP32-P4': { variants: [{ id: 'rev3', parts: [{ path: `firmware/cnccam-${version}/ESP32-P4-rev3/app.bin`, address: 65536 }] }] } } }] };
  sim.site.files = { [`firmware/cnccam-${version}/ESP32-P4-rev3/app.bin`]: makeFirmware({ version, size: 2000000 }) }; };
publish('0.4');
const problems = [];
const sizes = [[3840, 2160], [2560, 1440], [1920, 1080], [1366, 768], [1024, 600], [800, 480], [768, 1024], [1080, 1920], [844, 390], [390, 844], [360, 740]];
for (const [w, h] of sizes) {
  const page = await browser.newPage(); await page.setViewport({ width: w, height: h });
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(host.url); await page.waitForSelector('#sc-root');
  await page.waitForFunction(() => /runs firmware/.test(document.getElementById('sc-fw-now').textContent), { timeout: 10000 });
  await page.click('#sc-pages button[data-page="devices"]');
  await page.waitForFunction(() => /Update to/.test(document.getElementById('scd-go').textContent), { timeout: 10000 });
  const m = await page.evaluate(() => { const bad = []; document.querySelectorAll('#scd *').forEach((e) => { if (!e.offsetParent) return; const b = e.getBoundingClientRect(); if (b.right > innerWidth + 1 || b.left < -1) bad.push(e.id || e.className); });
    const r = document.getElementById('sc-root'); const go = document.getElementById('scd-go').getBoundingClientRect(); const close = document.getElementById('sc-close').getBoundingClientRect();
    return { bad: bad.slice(0, 4), sideways: r.scrollWidth > r.clientWidth + 1, reach: go.width > 0 && close.bottom <= innerHeight + 1 && close.width > 0 }; });
  if (m.bad.length || m.sideways || !m.reach || errors.length) problems.push(w + 'x' + h + ' ' + JSON.stringify(m) + ' ' + errors.join('|'));
  await page.screenshot({ path: path.join(OUT, `size-${w}x${h}.png`) });
  await page.close();
}
// The animation: open Devices, update, back on the new firmware.
const page = await browser.newPage(); await page.setViewport({ width: 1440, height: 900 });
await page.goto(host.url); await page.waitForSelector('#sc-root');
await page.waitForFunction(() => /runs firmware/.test(document.getElementById('sc-fw-now').textContent), { timeout: 10000 });
let n = 0; const hold = async (k, gap = 60) => { for (let i = 0; i < k; i++) { await page.screenshot({ path: path.join(OUT, 'f' + String(n++).padStart(3, '0') + '.png') }); await sleep(gap); } };
await hold(8);
await page.click('#sc-pages button[data-page="devices"]');
await page.waitForFunction(() => /Update to/.test(document.getElementById('scd-go').textContent), { timeout: 10000 }); await hold(14);
await page.click('#scd-go'); await sleep(200); await hold(16);
await page.click('#scd-yes');
for (let i = 0; i < 18; i++) await hold(1, 450);
await page.waitForFunction(() => /Done/.test(document.getElementById('scd-run').textContent), { timeout: 30000 }); await hold(22);
await browser.close(); await host.close();
try {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '8', '-i', path.join(OUT, 'f%03d.png'), '-vf', 'scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', path.join(OUT, 'devices.gif')]);
} catch (e) { problems.push('ffmpeg: ' + e.message); }
console.log(problems.length ? problems.join('\n') : 'all sizes clean; ' + n + ' frames');
process.exit(problems.length ? 1 : 0);
