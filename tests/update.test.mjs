// "Update now" in the camera window, against a simulated ncSender: shown only when an update exists,
// refused while a job runs or is paused, a failure is told, and a success says to reopen the window.
// Usage: node tests/update.test.mjs      (needs Chrome and "npm install"; ncSender on port 8098)
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
const check = (name, got, want) => { count++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '\n     got:  ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want))); };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const host = await startSim({ port: 8098, cameraPort: 84, cameraPagePort: 8099, frame: Buffer.alloc(10) });
const errors = [];
async function openWindow() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(host.url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sc-root');
  await sleep(2200);
  return page;
}
const sim = host.sim;
let page = await openWindow();
check('no update: the banner stays hidden', [await page.$eval('#scu-upd', (e) => e.hidden), sim.updateChecks >= 1], [true, true]);
await page.close();

sim.pluginUpdate = { hasUpdate: true, currentVersion: '0.5.0', latestVersion: '0.6.0', releaseNotes: "## What's Changed\n\n### New Features\n- **Update**: update from this window.\n" };
page = await openWindow();
const txt = () => page.$eval('#scu-upd-text', (e) => e.textContent);
check('an update: the banner names both versions', [await page.$eval('#scu-upd', (e) => e.hidden), await txt()], [false, 'Version 0.6.0 of this plugin is ready. You have 0.5.0. Your settings are kept.']);
await page.click('#scu-upd-notes'); await sleep(150);
check('What\'s new lists the notes', await page.$$eval('#scu-upd-list > *', (l) => l.map((x) => x.tagName + ':' + x.textContent)), ['H5:New Features', 'LI:Update: update from this window.']);
check('nothing is updated just by opening the window', sim.updateCalls || 0, 0);
for (const job of ['running', 'paused']) {
  sim.job = job; await page.click('#scu-upd-go'); await sleep(400);
  check('a ' + job + ' job blocks the update', [await txt(), sim.updateCalls || 0], ['A job is running or paused. Update the plugin when the job has finished.', 0]);
}
sim.job = null; sim.updateFails = true; await page.click('#scu-upd-go'); await sleep(1800);
check('a failed update is told', [await txt(), sim.updateCalls], ['The update did not work: download failed. Try again, or update under Settings > Plugins.', 1]);
sim.updateFails = false; await page.click('#scu-upd-go'); await sleep(300);
check('while updating it says so', await txt(), 'Updating to 0.6.0…');
await sleep(1500);
check('done: reopen the window, button is Close', [await txt(), sim.updateCalls, await page.$eval('#scu-upd-go', (e) => e.textContent)], ['Updated to 0.6.0. Close this window and open it again to use the new version.', 2, 'Close']);
await page.screenshot({ path: 'tests/shots/update-done.png' });
check('no page errors', errors, []);
await browser.close(); host.stop && host.stop();
console.log(`\n${count - fails} of ${count} passed`);
process.exit(fails ? 1 : 0);
