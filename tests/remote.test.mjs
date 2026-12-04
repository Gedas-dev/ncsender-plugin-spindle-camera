// A second computer (a laptop, a tablet) opens the camera window: it fetches the picture straight from the
// camera, so when it gets none the window has to say why, for that device.
// Usage: node tests/remote.test.mjs      (needs Chrome and "npm install")
import puppeteer from 'puppeteer-core';
import { startSim } from './sim-ncsender.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, count = 0;
const check = (ok, text, info) => { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + text + (ok || info === undefined ? '' : ': ' + JSON.stringify(info))); };
const host = await startSim({ port: 8112, cameraPort: 81, cameraPagePort: 80, cameraHost: '127.0.0.5', frame: Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64') });
const sim = host.sim;
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
async function open(camera) {
  sim.settings = { camera, offset: { x: 15, y: 0 } };
  host.restart();
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(host.url, { waitUntil: 'domcontentloaded' });
  return page;
}
const nopic = (page) => page.$eval('#sc-nopic-text', (e) => e.textContent);
async function waitFor(page, re, ms = 15000) { const t0 = Date.now(); let t = ''; while (Date.now() - t0 < ms) { t = await nopic(page); if (re.test(t)) return t; await sleep(300); } return t; }

{
  const page = await open('cnc-cam-nowhere.local');
  const t = await waitFor(page, /cannot find/);
  check(/cannot find "cnc-cam-nowhere\.local".*number address.*Find, then Use/.test(t), 'a name this computer cannot find: it says so and points to the number address (Find, then Use)', t);
  await page.close();
}
{
  const page = await open('127.0.0.9');
  const t = await waitFor(page, /cannot reach/);
  check(/cannot reach the camera at 127\.0\.0\.9.*same network as the camera/.test(t), 'a number address this computer cannot reach: it says it has to be on the camera\'s network', t);
  await page.close();
}
{
  sim.streamFull = true;
  const page = await open('127.0.0.5');
  const t = await waitFor(page, /as many viewers/);
  check(/already showing its picture to as many viewers as it can \(4\)/.test(t), 'a camera that already has 4 viewers: it says to close one elsewhere', t);
  sim.streamFull = false;
  const live = await page.waitForFunction(() => document.getElementById('sc-cam-text').textContent === 'Camera live', { timeout: 15000 }).then(() => true, () => false);
  check(live, 'when a viewer closes elsewhere, the picture comes up by itself');
  await page.close();
}
{
  const page = await open('127.0.0.5');
  const live = await page.waitForFunction(() => document.getElementById('sc-cam-text').textContent === 'Camera live', { timeout: 15000 }).then(() => true, () => false);
  check(live, 'a camera this computer reaches: the picture, and no warning');
  await page.close();
}
await browser.close(); await host.close();
console.log('\n' + (count - fails) + ' of ' + count + ' second-computer checks passed.');
process.exit(fails ? 1 : 0);
