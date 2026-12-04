// The Discord animation for 0.4.1: a press and hold on the jog pad (the machine moves until let go),
// then the Devices page. From the real window against the simulated ncSender.
// Usage: node tests/discord-gif.mjs   (needs Chrome, ffmpeg and "npm install"; ports 8093, 80 and 81)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { startSim, makeFirmware } from './sim-ncsender.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'shots', 'discord'); fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const painter = await browser.newPage(); await painter.setViewport({ width: 1280, height: 720 });
await painter.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#b98a54"/>
  <g stroke="#a47743" stroke-width="3">${Array.from({ length: 24 }, (_, i) => `<path d="M0 ${i * 31 + 8} C 320 ${i * 31 - 6}, 900 ${i * 31 + 22}, 1280 ${i * 31 + 4}" fill="none"/>`).join('')}</g>
  <rect x="150" y="110" width="330" height="210" fill="none" stroke="#3b2a18" stroke-width="4"/><circle cx="640" cy="360" r="15" fill="#2a1c0e"/><circle cx="930" cy="470" r="70" fill="none" stroke="#3b2a18" stroke-width="4"/></svg></body>`);
const frame = await painter.screenshot({ type: 'jpeg', quality: 80 }); await painter.close();
const host = await startSim({ port: 8093, frame });
const sim = host.sim;
sim.settings = { camera: '127.0.0.1' }; host.restart();
sim.site.manifest = { firmwares: [{ id: 'cnc-cam', kind: 'camera', version: '0.4', builds: { 'ESP32-P4': { variants: [{ id: 'rev3', parts: [{ path: 'firmware/cnccam-0.4/ESP32-P4-rev3/app.bin', address: 65536 }] }] } } }] };
sim.site.files = { 'firmware/cnccam-0.4/ESP32-P4-rev3/app.bin': makeFirmware({ version: '0.4', size: 2000000 }) };
// The simulated machine moves while a held jog runs, and stops at the jog cancel.
let held = null;
const watch = setInterval(() => {
  const last = sim.sent[sim.sent.length - 1];
  if (last && /jog while held/.test(last.shown || '')) { const m = /([XY])(-?)[\d.]+ F/.exec(last.line); held = { k: m[1].toLowerCase(), s: m[2] ? -1 : 1 }; sim.state.machineStatus = 'Jog'; }
  else if (last && last.line === '\x85') { held = null; sim.state.machineStatus = 'Idle'; }
  if (held) sim.state.mpos[held.k] = Math.round((sim.state.mpos[held.k] + held.s * 3.3) * 1000) / 1000;
}, 100);
const page = await browser.newPage(); await page.setViewport({ width: 1440, height: 860 });
await page.goto(host.url); await page.waitForSelector('#sc-root');
await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 10000 });
let n = 0; const hold = async (k, gap = 70) => { for (let i = 0; i < k; i++) { await page.screenshot({ path: path.join(OUT, 'f' + String(n++).padStart(3, '0') + '.png') }); await sleep(gap); } };
await page.click('#sc-tab-jog'); await sleep(300); await hold(8);
for (const id of ['sc-jog-xp', 'sc-jog-yp']) {
  const b = await page.$eval('#' + id, (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(b.x, b.y); await page.mouse.down();
  await hold(22, 60);
  await page.mouse.up(); await sleep(300); await hold(8);
}
await page.click('#sc-pages button[data-page="devices"]');
await page.waitForFunction(() => /Update to/.test(document.getElementById('scd-go').textContent), { timeout: 10000 }); await hold(12);
await page.click('#scd-go'); await sleep(200); await hold(10);
await page.click('#scd-yes');
for (let i = 0; i < 14; i++) await hold(1, 450);
await page.waitForFunction(() => /Done/.test(document.getElementById('scd-run').textContent), { timeout: 30000 }); await hold(16);
clearInterval(watch);
await browser.close(); await host.close();
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '9', '-i', path.join(OUT, 'f%03d.png'), '-vf', 'scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', path.join(OUT, 'discord.gif')]);
console.log(n + ' frames, ' + fs.statSync(path.join(OUT, 'discord.gif')).size + ' bytes');
