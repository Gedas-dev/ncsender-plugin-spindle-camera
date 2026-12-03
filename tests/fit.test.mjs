// Every tab of the plugin window fits beside the picture without scrolling on
// usual monitors, and the motion window is put away rather than squeezed.
// Usage: node tests/fit.test.mjs      (needs Chrome and "npm install")
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const host = await startSim({ port: 8091, cameraPort: 82, frame: Buffer.alloc(10) });
host.sim.settings = { camera: '127.0.0.1', offset: { x: 15, y: 0 }, points: [{ x: 1, y: 2 }, { x: 5, y: 2 }, { x: 3, y: 6 }] };
host.restart();
const page = await browser.newPage();
await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
const TABS = ['view', 'colour', 'jog', 'zero', 'measure', 'setup', 'camera'];
let fails = 0, count = 0;
for (const [w, h] of [[2576, 1235], [2560, 1440], [1920, 1080], [1440, 900], [1366, 768], [1280, 720]]) {
  await page.setViewport({ width: w, height: h }); await sleep(500);
  for (const t of TABS) {
    await page.click('#sc-tab-' + t); await sleep(500);
    const r = await page.evaluate(() => {
      const p = document.querySelector('.sc-panes'), m = document.getElementById('sc-motion').getBoundingClientRect();
      const off = document.getElementById('sc-root').classList.contains('sc-nomap');
      const tabs = Array.from(document.querySelectorAll('.sc-tab')).map((e) => e.getBoundingClientRect());
      return { scroll: p.scrollHeight - p.clientHeight, map: off ? 0 : Math.round(m.height), tabsIn: tabs.every((b) => b.width > 20 && b.right <= p.getBoundingClientRect().right + 1) };
    });
    count++;
    const ok = r.scroll <= 1 && (r.map === 0 || r.map >= 140) && r.tabsIn;
    if (!ok) fails++;
    console.log((ok ? 'ok   ' : 'FAIL ') + w + ' x ' + h + ' ' + t + ': ' + (r.scroll <= 1 ? 'no scrolling' : 'scrolls ' + r.scroll + ' px') + ', motion window ' + (r.map ? r.map + ' px' : 'put away') + (r.tabsIn ? '' : ', a tab is cut off'));
  }
}
await browser.close();
console.log('\n' + (count - fails) + ' of ' + count + ' fit checks passed.');
process.exit(fails ? 1 : 0);
