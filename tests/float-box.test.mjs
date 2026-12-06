// The floating camera page in boxes of several sizes: found on a real ncSender, where the picture was cut off
// and the crosshair sat at its edge. In the usual 640 x 360 box the picture sits bottom-right at its chosen
// size; in any other box it fills the box. The crosshair is always on the middle of the picture.
// Usage: node tests/float-box.test.mjs      (needs Chrome and "npm install"; no ports)
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
let fails = 0, count = 0;
const check = (name, got, want) => { count++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '\n     got:  ' + JSON.stringify(got) + '\n     want: ' + JSON.stringify(want))); };
const ov = fs.readFileSync(new URL('../plugin/overlay.html', import.meta.url), 'utf8').replace("'__SERVER_PORT__'", "'8090'");
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const png = await (async () => { const p = await b.newPage(); await p.setViewport({ width: 800, height: 600 }); await p.setContent('<body style="margin:0;background:linear-gradient(90deg,#27f,#fb4)"><div style="position:absolute;left:390px;top:290px;width:20px;height:20px;border-radius:50%;background:#000"></div></body>'); const s = await p.screenshot({ type: 'png' }); await p.close(); return s; })();
for (const [w, h, rot] of [[640, 360, 0], [330, 350, 90], [300, 520, 90], [900, 300, 0], [640, 360, 90]]) {
  const p = await b.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); const sent = [];
  await p.setViewport({ width: w, height: h }); await p.setRequestInterception(true);
  p.on('request', (q) => { const u = q.url();
    if (u.endsWith('/overlay.html')) return q.respond({ status: 200, contentType: 'text/html', body: ov });
    if (u.includes('/request')) { sent.push(q.postData()); return q.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, windowOpen: false, cfg: { camera: 'cam.test/x.png', float: true, floatSize: 400, rotate: rot, zoom: 1, circle: 20, crosshair: 'both', color: 'green' } }) }); }
    if (u.includes('x.png')) return q.respond({ status: 200, contentType: 'image/png', body: png });
    q.respond({ status: 404, body: '' }); });
  await p.goto('http://ncs.test:8090/overlay.html'); await new Promise((r) => setTimeout(r, 1500));
  const m = await p.evaluate(() => { const c = document.getElementById('cam').getBoundingClientRect(), k = document.querySelector('#cross circle').getBoundingClientRect(), i = document.getElementById('img').getBoundingClientRect();
    return { cam: [c.left, c.top, c.width, c.height].map(Math.round), cross: [Math.round(k.left + k.width / 2), Math.round(k.top + k.height / 2)], img: [Math.round(i.left + i.width / 2), Math.round(i.top + i.height / 2)], view: [innerWidth, innerHeight] }; });
  const usual = w === 640 && h === 360;
  check(`${w} x ${h}, turned ${rot}: the picture ${usual ? 'sits bottom-right at its size' : 'fills the box'}`, m.cam, usual ? [240, 135, 400, 225] : [0, 0, w, h]);
  check(`${w} x ${h}, turned ${rot}: the crosshair is on the middle of the picture, and both can be seen`, [m.cross, m.cross[0] > 0 && m.cross[0] < w && m.cross[1] > 0 && m.cross[1] < h], [m.img, true]);
  check(`${w} x ${h}, turned ${rot}: the page tells the plugin its box, and has no errors`, [JSON.parse(sent[sent.length - 1]).boxW, JSON.parse(sent[sent.length - 1]).boxH, errs], [w, h, []]);
  await p.close();
}
await b.close();
console.log(`\n${count - fails} of ${count} floating-box checks passed.`);
process.exit(fails ? 1 : 0);
