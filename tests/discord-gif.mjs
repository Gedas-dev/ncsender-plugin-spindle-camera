// The Discord and README animation for 0.5.0: no picture, the status line points to Find, the camera is
// found and used, then the arrow keys jog the machine (held, it keeps moving). From the real window against
// the simulated ncSender and a simulated network. Usage: node tests/discord-gif.mjs   (ports 8093, 80 and 81)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'shots', 'discord'); fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const painter = await browser.newPage(); await painter.setViewport({ width: 1280, height: 720 });
await painter.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#b98a54"/>
  <g stroke="#a47743" stroke-width="3">${Array.from({ length: 24 }, (_, i) => `<path d="M0 ${i * 31 + 8} C 320 ${i * 31 - 6}, 900 ${i * 31 + 22}, 1280 ${i * 31 + 4}" fill="none"/>`).join('')}</g>
  <rect x="150" y="110" width="330" height="210" fill="none" stroke="#3b2a18" stroke-width="4"/><circle cx="930" cy="470" r="70" fill="none" stroke="#3b2a18" stroke-width="4"/></svg></body>`);
const frame = await painter.screenshot({ type: 'jpeg', quality: 80 }); await painter.close();
const host = await startSim({ port: 8093, frame });
const sim = host.sim;
sim.settings = { camera: '192.168.50.99', offset: { x: 15, y: 0 } }; host.restart();
// Held jogs move the simulated machine until the jog cancel.
let held = null;
const watch = setInterval(() => {
  const last = sim.sent[sim.sent.length - 1];
  if (last && /jog while held/.test(last.shown || '')) { const m = /([XY])(-?)[\d.]+ F/.exec(last.line); held = { k: m[1].toLowerCase(), s: m[2] ? -1 : 1 }; sim.state.machineStatus = 'Jog'; }
  else if (last && last.line === '\x85') { held = null; sim.state.machineStatus = 'Idle'; }
  if (held) sim.state.mpos[held.k] = Math.round((sim.state.mpos[held.k] + held.s * 3.3) * 1000) / 1000;
}, 100);
const page = await browser.newPage(); await page.setViewport({ width: 1440, height: 860 });
await page.setRequestInterception(true);
page.on('request', (rq) => {
  const u = new URL(rq.url());
  if (u.hostname === '192.168.50.60') { u.hostname = '127.0.0.1'; return rq.continue({ url: u.href }); }
  if (/^192\.168\.50\./.test(u.hostname)) return rq.abort('connectionrefused');
  rq.continue();
});
await page.goto(host.url); await page.waitForSelector('#sc-root'); await sleep(5000);
let n = 0; const hold = async (k, gap = 70) => { for (let i = 0; i < k; i++) { await page.screenshot({ path: path.join(OUT, 'f' + String(n++).padStart(3, '0') + '.png') }); await sleep(gap); } };
await hold(12);
await page.click('#sc-sum'); await sleep(300); await hold(10);
await page.click('#sc-scan');
for (let i = 0; i < 12; i++) await hold(1, 250);
await page.waitForFunction(() => /Found/.test(document.getElementById('sc-scan-out').textContent), { timeout: 30000 }); await hold(10);
await page.click('#sc-found button[data-ip="192.168.50.60"]');
await page.waitForFunction(() => /Camera live/.test(document.getElementById('sc-cam-text').textContent), { timeout: 20000 }); await sleep(500); await hold(12);
await page.click('#sc-tab-jog'); await sleep(300);
await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
await hold(6);
for (const key of ['ArrowRight', 'ArrowUp']) { await page.keyboard.down(key); await hold(20, 60); await page.keyboard.up(key); await sleep(300); await hold(6); }
await hold(10);
clearInterval(watch);
await browser.close(); await host.close();
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '9', '-i', path.join(OUT, 'f%03d.png'), '-vf', 'scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', path.join(OUT, 'discord.gif')]);
console.log(n + ' frames, ' + fs.statSync(path.join(OUT, 'discord.gif')).size + ' bytes');
