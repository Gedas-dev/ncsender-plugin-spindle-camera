// "Find" in the camera window, and the status line in the top bar, against a simulated ncSender and
// a simulated network: two cameras, a router that answers with HTML, and silence everywhere else.
// Usage: node tests/find.test.mjs      (needs Chrome and "npm install"; ncSender on port 8096)
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
const check = (name, got, want) => { count++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '\n     got:  ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want))); };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const host = await startSim({ port: 8096, cameraPort: 83, cameraPagePort: 8097, frame: Buffer.alloc(10) });
host.sim.settings = { camera: '192.168.50.99' };     // nothing there: no picture
host.restart();
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 900 });
const asked = [];
await page.setRequestInterception(true);
page.on('request', (rq) => {
  const u = new URL(rq.url());
  if (/^192\.168\.50\./.test(u.hostname)) {
    asked.push(u.hostname + u.pathname);
    const n = +u.hostname.split('.').pop();
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (u.pathname === '/api/firmware' && (n === 60 || n === 61)) return rq.respond({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, firmware: n === 60 ? '0.4' : '0.3', project: 'cnc_cam', chip: 'ESP32-P4' }) });
    if (n === 1) return rq.respond({ status: 200, contentType: 'text/html', headers: cors, body: '<html>router</html>' });
    if (n === 2) return rq.respond({ status: 200, contentType: 'application/json', headers: cors, body: '{"firmware":"9","chip":"ESP32"}' });
    return rq.abort('connectionrefused');
  }
  rq.continue();
});
await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
await page.waitForFunction(() => /No picture|camera/i.test(document.getElementById('sc-sum-text').textContent), { timeout: 15000 });
await sleep(3000);
const txt = (id) => page.$eval('#' + id, (e) => e.textContent);
check('status line: no picture, and a click goes to the camera address', await txt('sc-sum-text'), 'No picture from the camera');
check('the picture says how to find the camera', await page.$eval('#sc-nopic-find', (e) => !e.hidden), true);
await page.click('#sc-sum'); await sleep(300);
check('the click opened the Camera tab with Find and the guide', [await page.$eval('#sc-tab-camera', (e) => e.getAttribute('aria-selected')), await page.$eval('#sc-find-box', (e) => !e.hidden), await page.$eval('#sc-guide', (e) => !e.hidden)], ['true', true, true]);
check('the network is guessed from the camera address', await page.$eval('#sc-net', (e) => e.value), '192.168.50');
await page.$eval('#sc-net', (e) => { e.value = '8.8.8'; }); await page.click('#sc-scan'); await sleep(200);
const own = (a) => /^192\.168\.50\.99\//.test(a);     // the window asking the camera it is set to, as always
check('only a home network is searched', [/home network/.test(await txt('sc-scan-out')), asked.filter((a) => !own(a)).length], [true, 0]);
const from = asked.length;
await page.$eval('#sc-net', (e) => { e.value = '192.168.50'; }); await page.click('#sc-scan');
await page.waitForFunction(() => /Found|No camera/.test(document.getElementById('sc-scan-out').textContent), { timeout: 30000 });
await sleep(300);
const scanned = asked.slice(from).filter((a) => !own(a));
check('every other address from .1 to .254 is asked once, for /api/firmware only', [scanned.length, new Set(scanned).size, scanned.every((a) => /\/api\/firmware$/.test(a))], [253, 253, true]);
check('the two cameras are listed, the router and the other board are not', await page.$$eval('#sc-found .sc-fd', (r) => r.map((x) => x.querySelector('small').textContent)), ['192.168.50.60', '192.168.50.61']);
await page.screenshot({ path: new URL('./shots/find.png', import.meta.url).pathname });
const sentBefore = host.sim.sent.length;
await page.click('#sc-found button[data-ip="192.168.50.60"]'); await sleep(1500);
check('Use puts the address in and saves it', [await page.$eval('#sc-camera', (e) => e.value), host.sim.settings.camera], ['192.168.50.60', '192.168.50.60']);
check('nothing was sent to the machine', host.sim.sent.length - sentBefore, 0);
await browser.close(); await host.close();
console.log('\n' + (count - fails) + ' of ' + count + ' find checks passed.');
process.exit(fails ? 1 : 0);
