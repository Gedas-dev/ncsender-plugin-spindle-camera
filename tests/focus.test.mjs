// The Focus now button, against a simulated camera with autofocus (camera firmware 0.5).
// Usage: node tests/focus.test.mjs      (needs Chrome and "npm install"; ncSender on port 8114, camera on 127.0.0.7)
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
const check = (name, got, want) => { count++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '\n     got:  ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want))); };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const host = await startSim({ port: 8114, cameraHost: '127.0.0.7', frame: Buffer.alloc(10) });
const sim = host.sim, errors = [];
sim.settings = { camera: '127.0.0.7' }; host.restart();
async function open() {
  const page = await browser.newPage(); await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && /api\/focus/.test(m.text() + ' ' + ((m.location() || {}).url || ''))) errors.push(m.text()); });
  await page.goto(host.url, { waitUntil: 'domcontentloaded' }); await page.waitForSelector('#sc-root');
  await sleep(1500); await page.click('#sc-tab-colour'); await sleep(500);
  return page;
}
let page = await open();
const seen = () => page.$eval('#sc-focus', (e) => getComputedStyle(e).display !== 'none');
const now = async () => [await page.$eval('#sc-focus-go', (e) => e.textContent), await page.$eval('#sc-focus-go', (e) => e.disabled), (await page.$eval('#sc-focus-note', (e) => e.textContent)).slice(0, 40)];
const runs = () => sim.focus.calls.filter((c) => /run/.test(c)).length;
sim.focus.has = true;
check('a camera with firmware before 0.5 shows no Focus button and is not asked', [await seen(), sim.focus.calls.length, errors], [false, 0, []]);
await page.close(); sim.firmware.version = '0.5'; sim.focus.supported = false; page = await open();
check('a camera that says it cannot focus (the ESP32-P4 one) shows no Focus button', await seen(), false);
await page.close(); sim.focus.supported = true; sim.focus.calls = []; page = await open();
check('a camera with autofocus shows the button, and opening the window does not move the lens', [await seen(), await now(), runs()], [true, ['Focus now', false, 'The picture is in focus. The lens holds '], 0]);
await page.screenshot({ path: 'tests/shots/focus.png' });
// The lens keeps moving until this test stops it, so a busy computer cannot look too late.
sim.focus.runMs = 600000;
await page.click('#sc-focus-go'); await page.click('#sc-focus-go').catch(() => {});
await page.waitForFunction(() => document.getElementById('sc-focus-go').disabled, { timeout: 8000 }).catch(() => {}); await sleep(300);
check('one press starts one run, and the button waits while the lens moves', [await now(), runs()], [['Focusing…', true, 'The lens is moving. Keep the camera stil'], 1]);
clearTimeout(sim.focus.timer); sim.focus.runs++; sim.focus.state = 'focused'; sim.focus.runMs = 1200;
await page.waitForFunction(() => document.getElementById('sc-focus-go').textContent === 'Focus now', { timeout: 8000 });
check('when the lens has stopped it says the picture is in focus', [await now(), sim.focus.runs], [['Focus now', false, 'The picture is in focus. The lens holds '], 2]);
sim.focus.result = 'failed';
await page.click('#sc-focus-go'); await page.waitForFunction(() => /could not get a sharp/.test(document.getElementById('sc-focus-note').textContent), { timeout: 8000 });
check('a run that finds nothing sharp is told, and can be tried again', await now(), ['Focus now', false, 'The camera could not get a sharp picture']);
sim.focus.result = 'error';
await page.click('#sc-focus-go'); await page.waitForFunction(() => /does not answer/.test(document.getElementById('sc-focus-note').textContent), { timeout: 8000 });
check('a sensor whose focus does not answer is told', await now(), ['Focus now', false, 'The focus of the camera does not answer.']);
sim.focus.result = 'refuse';
await page.click('#sc-focus-go'); await sleep(500);
check('a camera that cannot start a run says so at once', await now(), ['Focus now', false, 'The focus of the camera does not answer.']);
sim.focus.result = 'never'; sim.focus.runMs = 100;
await page.click('#sc-focus-go'); await sleep(700);
await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 60000; });
await page.waitForFunction(() => /did not finish focusing/.test(document.getElementById('sc-focus-note').textContent), { timeout: 8000 });
check('a run that never ends is given up, and the button comes back', await now(), ['Focus now', false, 'The camera did not finish focusing in ti']);
check('nothing was sent to the machine', sim.sent.length, 0);
check('no page errors', errors, []);
await browser.close(); host.stop && host.stop(); host.close && await host.close();
console.log(`\n${count - fails} of ${count} focus checks passed.`);
process.exit(fails ? 1 : 0);
