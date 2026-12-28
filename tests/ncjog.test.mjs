// The Jog tab uses ncSender's own jog buttons when ncSender offers them (nc-step-control and nc-jog-control),
// so jogging works exactly as in ncSender's jog panel; otherwise the window's own X/Y pad.
// Checked against a stand-in with the same parts and sizes as ncSender's (tests/nc-jog-standin.js).
// Usage: node tests/ncjog.test.mjs      (needs Chrome and "npm install")
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
const check = (ok, text, info) => { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + text + (ok || info === undefined ? '' : ': ' + JSON.stringify(info))); };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });

for (const nc of [true, false]) {
  const host = await startSim({ port: nc ? 8106 : 8107, cameraPort: nc ? 87 : 88, cameraPagePort: nc ? 8108 : 8109, frame: Buffer.alloc(10), ncJog: nc });
  host.sim.settings = { camera: '127.0.0.22', offset: { x: 15, y: 0 } };
  host.restart();
  const page = await browser.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(host.url, { waitUntil: 'domcontentloaded' }); await sleep(2000);
  await page.click('#sc-tab-jog'); await sleep(300);
  const seen = await page.evaluate(() => {
    const vis = (e) => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0;
    return { nc: vis(document.querySelector('nc-jog-control')), step: vis(document.querySelector('nc-step-control')), own: vis(document.getElementById('sc-jog-xp')) };
  });
  if (nc) {
    check(seen.nc && seen.step && !seen.own, 'ncSender offers its jog buttons: the Jog tab shows them, and not the window\'s own pad', seen);
    // The window's own styles leave ncSender's buttons as ncSender draws them.
    const look = await page.evaluate(() => {
      const cs = (sel) => getComputedStyle(document.querySelector(sel));
      return { feed: Math.round(document.querySelector('nc-step-control select').getBoundingClientRect().width), seg: Math.round(document.querySelector('nc-step-control .step-seg').getBoundingClientRect().height),
        xy: Math.round(document.querySelector('nc-jog-control .jog-xy').getBoundingClientRect().width), stepBg: cs('nc-step-control .step-seg__btn[aria-pressed="false"]').backgroundColor,
        jogBg: cs('nc-jog-control .jog-btn').backgroundColor, muted: getComputedStyle(document.body).getPropertyValue('--color-surface-muted').trim() };
    });
    check(look.feed === 80 && look.seg === 34 && look.xy === 180 && look.stepBg === 'rgba(0, 0, 0, 0)' && !/26, 188, 156|rgb\(26/.test(look.jogBg), 'ncSender\'s buttons keep ncSender\'s own look and sizes (the window\'s styles do not reach them)', look);
    // A tap and a hold go to ncSender's buttons; the window itself sends nothing.
    const n0 = host.sim.sent.length;
    const b = await page.$eval('nc-jog-control [data-nc="X+"]', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.move(b.x, b.y); await page.mouse.down(); await sleep(80); await page.mouse.up();
    await page.mouse.down(); await sleep(700); await page.mouse.up(); await sleep(400);
    const presses = await page.evaluate(() => window.ncJogPresses);
    check(JSON.stringify(presses) === JSON.stringify([{ button: 'X+', held: false }, { button: 'X+', held: true }]), 'a tap and a hold reach ncSender\'s own buttons', presses);
    // The arrow keys are ncSender's too: the window does not jog on its own.
    await page.keyboard.down('ArrowRight'); await sleep(600); await page.keyboard.up('ArrowRight'); await sleep(400);
    check(host.sim.sent.length === n0, 'the window sends no jog of its own, for buttons or arrow keys', host.sim.sent.slice(n0));
    for (const [w, h] of [[2576, 1235], [2560, 1440], [1920, 1080], [1440, 900], [1366, 768], [1280, 720], [1080, 1920], [390, 844]]) {
      await page.setViewport({ width: w, height: h }); await sleep(400);
      if (await page.$eval('#sc-tab-jog', (e) => e.offsetParent !== null)) { await page.click('#sc-tab-jog'); await sleep(200); }
      const r = await page.evaluate(() => {
        const p = document.querySelector('.sc-panes'), parts = [...document.querySelectorAll('nc-step-control button, nc-step-control select, nc-jog-control button')].map((e) => e.getBoundingClientRect());
        const box = document.getElementById('sc-pane-jog').getBoundingClientRect();
        return { scroll: p.scrollHeight - p.clientHeight, cut: parts.filter((x) => x.width < 10 || x.right > Math.min(innerWidth, box.right) + 1 || x.left < Math.max(0, box.left) - 1).length, side: document.scrollingElement.scrollWidth > innerWidth + 1 };
      });
      const desk = w >= 1280 && w > h;
      if (process.argv[2] && (w === 1280 || w === 1920 || w === 1080)) await page.screenshot({ path: process.argv[2] + '/ncjog-' + w + '.png' });
      check(!r.cut && !r.side && (!desk || r.scroll <= 1), w + ' x ' + h + ': ncSender\'s jog buttons fit, nothing cut off' + (desk ? ', no scrolling' : ''), r);
    }
  } else {
    check(!seen.nc && seen.own, 'an ncSender without them: the window\'s own X/Y pad, as before', seen);
  }
  check(errs.length === 0, (nc ? 'with' : 'without') + ' ncSender\'s jog buttons: no page errors', errs);
  await page.close(); await host.close();
}
await browser.close();
console.log('\n' + (count - fails) + ' of ' + count + ' jog-button checks passed.');
process.exit(fails ? 1 : 0);
