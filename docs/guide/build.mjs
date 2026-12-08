// Builds docs/Spindle-Camera-Guide.pdf from docs/guide/guide.html. The numbers in the guide come from the code.
// Usage: node docs/guide/build.mjs      (needs Chrome and "npm install")
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (f) => fs.readFileSync(root + f, 'utf8');
const manifest = JSON.parse(read('plugin/manifest.json')), script = read('plugin/commands.js'), page = read('plugin/config.html');
const num = (name, src) => new RegExp('var ' + name + ' = ([\\d.]+)').exec(src || script)[1];
const list = (name) => JSON.parse(new RegExp(name + ' = (\\[[^\\]]*\\])').exec(page)[1]);
const orList = (a) => a.slice(0, -1).join(', ') + ' or ' + a[a.length - 1];
const steps = list('JOG_STEPS'), feeds = list('JOG_FEEDS');
const values = {
  VERSION: manifest.version, FIRMWARE: /#define CAM_FW_VERSION "([\d.]+)"/.exec(read('firmware/main/cam_update.h'))[1],
  NCS: manifest.platforms.v2, NCSPRO: manifest.platforms['pro-v2'], MAXMOVE: num('SC_MAX_MOVE_MM'), MAXSTEP: Math.max(...steps),
  STEPS: orList(steps), FEEDS: orList(feeds), REST: num('CAM_REST_S', page)
};
let html = read('docs/guide/guide.html');
for (const k of Object.keys(values)) html = html.split('__' + k + '__').join(String(values[k]));
if (/__[A-Z]+__/.test(html)) throw new Error('a value is missing: ' + /__[A-Z]+__/.exec(html)[0]);
const tmp = root + 'docs/guide/.guide.build.html';
fs.writeFileSync(tmp, html);
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const p = await browser.newPage();
await p.goto('file://' + tmp, { waitUntil: 'networkidle0' });
await p.pdf({ path: root + 'docs/Spindle-Camera-Guide.pdf', format: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>',
  footerTemplate: '<div style="font: 7.5pt sans-serif; color: #7a8698; width: 100%; text-align: center;">Spindle Camera for ncSender ' + values.VERSION + ' · page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
  margin: { top: '16mm', bottom: '16mm', left: '15mm', right: '15mm' } });
await browser.close(); fs.unlinkSync(tmp);
console.log('docs/Spindle-Camera-Guide.pdf', values);
