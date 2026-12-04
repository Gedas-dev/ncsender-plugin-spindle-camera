// The Vision page fits like the other pages: every Vision tab and every Trace
// step sits beside the picture without scrolling on usual monitors, the tabs
// stay in one row from 1440 px up, and phones and upright screens never
// scroll sideways or throw page errors.
// Usage: node tests/vision-fit.test.mjs      (needs Chrome and "npm install")
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
import { truthLens, bedScene, render, jpeg } from './vision-bed.mjs';
import * as acorn from 'acorn';
import fs from 'node:fs';
// The window's script is one long function: two functions of the same name in it means the
// later one silently replaces the earlier one (the Vision page once broke the Camera page's
// zero at a circle centre this way).
function sameNames() {
  const html = fs.readFileSync(new URL('../plugin/config.html', import.meta.url), 'utf8');
  const out = [];
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    const ast = acorn.parse(m[1], { ecmaVersion: 2020, sourceType: 'script' });
    const each = (n, f) => { for (const k in n) { const v = n[k]; if (Array.isArray(v)) v.forEach((x) => x && typeof x.type === 'string' && f(x)); else if (v && typeof v.type === 'string') f(v); } };
    const scope = (body) => {
      const seen = {};
      const visit = (n) => {
        if (n.type === 'FunctionDeclaration') { if (seen[n.id.name]) out.push(n.id.name); seen[n.id.name] = 1; scope(n.body.body); return; }
        if (/Function/.test(n.type)) { if (n.body.type === 'BlockStatement') scope(n.body.body); return; }
        if (n.type === 'VariableDeclaration' && n.kind === 'var') n.declarations.forEach((d) => { if (d.id.name && seen[d.id.name] === 1) out.push(d.id.name); });
        each(n, visit);
      };
      body.forEach(visit);
    };
    scope(ast.body);
  }
  return out;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lens = truthLens(), scene = bedScene(), m0 = { x: 150, y: 120, z: -30 };
const host = await startSim({ port: 8104, cameraPort: 81, cameraPagePort: 80, cameraHost: '127.0.0.3', frame: await jpeg(render(scene, lens, m0, { ss: 1 })) });
const sim = host.sim; sim.picture.firmware = { version: '0.5.0' }; sim.state.mpos = Object.assign({}, m0);
sim.capture = async () => jpeg(render(scene, lens, sim.state.mpos));
sim.settings = { camera: '127.0.0.3', offset: { x: 40, y: -20 }, lens: Object.assign({}, lens, { z0: -30, d0: null, tag: 12, rms: 0.004, max: 0.01, at: Date.now() }) };
host.restart();
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
await page.setViewport({ width: 1440, height: 900 });
await page.goto(host.url, { waitUntil: 'domcontentloaded' }); await sleep(2500);
await page.click('#sc-pages button[data-page="vision"]'); await sleep(500);
// Trace once so steps 2 and 3 have something in them.
await page.click('#sc-tab-trace'); await sleep(300);
await page.click('#sv-trace-go'); await sleep(6000);
await page.click('#sv-keep-big'); await sleep(300);
await page.click('#sv-trace-steps button[data-tstep="3"]'); await sleep(300);
await page.click('#sv-cut-show'); await sleep(800);
let fails = 0, count = 0;
const check = (ok, text) => { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + text); };
{ const d = sameNames(); check(d.length === 0, 'no two functions of the same name in the window script' + (d.length ? ': ' + d.join(', ') : '')); }
const sizes = [[2576, 1235, 'desk'], [2560, 1440, 'desk'], [1920, 1080, 'desk'], [1440, 900, 'desk'], [1366, 768, 'desk'], [1280, 720, 'desk'],
  [1080, 1920, 'upright'], [820, 1180, 'upright'], [390, 844, 'phone'], [360, 740, 'phone'], [844, 390, 'phone']];
for (const [w, h, kind] of sizes) {
  await page.setViewport({ width: w, height: h }); await sleep(500);
  for (const t of ['find', 'tags', 'trace', 'align', 'scale']) {
    const tabsShown = await page.evaluate(() => getComputedStyle(document.querySelector('.sc-vtabs')).display !== 'none');
    if (!tabsShown) {
      // Upright monitor: no tabs, every Vision section is shown at once.
      if (t !== 'find') continue;
      const shown = await page.evaluate(() => ['find', 'tags', 'trace', 'align', 'scale'].filter((n) => document.getElementById('sc-pane-' + n).getBoundingClientRect().height > 40).length);
      const heads = await page.evaluate(() => [...document.querySelectorAll('.sv-uphead')].filter((h) => h.offsetHeight > 0).length);
      check(heads === 5, w + ' x ' + h + ' upright: each Vision section has its name over it (' + heads + ' of 5)');
      check(shown === 5, w + ' x ' + h + ' upright: all five Vision sections shown without tabs (' + shown + ' of 5)');
      await page.screenshot({ path: '/tmp/vf-' + w + '.png' });
    } else { await page.$eval('#sc-tab-' + t, (e) => { e.scrollIntoView(); e.click(); }); await sleep(250); }
    for (const s of t === 'trace' ? [1, 2, 3] : [0]) {
      if (s) { await page.$eval('#sv-trace-steps button[data-tstep="' + s + '"]', (e) => e.click()); await sleep(250); }
      if (w === 390 && t === 'trace' && s === 3) await page.screenshot({ path: '/tmp/vf-390-trace3.png', fullPage: true });
      if (w === 390 && t === 'find') await page.screenshot({ path: '/tmp/vf-390-find.png', fullPage: true });
      const r = await page.evaluate(() => {
        const p = document.querySelector('.sc-panes'), tabs = [...document.querySelectorAll('.sc-vtabs .sc-tab')].map((e) => e.getBoundingClientRect());
        const btns = [...document.querySelectorAll('.sc-panes button')].filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect());
        return { scroll: p.scrollHeight - p.clientHeight, rows: new Set(tabs.map((b) => Math.round(b.top))).size,
          side: document.scrollingElement.scrollWidth > innerWidth + 1, btnOut: btns.filter((b) => b.right > innerWidth + 1 || b.width < 10).length };
      });
      const ok = !r.side && !r.btnOut && (kind !== 'desk' || (r.scroll <= 1 && (w < 1440 || r.rows === 1)));
      check(ok, w + ' x ' + h + ' ' + t + (s ? ' step ' + s : '') + ': ' + (r.scroll <= 1 ? 'no scrolling' : 'side panel scrolls ' + r.scroll + ' px') + ', tabs in ' + r.rows + ' row(s)' + (r.side ? ', SCROLLS SIDEWAYS' : '') + (r.btnOut ? ', ' + r.btnOut + ' button(s) cut off' : ''));
    }
  }
}
{
  // Anything the window marks hidden really is hidden (a display rule once beat it).
  await page.setViewport({ width: 1440, height: 900 }); await sleep(400);
  await page.$eval('#sc-tab-tags', (e) => e.click()); await sleep(300);
  const shown = await page.evaluate(() => [...document.querySelectorAll('.sc-vpane [hidden]')].filter((e) => e.getClientRects().length > 0).map((e) => e.id || e.className));
  check(shown.length === 0, 'nothing marked hidden in the Vision sections shows' + (shown.length ? ': ' + shown.join(', ') : ''));
}
{
  // Keep looking for tags with a camera that gives no snapshot: it keeps trying calmly, not on every refresh.
  let asked = 0;
  const real = sim.capture;
  sim.capture = async () => { asked++; return null; };
  await page.$eval('#sv-tag-keep', (e) => { if (!e.checked) e.click(); });
  await sleep(9000);
  await page.$eval('#sv-tag-keep', (e) => { if (e.checked) e.click(); });
  sim.capture = real;
  check(asked >= 2 && asked <= 7, 'Keep looking with a camera that gives no picture asks at most about every 1.5 s (' + asked + ' in 9 s)');
}
{
  // Camera and Vision tabs keep to their own page: switching back and forth leaves one pane shown on each.
  await page.setViewport({ width: 1440, height: 900 }); await sleep(300);
  const shownPanes = () => page.evaluate(() => [...document.querySelectorAll('.sc-pane')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height > 20).map((e) => e.id));
  await page.$eval('#sc-tab-align', (e) => e.click()); await sleep(200);
  await page.click('#sc-pages button[data-page="camera"]'); await sleep(300);
  await page.$eval('#sc-tab-zero', (e) => e.click()); await sleep(200);
  const cam = await shownPanes();
  await page.click('#sc-pages button[data-page="vision"]'); await sleep(300);
  const vis1 = await shownPanes();
  await page.$eval('#sc-tab-tags', (e) => e.click()); await sleep(200);
  await page.click('#sc-pages button[data-page="camera"]'); await sleep(300);
  const cam2 = await shownPanes();
  check(cam.join() === 'sc-pane-zero' && vis1.join() === 'sc-pane-align' && cam2.join() === 'sc-pane-zero', 'Camera and Vision pages each keep their own open tab when switching between them', [cam, vis1, cam2]);
}
check(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join('; ') : ''));
await browser.close(); await host.close();
console.log('\n' + (count - fails) + ' of ' + count + ' Vision fit checks passed.');
process.exit(fails ? 1 : 0);
