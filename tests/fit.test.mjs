// Every tab of the plugin window fits beside the picture without scrolling on
// usual monitors, and the motion window is put away rather than squeezed.
// Usage: node tests/fit.test.mjs      (needs Chrome and "npm install")
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const host = await startSim({ port: 8091, cameraPort: 82, cameraPagePort: 8093, frame: Buffer.alloc(10) });
// An address of its own: on 127.0.0.1 is the window test's camera, which counts its viewers.
host.sim.settings = { camera: '127.0.0.21', offset: { x: 15, y: 0 }, points: [{ x: 1, y: 2 }, { x: 5, y: 2 }, { x: 3, y: 6 }] };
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
// The divider between the picture and the settings.
function say(name, ok, extra) { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(extra))); }
const box = (sel) => page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
const kept = () => page.evaluate(() => [localStorage.getItem('sc-split-w'), localStorage.getItem('sc-split-h')]);
async function dragSplit(dx, dy) { const b = await box('#sc-split'); const x = b.x + b.w / 2, y = b.y + b.h / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 }); await page.mouse.move(x + dx, y + dy, { steps: 3 }); await page.mouse.up(); await sleep(250); }
await page.evaluate(() => { localStorage.removeItem('sc-split-w'); localStorage.removeItem('sc-split-h'); });
await page.setViewport({ width: 1920, height: 1080 }); await sleep(400);
{
  const side0 = (await box('#sc-root .sc-side')).w;
  await dragSplit(-200, 0);
  const side1 = (await box('#sc-root .sc-side')).w;
  say('divider, wide screen: dragging it left by 200 gives the settings 200 more, and the width is kept on this device', Math.abs(side1 - side0 - 200) <= 2 && (await kept())[0] === String(Math.round(side1)), [side0, side1, await kept()]);
  await dragSplit(5000, 0);
  const side2 = (await box('#sc-root .sc-side')).w;
  say('divider, wide screen: the settings never get narrower than 300', Math.abs(side2 - 300) <= 1 && (await kept())[0] === '300', [side2, await kept()]);
  await dragSplit(-5000, 0);
  const left3 = (await box('#sc-root .sc-left')).w;
  say('divider, wide screen: the picture never gets narrower than 320', Math.abs(left3 - 320) <= 2, left3);
  await page.$eval('#sc-split', (e) => e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))); await sleep(250);
  const side4 = (await box('#sc-root .sc-side')).w;
  say('divider: a double click goes back to the standard size and forgets the kept one', Math.abs(side4 - side0) <= 1 && (await kept())[0] === null, [side0, side4, await kept()]);
  // A picture higher than wide: the room beside it goes to the settings, up to half the window.
  // The window works the shape out from the picture itself: give it an 800 x 600 picture, turned a quarter.
  await page.evaluate(() => { const im = document.getElementById('sc-img'); Object.defineProperty(im, 'naturalWidth', { configurable: true, get: () => 800 }); Object.defineProperty(im, 'naturalHeight', { configurable: true, get: () => 600 }); });
  await page.click('#sc-tab-view'); await page.select('#sc-rotate', '90'); await sleep(500);
  const side5 = (await box('#sc-root .sc-side')).w, grid = (await box('#sc-root .sc-grid')).w, stage = await box('#sc-stage');
  say('upright picture on a wide screen: the settings take the room the picture cannot use, at most half the window', side5 > side0 + 50 && side5 <= grid * 0.5 + 1 && stage.w >= stage.h * 0.75 - 1, [side0, side5, grid, stage]);
  await page.select('#sc-rotate', '0'); await sleep(500);
  say('a wide picture again: the standard size is back', Math.abs((await box('#sc-root .sc-side')).w - side0) <= 1, (await box('#sc-root .sc-side')).w);
}
await page.setViewport({ width: 1080, height: 1500 }); await sleep(500);
{
  await page.select('#sc-rotate', '90'); await sleep(500);
  const st0 = await box('#sc-stage'), sp = await box('#sc-split');
  say('upright screen: the picture takes at most 45% of the height, and the divider lies across under it', st0.h <= 1500 * 0.45 + 1 && sp.w > sp.h * 10 && sp.y > st0.y + st0.h - 2, [st0, sp]);
  await dragSplit(0, -250);
  const st1 = await box('#sc-stage');
  say('upright screen: dragging the divider up by 250 makes the picture 250 lower, kept on this device', Math.abs(st0.h - st1.h - 250) <= 2 && (await kept())[1] === String(Math.round(st1.h)), [st0.h, st1.h, await kept()]);
  await dragSplit(0, 3000);
  const side = await box('#sc-root .sc-side'), st2 = await box('#sc-stage');
  say('upright screen: the settings always keep a strip', side.h >= 180 && st2.h <= 1500 * 0.75 + 1, [side.h, st2.h]);
  await dragSplit(0, -3000);
  say('upright screen: the picture never gets lower than 140', Math.abs((await box('#sc-stage')).h - 140) <= 1, (await box('#sc-stage')).h);
  await page.$eval('#sc-split', (e) => e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))); await sleep(250);
  say('upright screen: a double click goes back to the standard size', Math.abs((await box('#sc-stage')).h - st0.h) <= 1 && (await kept())[1] === null, [(await box('#sc-stage')).h, await kept()]);
  say('nothing scrolls sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '');
}
await browser.close();
console.log('\n' + (count - fails) + ' of ' + count + ' fit checks passed.');
process.exit(fails ? 1 : 0);
