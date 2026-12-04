// Every tab of the plugin window fits beside the picture without scrolling on
// usual monitors, and the motion window is put away rather than squeezed.
// Usage: node tests/fit.test.mjs      (needs Chrome and "npm install")
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const host = await startSim({ port: 8091, cameraPort: 82, cameraPagePort: 8093, frame: Buffer.alloc(10) });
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
      const tabs = Array.from(document.querySelectorAll('.sc-tabs:not(.sc-vtabs) .sc-tab')).map((e) => e.getBoundingClientRect());
      return { scroll: p.scrollHeight - p.clientHeight, map: off ? 0 : Math.round(m.height), tabsIn: tabs.every((b) => b.width > 20 && b.right <= p.getBoundingClientRect().right + 1), rows: new Set(tabs.map((b) => Math.round(b.top))).size };
    });
    count++;
    const ok = r.scroll <= 1 && (r.map === 0 || r.map >= 140) && r.tabsIn && (w < 1440 || r.rows === 1) && (w < 1920 || r.map > 0);
    if (!ok) fails++;
    console.log((ok ? 'ok   ' : 'FAIL ') + w + ' x ' + h + ' ' + t + ': ' + (r.scroll <= 1 ? 'no scrolling' : 'scrolls ' + r.scroll + ' px') + ', motion window ' + (r.map ? r.map + ' px' : 'put away') + (r.tabsIn ? '' : ', a tab is cut off') + ', tabs in ' + r.rows + (r.rows === 1 ? ' row' : ' rows'));
  }
}
// Back on a big screen after a small one: the motion window that was put away comes back.
await page.setViewport({ width: 1920, height: 1080 }); await sleep(500);
await page.click('#sc-tab-zero'); await sleep(600);
{
  const back = await page.evaluate(() => !document.getElementById('sc-root').classList.contains('sc-nomap') && document.getElementById('sc-motion').getBoundingClientRect().height >= 140);
  count++; if (!back) fails++;
  console.log((back ? 'ok   ' : 'FAIL ') + 'back on 1920 x 1080 after a small screen: the motion window is shown again');
}
await browser.close();
console.log('\n' + (count - fails) + ' of ' + count + ' fit checks passed.');
process.exit(fails ? 1 : 0);
