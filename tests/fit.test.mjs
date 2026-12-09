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
// Close stays at the top right at every width, also when the top bar wraps into two or more rows
// (an upright screen): right edge of the bar, first row, level with the title, nothing under it.
for (const [w, h] of [[2560, 1440], [1920, 1080], [1280, 720], [1080, 1500], [820, 1180], [600, 900], [390, 800]]) {
  await page.setViewport({ width: w, height: h }); await sleep(400);
  const m = await page.evaluate(() => { const r = (e) => e.getBoundingClientRect(); const c = r(document.getElementById('sc-close')), hd = r(document.querySelector('#sc-root .sc-head')), t = r(document.querySelector('#sc-root .sc-title'));
    const kids = [...document.querySelectorAll('#sc-root .sc-headmain > *')].filter((e) => getComputedStyle(e).display !== 'none' && r(e).width).map(r);
    return { right: Math.round(hd.right - c.right) <= 20, top: Math.round(c.top - hd.top) <= 14, title: Math.abs((c.top + c.height / 2) - (t.top + t.height / 2)) <= 10, clear: !kids.some((k) => k.right > c.left + 1 && k.bottom > c.top && k.top < c.bottom), last: document.querySelector('#sc-root .sc-head').lastElementChild.id === 'sc-close', fits: document.documentElement.scrollWidth <= innerWidth }; });
  const ok = Object.values(m).every(Boolean);
  count++; if (!ok) fails++;
  console.log((ok ? 'ok   ' : 'FAIL ') + w + ' x ' + h + ': Close is at the top right of the top bar' + (ok ? '' : ' ' + JSON.stringify(m)));
}
await browser.close();
console.log('\n' + (count - fails) + ' of ' + count + ' fit checks passed.');
process.exit(fails ? 1 : 0);
