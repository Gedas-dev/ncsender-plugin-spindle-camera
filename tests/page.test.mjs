// Opens the plugin window (plugin/config.html) in headless Chrome against the
// simulated ncSender, clicks through every tab and button, and saves
// screenshots to tests/shots/ to be looked at.
// Usage: node tests/page.test.mjs      (needs Chrome and "npm install")
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import puppeteer from 'puppeteer-core';
import { startSim, makeFirmware, FIRMWARE_SITE } from './sim-ncsender.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';

let fails = 0, count = 0;
let LASTCHECK='';
function check(name, got, want) { LASTCHECK = name;
  count++;
  const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '\n     got:  ' + JSON.stringify(got) + '\n     want: ' + String(want instanceof RegExp ? want : JSON.stringify(want))));
  if (!ok) fails++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'] });

// A test picture for the fake camera: a board with a drilled mark at the centre.
const painter = await browser.newPage();
await painter.setViewport({ width: 1280, height: 720 });
await painter.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
  <rect width="1280" height="720" fill="#b98a54"/>
  <g stroke="#a47743" stroke-width="3">${Array.from({ length: 24 }, (_, i) => `<path d="M0 ${i * 31 + 8} C 320 ${i * 31 - 6}, 900 ${i * 31 + 22}, 1280 ${i * 31 + 4}" fill="none"/>`).join('')}</g>
  <rect x="150" y="110" width="330" height="210" fill="none" stroke="#3b2a18" stroke-width="4"/>
  <circle cx="640" cy="360" r="15" fill="#2a1c0e"/><circle cx="640" cy="360" r="5" fill="#0d0805"/>
  <circle cx="930" cy="470" r="70" fill="none" stroke="#3b2a18" stroke-width="4"/>
  <text x="40" y="690" font-family="sans-serif" font-size="30" fill="#3b2a18">TEST PICTURE (simulated camera)</text>
</svg></body>`);
const frame = await painter.screenshot({ type: 'jpeg', quality: 80 });
await painter.close();

const host = await startSim({ port: 8090, cameraPort: 81, frame });
const sim = host.sim;
sim.settings = { camera: '127.0.0.1' };          // the fake camera answers on 127.0.0.1:81/stream
host.restart();

const page = await browser.newPage();
await page.setViewport({ width: 1320, height: 900 });
// Controls live on seven tabs. A step that presses, types into or chooses in a control
// on a tab that is not open first opens that tab, the way a user would.
const openTabOf = (sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel), pane = el && el.closest('.sc-pane');
  if (!pane || pane.classList.contains('sc-on')) return false;
  const t = document.getElementById('sc-tab-' + pane.id.replace('sc-pane-', ''));
  if (!t || getComputedStyle(t).display === 'none') return false;
  t.click(); return true;
}, sel).catch(() => false);
for (const name of ['click', 'select', 'type', 'focus']) {
  const real = page[name].bind(page);
  page[name] = async (sel, ...rest) => { if (await openTabOf(sel)) await sleep(80); return real(sel, ...rest); };
}
const errors = [];
// Where a page error came from: the page keeps the file, line and stack of every uncaught error.
await page.evaluateOnNewDocument(() => { window.__errs = []; window.addEventListener('error', (ev) => { window.__errs.push([ev.message, ev.filename, ev.lineno, ev.colno, ev.error && ev.error.stack ? String(ev.error.stack).slice(0, 1200) : '']); }); });
page.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGEERR after', LASTCHECK, '|', e && e.stack); page.evaluate(() => JSON.stringify(window.__errs)).then((t) => console.log('PAGEERR where', t), () => {}); });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
// Every snapshot the window asks the camera for: the real camera accepts exactly ?source=0 and drops anything else.
const snapAsked = []; page.on('request', (q) => { if (q.url().includes('/api/capture_image')) snapAsked.push(new URL(q.url()).search); });

const text = (id) => page.$eval('#' + id, (e) => e.textContent.replace(/\s+/g, ' ').trim());
const disabled = (id) => page.$eval('#' + id, (e) => e.disabled);
const tab = async (name) => { await page.click('#sc-tab-' + name); await sleep(80); };
// A screenshot of the plugin window with a little of the page around it.
const shot = async (name) => {
  const b = await page.$eval('#dialog', (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const vp = page.viewport();
  const x = Math.max(0, b.x - 12), y = Math.max(0, b.y - 12);
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), captureBeyondViewport: true,
    clip: { x, y, width: Math.min(vp.width - x, b.w + 24), height: b.h + 24 } });
};
// (The element may not be there yet right after the window is opened again: wait for it too, do not trip over it.)
const waitText = (id, re, ms = 6000) => page.waitForFunction((id, src) => { const e = document.getElementById(id); return !!e && new RegExp(src).test(e.textContent); }, { timeout: ms }, id, re.source);
const moveTo = async (x, y, z) => { sim.state.mpos = { x, y, z: z === undefined ? sim.state.mpos.z : z }; await sleep(900); };
const cls = (id) => page.$eval('#' + id, (e) => e.className);
const anim = (sel, pseudo) => page.$eval(sel, (e, pseudo) => getComputedStyle(e, pseudo || null).animationName, pseudo);
// The rings show for less than a second, so the page itself writes down each one as it starts: a busy
// computer that looks later still sees them. ringsStart() begins a new list, rings() gives it.
const ringsStart = () => page.evaluate(() => {
  const w = window; if (w.__ringWatch) { w.__ringWatch.disconnect(); w.__litWatch.disconnect(); } w.__rings = {}; w.__lit = [];
  w.__ringWatch = new MutationObserver((list) => list.forEach((m) => { const e = m.target; if (e.classList.contains('sc-go')) w.__rings[e.id] = [e.className, getComputedStyle(e).animationName, e.closest('.sc-motion') !== null]; }));
  ['sc-ping', 'sc-ping2'].forEach((id) => w.__ringWatch.observe(document.getElementById(id), { attributes: true, attributeFilter: ['class'] }));
  // and which row of the points table was lit
  w.__litWatch = new MutationObserver(() => document.querySelectorAll('#sc-points tr.sc-new').forEach((r) => { const t = r.cells[0].textContent; if (!w.__lit.includes(t)) w.__lit.push(t); }));
  w.__litWatch.observe(document.getElementById('sc-points'), { childList: true, subtree: true });
});
const rings = () => page.evaluate(() => window.__rings);
const mapAt = (k) => page.$eval('#sc-map [data-k="' + k + '"]', (e) => [Number(e.getAttribute('data-x')), Number(e.getAttribute('data-y'))]).catch(() => null);
const shown = (sel) => page.$eval(sel, (e) => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0);
const confirmYes = async () => { await page.waitForSelector('#sc-confirm:not([hidden])'); await page.click('#sc-confirm-yes'); };

await page.goto(host.url, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');

// ---- View --------------------------------------------------------------------
await waitText('sc-cam-text', /Camera live/);
await waitText('sc-mach-text', /Idle/);
check('camera pill', await text('sc-cam-text'), 'Camera live');
check('machine pill', await text('sc-mach-text'), 'Idle');
check('position readout', await text('sc-pos'), 'X100.000Y100.000Z-30.000');
check('camera stream address', await page.$eval('#sc-img', (e) => e.src.replace(/\?again=\d+$/, '')), 'http://127.0.0.1:81/stream');   // asked for again: with a number behind it
check('snapshot link', await page.$eval('#sc-snap', (e) => e.href), 'http://127.0.0.1/api/capture_image?source=0');
check('picture is shown (no overlay)', await page.$eval('#sc-nopic', (e) => getComputedStyle(e).display), 'none');
check('crosshair is drawn', await page.$eval('#sc-cross', (e) => e.querySelectorAll('line').length + ',' + e.querySelectorAll('circle').length), '8,3');
// ---- Layout: full width, bars at the top and bottom ---------------------------------
const lay = await page.evaluate(() => {
  const r = (id) => document.getElementById(id).getBoundingClientRect();
  const root = r('sc-root'), foot = r('sc-foot'), stage = r('sc-stage'), map = document.querySelector('.sc-motion').getBoundingClientRect();
  return {
    wide: root.width >= 0.95 * window.innerWidth,
    fits: root.bottom <= window.innerHeight + 1,
    ncHeader: getComputedStyle(document.querySelector('.plugin-dialog-header')).display,
    footAtBottom: Math.abs(foot.bottom - root.bottom) < 2,
    inFoot: ['sc-point-add', 'sc-zero-cross', 'sc-snap', 'sc-confirm', 'sc-msg'].map((id) => document.getElementById(id).closest('#sc-foot') !== null),
    closeTop: [document.getElementById('sc-close').closest('.sc-head') !== null, document.querySelector('.sc-head').lastElementChild.id, Math.abs(r('sc-close').height - r('sc-zero-cross').height) <= 1 && getComputedStyle(document.getElementById('sc-close')).fontSize === getComputedStyle(document.getElementById('sc-zero-cross')).fontSize, r('sc-close').right > root.right - 40],
    mapCorner: (() => { const side = r('sc-root').right, foot = r('sc-foot').top; return side - map.right < 20 && foot - map.bottom < 20 && map.left > stage.right; })(),
    mapSmall: map.width < 0.4 * root.width && map.width * map.height < 0.35 * stage.width * stage.height,
    gap: [Math.round(root.left), Math.round(window.innerWidth - root.right), Math.round(root.top), Math.round(window.innerHeight - root.bottom)],
    strip: (() => { const ro = r('sc-ro'); return [ro.top >= stage.bottom, ro.height < 0.06 * root.height]; })(),
    pictureShare: Math.round(100 * stage.height / root.height)
  };
});
check('layout: full width, inside the screen, ncSender\'s own title off', [lay.wide, lay.fits, lay.ncHeader], [true, true, 'none']);
// ncSender gives every button in a plugin dialog its accent colour, takes the top margin off headings and holds the dialog to 85% of the height.
check('ncSender\'s dialog styles do not leak in', await page.evaluate(() => {
  const cs = (sel) => getComputedStyle(document.querySelector(sel));
  const root = document.getElementById('sc-root').getBoundingClientRect();
  return [cs('#sc-close').backgroundColor, cs('#sc-tab-zero').backgroundColor, cs('#sc-zero-cross').backgroundColor, cs('#sc-close').borderTopWidth, parseFloat(cs('#sc-pane-view h4:nth-of-type(2)').marginTop) > 8,
    cs('.plugin-dialog-container').maxHeight, cs('.plugin-dialog-container').borderTopLeftRadius, root.height > 0.9 * window.innerHeight];
}), ['rgb(26, 188, 156)', 'rgba(0, 0, 0, 0)', 'rgb(26, 188, 156)', '1px', true, 'none', '16px', true]);
check('layout: the action buttons are in a bar at the bottom; Close is at the top right, the same size as the other buttons, as in every plugin', [lay.footAtBottom, lay.inFoot, lay.closeTop], [true, [true, true, true, true, true], [true, 'sc-close', true, true]]);
check('layout: the motion window is small, in the bottom corner of the side column', [lay.mapCorner, lay.mapSmall], [true, true]);
check('layout: a gap all round, the same on every side', [lay.gap[0] === lay.gap[1], lay.gap[2] === lay.gap[3], lay.gap[0] === lay.gap[2], lay.gap[0] >= 8 && lay.gap[0] <= 34], [true, true, true, true]);
check('layout: the position is one line under the picture, and the picture gets the height', [lay.strip, lay.pictureShare >= 70], [[true, true], true]);
// ---- The motion window: "How it works" first, the live map on a button ----------------
const headAt = () => page.$eval('#sc-scene .sc-s-head', (e) => { const m = new DOMMatrixReadOnly(getComputedStyle(e).transform); return [Math.round(m.e), Math.round(m.f)]; });
check('motion window opens on the "How it works" scene', [await text('sc-motion-cap'), await shown('#sc-scene'), await shown('#sc-map'), await text('sc-motion-mode')], ['How it works', true, false, 'Live map']);
check('the scene runs on one loop: head, labels, rings', [await anim('#sc-scene .sc-s-head'), await anim('#sc-scene .sc-s-t1'), await anim('#sc-scene .sc-s-ring'), await page.$eval('#sc-scene .sc-s-head', (e) => getComputedStyle(e).animationDuration)], ['sc-s-head', 'sc-s-t1', 'sc-s-ring', '14s']);
const head0 = await headAt(); await sleep(2600); const head1 = await headAt();
check('the head in the scene moves', head0[0] !== head1[0] || head0[1] !== head1[1], true);
await page.click('#sc-map-follow');
await sleep(200);                       // let the frame that was being drawn finish
const head2 = await headAt(); await sleep(700); const head3 = await headAt();
check('the pause button stops the scene', [head2, await page.$eval('#sc-map-follow', (e) => [e.getAttribute('aria-pressed'), e.title])], [head3, ['false', 'Play']]);
await shot('0-how-it-works');
await page.click('#sc-map-follow');
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
check('with reduced motion the scene stands still on "X0 Y0 is set there"', [await anim('#sc-scene .sc-s-head'), await headAt(), await page.$eval('#sc-scene .sc-s-t4', (e) => getComputedStyle(e).opacity), await page.$eval('#sc-scene .sc-s-t1', (e) => getComputedStyle(e).opacity)], ['none', [204, 87], '1', '0']);
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
await page.click('#sc-motion-mode');
check('the button switches to the live map', [await text('sc-motion-cap'), await shown('#sc-scene'), await shown('#sc-map'), await text('sc-motion-mode'), await shown('#sc-map-zoom')], ['Motion, from above', false, true, 'How it works', true]);
await sleep(500);
check('motion window: only the camera before calibration', [await mapAt('cam'), await mapAt('tool'), await mapAt('zero')], [[100, 100], null, null]);
check('position panel before calibration', await text('sc-ro'), /Tool, work\s*X100\.000Y100\.000Z-30\.000\s*Camera offset\s*Not calibrated/);
await shot('1-view');

await page.select('#sc-crosshair', 'cross');
await page.select('#sc-color', 'red');
await page.select('#sc-rotate', '90');
await page.click('#sc-fliph');
await page.$eval('#sc-zoom', (e) => { e.value = '2.5'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(1200);
check('view settings are saved to ncSender', [sim.settings.crosshair, sim.settings.color, sim.settings.rotate, sim.settings.flipH, sim.settings.zoom], ['cross', 'red', 90, true, 2.5]);
// Turned a quarter, the picture is scaled to fit the stage the other way round, then zoomed 2.5 times.
const turned = await page.evaluate(() => { const st = document.getElementById('sc-stage'), m = /^rotate\(90deg\) scale\((-?[\d.]+), ?(-?[\d.]+)\)$/.exec(document.getElementById('sc-img').style.transform) || []; return { want: 2.5 * Math.min(st.clientHeight / st.clientWidth, st.clientWidth / st.clientHeight), sx: Number(m[1]), sy: Number(m[2]) }; });
check('picture is turned, mirrored and zoomed', [Math.abs(turned.sx + turned.want) < 0.001, Math.abs(turned.sy - turned.want) < 0.001], [true, true]);
check('cross only: no ring', await page.$eval('#sc-cross', (e) => e.querySelectorAll('line').length + ',' + e.querySelectorAll('circle').length), '8,1');
await shot('2-view-turned-zoomed');
await page.select('#sc-crosshair', 'both'); await page.select('#sc-color', 'green'); await page.select('#sc-rotate', '0'); await page.click('#sc-fliph');
await page.$eval('#sc-zoom', (e) => { e.value = '1'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(1200);

// ---- Zero, before calibration -------------------------------------------------
await tab('zero');
check('zero is off before calibration', [await disabled('sc-zero-cross'), await disabled('sc-move-tool'), await disabled('sc-move-cam')], [true, true, true]);
check('and says why', await text('sc-zero-why'), 'Calibrate the camera first, under Calibrate.');
await shot('3-zero-not-calibrated');

// ---- Setup: calibrate ---------------------------------------------------------
await tab('setup');
check('step 2 is off until step 1 is done', [await disabled('sc-cal-tool'), await disabled('sc-cal-cam')], [false, true]);
await shot('4-setup-start');
await page.click('#sc-cal-tool');
await waitText('sc-msg', /Tool position saved/);
check('tool mark shown', await text('sc-cal-info'), /Tool mark\s*X 100\.000\s+Y 100\.000/);
await page.click('#sc-cal-cam');
check('refuses when the machine has not moved', await text('sc-msg'), /has not moved/);
await moveTo(140, 80, -10);
await page.click('#sc-cal-cam');
await waitText('sc-msg', /Camera calibrated/);
check('offset shown', await text('sc-cal-info'), /Camera offset\s*X \+40\.000 mm\s+Y -20\.000 mm/);
await sleep(1200);
check('offset saved to ncSender', [sim.settings.offset.x, sim.settings.offset.y, sim.settings.offset.z, sim.settings.toolMark], [40, -20, -10, null]);
check('both steps ticked', await page.$$eval('#sc-pane-setup .sc-steps li', (l) => l.map((e) => e.className)), ['sc-done', 'sc-done']);
await shot('5-setup-calibrated');

// ---- Zero ---------------------------------------------------------------------
await tab('zero');
await page.waitForFunction(() => !document.getElementById('sc-zero-cross').disabled, { timeout: 6000 });
check('nothing was sent to the controller so far', sim.sent.length, 0);
await page.click('#sc-zero-cross');
await page.waitForSelector('#sc-confirm:not([hidden])');
check('while it asks, the action buttons step aside and Close stays', [await shown('#sc-zero-cross'), await shown('#sc-point-add'), await shown('#sc-close')], [false, false, true]);
check('zero asks first', await text('sc-confirm-text'), /Set work X0 Y0 at the point under the crosshair\? The machine does not move and Z is not changed\./);
await sleep(350);
await shot('6-zero-confirm');
await page.click('#sc-confirm-no');
check('cancel sends nothing', sim.sent.length, 0);
await page.click('#sc-zero-cross');
await ringsStart();
await confirmYes();
await waitText('sc-msg', /X\/Y zero is set at the crosshair point/);
check('one G10 line sent', sim.sent.map((s) => s.line), ['G10 L20 P0 X[0+40.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]']);
await page.waitForFunction(() => { const e = document.getElementById('sc-ro-cross'); return e && e.textContent === 'X0.000Y0.000'; }, { timeout: 4000 }).catch(() => {});   // the next position report
check('position panel: the crosshair point is now work 0, 0', [await text('sc-ro-cross'), await text('sc-ro-tool')], ['X0.000Y0.000', 'X40.000Y-20.000Z-10.000']);
check('motion window: tool, camera and the new zero', [await mapAt('tool'), await mapAt('cam'), await mapAt('zero')], [[140, 80], [100, 100], [100, 100]]);
check('motion: two rings open at the camera in the motion window', await rings(), { 'sc-ping': ['sc-ping sc-go', 'sc-ping', true], 'sc-ping2': ['sc-ping sc-second sc-go', 'sc-ping', true] });
await sleep(250);
check('the rings are where the camera is drawn', await page.evaluate(() => { const p = document.getElementById('sc-ping').getBoundingClientRect(), c = document.querySelector('#sc-map [data-k="cam"] circle').getBoundingClientRect(); return [Math.abs((p.left + p.right) / 2 - (c.left + c.right) / 2) < 3, Math.abs((p.top + p.bottom) / 2 - (c.top + c.bottom) / 2) < 3]; }), [true, true]);
await shot('6b-zero-set');
await sleep(2700);
check('motion: they are gone when the animation ends', [await cls('sc-ping'), await cls('sc-ping2'), await page.$eval('#sc-ping', (e) => getComputedStyle(e).opacity)], ['sc-ping', 'sc-ping sc-second', '0']);

await page.click('#sc-move-tool');
await page.waitForSelector('#sc-confirm:not([hidden])');
check('move says how far', await text('sc-confirm-text'), /The machine will move X -40\.000 mm and Y \+20\.000 mm\. Z does not move/);
await shot('7-move-confirm');
await page.click('#sc-confirm-yes');
await waitText('sc-msg', /Move sent/);
check('one jog sent', sim.sent[1].line, '$J=G91 G21 X-40.000 Y20.000 F1500');
await waitText('sc-pos', /X100\.000Y100\.000/);
check('tool is back over the mark', [sim.state.mpos.x, sim.state.mpos.y, sim.state.mpos.z], [100, 100, -10]);
await page.waitForFunction(() => document.querySelector('#sc-map [data-k="tool"]').getAttribute('data-x') === '100.000', { timeout: 4000 });
check('position panel: the tool is now at work 0, 0', await text('sc-ro-tool'), 'X0.000Y0.000Z-10.000');
check('motion window follows the move', [await mapAt('tool'), await mapAt('cam')], [[100, 100], [60, 120]]);
// The head glides to the new place: when it has arrived, the tool is drawn on the zero mark.
await sleep(900);
check('motion window: the tool is drawn on the zero mark', await page.evaluate(() => { const t = document.querySelector('#sc-map [data-k="tool"] circle'), z = document.querySelector('#sc-map [data-k="zero"] circle'); return [Math.abs(t.getAttribute('cx') - z.getAttribute('cx')) < 0.5, Math.abs(t.getAttribute('cy') - z.getAttribute('cy')) < 0.5]; }), [true, true]);
await sleep(1600);
await page.click('#sc-move-cam');
await confirmYes();
await waitText('sc-msg', /Move sent/);
check('camera is back over the mark', [sim.sent[2].line, sim.state.mpos.x, sim.state.mpos.y], ['$J=G91 G21 X40.000 Y-20.000 F1500', 140, 80]);

// ---- While the machine jogs ----------------------------------------------------
sim.state.machineStatus = 'Jog';
await page.waitForFunction(() => document.getElementById('sc-motion').classList.contains('sc-jog'), { timeout: 4000 });
check('motion: "Moving" is shown in the motion window while the machine jogs', [await page.$eval('#sc-moving', (e) => getComputedStyle(e).display), await text('sc-moving'), await page.$eval('#sc-moving', (e) => e.closest('.sc-motion') !== null)], ['flex', '\u203a\u203a\u203aMoving', true]);
// The camera picture is only the picture and the crosshair: nothing moves on it, also while the machine jogs.
check('the camera picture has nothing animated on it', await page.evaluate(() => {
  const st = document.getElementById('sc-stage');
  const quiet = (e) => { const c = getComputedStyle(e); return c.animationName === 'none' && c.transitionDuration.split(',').every((t) => parseFloat(t) === 0); };
  return [Array.from(st.children).filter((e) => e.id !== 'sc-vis' || getComputedStyle(e).display !== 'none').map((e) => e.id), [st].concat(Array.from(st.querySelectorAll('*'))).every(quiet), st.className];
}), [['sc-img', 'sc-cross', 'sc-nopic'], true, 'sc-stage']);
check('and the buttons are off while it moves', [await disabled('sc-zero-cross'), await disabled('sc-move-tool')], [true, true]);
await shot('7b-moving');
sim.state.machineStatus = 'Idle';
await page.waitForFunction(() => !document.getElementById('sc-motion').classList.contains('sc-jog'), { timeout: 4000 });
check('motion: "Moving" goes away when it stops', await page.$eval('#sc-moving', (e) => getComputedStyle(e).display), 'none');

// ---- Jog buttons ------------------------------------------------------------------
await page.click('#sc-tab-jog'); await sleep(80);
check('jog: step 1 mm and feed 2000 to start with, like ncSender', [await page.$eval('#sc-jog-steps [aria-pressed="true"]', (e) => e.textContent), await page.$eval('#sc-jog-feed', (e) => e.value), await text('sc-jog-mid')], ['1', '2000', '1 mm']);
check('jog: the four buttons are on while idle', [await disabled('sc-jog-xp'), await disabled('sc-jog-xm'), await disabled('sc-jog-yp'), await disabled('sc-jog-ym')], [false, false, false, false]);
{
  const n = sim.sent.length, x0 = sim.state.mpos.x, y0 = sim.state.mpos.y, z0 = sim.state.mpos.z;
  await page.click('#sc-jog-xp');
  await waitText('sc-msg', /Jog sent: X \+1 mm/);
  check('jog: X+ sends one jog line, X only', [sim.sent.length - n, sim.sent[n].line], [1, '$J=G91 G21 X1 F2000']);
  await waitText('sc-pos', new RegExp('X' + (x0 + 1).toFixed(3).replace('.', '\\.')));
  await page.click('#sc-jog-steps [data-step="10"]');
  await page.select('#sc-jog-feed', '500');
  check('jog: the chosen step is shown', [await page.$eval('#sc-jog-steps [aria-pressed="true"]', (e) => e.textContent), await text('sc-jog-mid')], ['10', '10 mm']);
  await page.click('#sc-jog-yp'); await waitText('sc-msg', /Jog sent: Y \+10 mm/);
  await sleep(150);
  await page.click('#sc-jog-ym'); await waitText('sc-msg', /Jog sent: Y -10 mm/);
  await page.click('#sc-jog-steps [data-step="1"]'); await page.select('#sc-jog-feed', '2000');
  await sleep(150);
  await page.click('#sc-jog-xm'); await waitText('sc-msg', /Jog sent: X -1 mm/);
  check('jog: the lines sent, with the chosen step and feed', sim.sent.slice(n).map((x) => x.line), ['$J=G91 G21 X1 F2000', '$J=G91 G21 Y10 F500', '$J=G91 G21 Y-10 F500', '$J=G91 G21 X-1 F2000']);
  await page.waitForFunction((x) => document.getElementById('sc-pos').textContent.indexOf('X' + x) === 0, { timeout: 4000 }, x0.toFixed(3));
  check('jog: back where it started, Z not touched', [sim.state.mpos.x, sim.state.mpos.y, sim.state.mpos.z], [x0, y0, z0]);
  await shot('7c-jog');
  // Press and hold: the machine keeps moving until the button is let go.
  {
    const box = await page.$eval('#sc-jog-xp', (e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const nh = sim.sent.length;
    await page.mouse.move(box.x, box.y); await page.mouse.down();
    await sleep(1600);
    check('jog held: one jog over the travel while held, kept going past the plugin\'s one-second check', sim.sent.slice(nh).map((x) => x.line), ['$J=G91 G21 X400.000 F2000']);
    check('jog held: the button shows it is held', await cls('sc-jog-xp'), /sc-held/);
    await page.mouse.up();
    await sleep(400);
    check('jog held: let go sends the jog cancel and nothing else', sim.sent.slice(nh).map((x) => x.line), ['$J=G91 G21 X400.000 F2000', '\x85']);
    check('jog held: the button is back to normal', /sc-held/.test(await cls('sc-jog-xp')), false);
    // A short press is still one step.
    const ns = sim.sent.length;
    await page.mouse.down(); await sleep(60); await page.mouse.up();
    await waitText('sc-msg', /Jog sent: X \+1 mm/);
    check('jog: a short press is one step, not a held jog', sim.sent.slice(ns).map((x) => x.line), ['$J=G91 G21 X1 F2000']);
    // Let go just after the hold began, while the hold request is slow on its way: the "let go" can reach the
    // plugin first. Found in the bug hunt: the long jog then started after the release and ran on for about a
    // second, until the plugin's own check stopped it. Now it never starts.
    {
      const nr = sim.sent.length;
      sim.hook = async (kind, req, res, body) => { let b = {}; try { b = JSON.parse(body || '{}'); } catch (e) {} if (kind === 'request' && b.action === 'joghold') await sleep(450); return false; };
      await page.mouse.down(); await sleep(340); await page.mouse.up();
      await sleep(2200);
      sim.hook = null;
      check('jog held: let go while the hold is still on its way, the machine does not move after the release', sim.sent.slice(nr).map((x) => x.line), ['\x85']);
    }
    // The window stops answering while held (its requests never arrive): the plugin cancels by itself.
    const nw = sim.sent.length;
    await page.mouse.down(); await sleep(700);
    sim.hook = async (kind, req, res, body) => { let b = {}; try { b = JSON.parse(body || '{}'); } catch (e) {} if (kind === 'request' && b.action === 'jogkeep') { res.destroy(); return true; } return false; };
    await sleep(1800);
    check('jog held: when "still held" stops arriving, the plugin cancels the jog within about a second', sim.sent.slice(nw).map((x) => x.line), ['$J=G91 G21 X400.000 F2000', '\x85']);
    sim.hook = null;
    await page.mouse.up(); await sleep(400);
    // Closing the window while held stops it too.
    const nc = sim.sent.length;
    await page.mouse.down(); await sleep(700);
    await page.evaluate(() => document.getElementById('sc-close').click());
    await sleep(500);
    check('jog held: closing the window while held cancels the jog', sim.sent.slice(nc).map((x) => x.line), ['$J=G91 G21 X400.000 F2000', '\x85']);
    await page.mouse.up();
    await page.evaluate(() => window.openPlugin()); await waitText('sc-cam-text', /Camera live/); await page.click('#sc-tab-jog'); await sleep(200);
    sim.state.mpos = { x: x0, y: y0, z: z0 };
    await sleep(900);
  }
  // The arrow keys, while the Jog tab is open.
  {
    await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
    let n0 = sim.sent.length;
    await page.keyboard.press('ArrowRight'); await sleep(500);
    check('keys: a tap on → is one step X+', sim.sent.slice(n0).map((x) => x.line), ['$J=G91 G21 X1 F2000']);
    n0 = sim.sent.length;
    await page.keyboard.down('Shift'); await page.keyboard.press('ArrowUp'); await page.keyboard.up('Shift'); await sleep(500);
    check('keys: Shift and ↑ is a 10 mm step Y+', sim.sent.slice(n0).map((x) => x.line), ['$J=G91 G21 Y10 F2000']);
    n0 = sim.sent.length;
    await page.keyboard.down('ArrowLeft'); await sleep(1400);
    check('keys: ← held keeps moving X−', sim.sent.slice(n0).map((x) => x.line), ['$J=G91 G21 X-400.000 F2000']);
    await page.keyboard.up('ArrowLeft'); await sleep(400);
    check('keys: let go of ← cancels the jog', sim.sent.slice(n0).map((x) => x.line), ['$J=G91 G21 X-400.000 F2000', '\x85']);
    n0 = sim.sent.length;
    await page.click('#sc-tab-view'); await sleep(200);
    await page.keyboard.press('ArrowDown'); await sleep(400);
    check('keys: on another tab the arrows do not move the machine', sim.sent.length - n0, 0);
    await page.click('#sc-tab-jog'); await sleep(200);
    await page.focus('#sc-jog-feed'); await page.keyboard.press('ArrowDown'); await sleep(400);
    check('keys: in a field the arrows change the field, not the machine', sim.sent.length - n0, 0);
    await page.select('#sc-jog-feed', '2000'); await sleep(200);
    sim.state.mpos = { x: x0, y: y0, z: z0 };
    await sleep(900);
  }
  sim.state.machineStatus = 'Jog';
  await sleep(600);
  check('jog: the buttons stay on while a jog still runs', await disabled('sc-jog-xp'), false);
  sim.state.machineStatus = 'Idle';
  sim.state.jobStatus = 'running'; sim.state.machineStatus = 'Run';
  await waitText('sc-jog-why', /job is running or paused/);
  check('jog: the buttons are off during a job', [await disabled('sc-jog-xp'), await disabled('sc-jog-xm'), await disabled('sc-jog-yp'), await disabled('sc-jog-ym')], [true, true, true, true]);
  const n2 = sim.sent.length;
  const r = await page.evaluate(() => fetch('/api/plugins/community.spindle-camera/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'jog', dir: 'x+', step: 1, feed: 2000 }) }).then((r) => r.json()));
  check('jog: a jog request that skips the buttons is refused during a job', [r.ok, sim.sent.length - n2], [false, 0]);
  sim.state.jobStatus = null; sim.state.machineStatus = 'Idle';
  await waitText('sc-mach-text', /^Idle$/);
  await page.click('#sc-tab-zero'); await sleep(80);
}

// ---- Zero while a job runs ----------------------------------------------------
sim.state.jobStatus = 'running'; sim.state.machineStatus = 'Run';
await waitText('sc-zero-why', /job is running or paused/);
check('all three buttons are off during a job', [await disabled('sc-zero-cross'), await disabled('sc-move-tool'), await disabled('sc-move-cam')], [true, true, true]);
check('machine pill shows the job', await text('sc-mach-text'), 'Run · job running');
await shot('8-zero-job-running');
const before = sim.sent.length;
const direct = await page.evaluate(() => fetch('/api/plugins/community.spindle-camera/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'move', target: 'tool' }) }).then((r) => r.json()));
check('a request that skips the buttons is refused too', [direct.ok, sim.sent.length - before], [false, 0]);
sim.state.jobStatus = null; sim.state.machineStatus = 'Idle';
await waitText('sc-mach-text', /^Idle$/);

// ---- Measure ------------------------------------------------------------------
await tab('measure');
check('no points yet', await text('sc-points'), '');
await moveTo(10, 0); await ringsStart(); await page.click('#sc-point-add'); await page.waitForSelector('#sc-points tr:nth-child(2)');
check('motion: one ring for a saved point, and its row is lit', [await rings(), await page.evaluate(() => window.__lit)], [{ 'sc-ping': ['sc-ping sc-go', 'sc-ping', true] }, ['P1']]);
await page.waitForFunction(() => document.querySelector('#sc-points tr:nth-child(2)').className === '', { timeout: 8000 }).catch(() => {});
check('motion: the row light ends', await page.$eval('#sc-points tr:nth-child(2)', (e) => e.className), '');
await page.$eval('#sc-points tr:nth-child(2)', (e) => { e.__mark = true; });
await sleep(900);
check('the table is not rebuilt while nothing changes', await page.$eval('#sc-points tr:nth-child(2)', (e) => e.__mark === true), true);
await moveTo(0, 10); await page.click('#sc-point-add'); await sleep(150);
check('two points: distance and angle', await text('sc-two'), /P1 to P2.*Distance\s*14\.142 mm.*X \/ Y\s*-10\.000 \/ \+10\.000 mm.*Angle from X\+\s*135\.00°.*Off square by\s*-45\.00°/);   // 135 is 45 short of 180
await moveTo(-10, 0); await page.click('#sc-point-add'); await sleep(150);
check('three points on a 20 mm circle about 0,0', await text('sc-three'), /Diameter\s*20\.000 mm.*Centre\s*X 0\.000\s+Y 0\.000/);
await sleep(1200);
check('points saved to ncSender', sim.settings.points, [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }]);
check('motion window: the three points and their circle', await page.evaluate(() => [document.querySelectorAll('#sc-map [data-k="point"]').length, document.querySelectorAll('#sc-map circle.sc-map-link').length]), [3, 1]);
const scale0 = await page.$eval('#sc-map text.sc-map-text[text-anchor="end"]', (e) => e.textContent);
await page.$eval('#sc-map-zoom', (e) => { e.value = '4'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(900);
const scale1 = await page.$eval('#sc-map text.sc-map-text[text-anchor="end"]', (e) => e.textContent);
check('motion window: Zoom makes the grid finer', [/^\d+ mm$/.test(scale0), parseInt(scale1, 10) < parseInt(scale0, 10)], [true, true]);
await page.click('#sc-map-follow');
check('motion window: the pause button holds the view', await page.$eval('#sc-map-follow', (e) => [e.getAttribute('aria-pressed'), e.title]), ['false', 'Follow the machine']);
await page.click('#sc-map-follow');
await page.$eval('#sc-map-zoom', (e) => { e.value = '1'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(700);
await shot('9-measure');
await page.waitForFunction(() => { const b = document.getElementById('sc-zero-centre'); return b && !b.disabled; }, { timeout: 6000 });
await page.click('#sc-zero-centre');
await confirmYes();
await waitText('sc-msg', /zero is set at the circle centre/);
check('motion: no ring at the camera when zero is set somewhere else', await cls('sc-ping'), 'sc-ping');
// Machine at -10,0; centre seen at 0,0; offset 40,-20: tool reads -10-0+40, 0-0-20.
check('zero at the circle centre', sim.sent[sim.sent.length - 1].line, 'G10 L20 P0 X[0+30.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]');
await sleep(1600);
await page.click('#sc-points [data-zero="0"]');
await confirmYes();
await waitText('sc-msg', /zero is set at point P1/);
check('zero at point P1', sim.sent[sim.sent.length - 1].line, 'G10 L20 P0 X[0+20.000/[25.4-24.4*#<_metric>]] Y[0-20.000/[25.4-24.4*#<_metric>]]');
await moveTo(5, 0); await page.click('#sc-point-add'); await sleep(150);
await moveTo(0, 0); await page.click('#sc-point-add'); await sleep(150);
check('three points in a line make no circle', await text('sc-three'), /in a line/);
check('and no button to zero at a centre', await page.$('#sc-zero-centre'), null);
await moveTo(100, 1); await page.click('#sc-point-add'); await sleep(150);
check('a nearly square edge shows how far off it is', await text('sc-two'), /P5 to P6.*Distance\s*100\.005 mm.*Angle from X\+\s*0\.57\u00b0.*Off square by\s*0\.57\u00b0/);
await page.click('#sc-points [data-del="5"]'); await sleep(150);
check('a point can be deleted', await page.$$eval('#sc-points tr', (r) => r.length - 1), 5);
await page.click('#sc-point-clear'); await sleep(150);
check('all points can be cleared', await text('sc-points'), '');

// ---- Not connected ------------------------------------------------------------
sim.state.connected = false;
await waitText('sc-mach-text', /not connected/);
check('no position when not connected', await text('sc-pos'), '');
check('cannot save a point when not connected', await disabled('sc-point-add'), true);
sim.state.connected = true;
await waitText('sc-mach-text', /^Idle$/);

// ---- Setup: clear, and a camera that does not answer ---------------------------
await tab('setup');
await page.click('#sc-cal-clear');
await confirmYes();
await sleep(1300);
check('calibration cleared in ncSender', [sim.settings.offset, sim.settings.toolMark], [null, null]);
await page.$eval('#sc-camera', (e) => { e.value = 'not a camera!'; });
await page.click('#sc-camera-save');
check('a bad address is refused', await text('sc-msg'), 'That camera address is not valid.');
await page.$eval('#sc-camera', (e) => { e.value = 'http://127.0.0.1:8999/stream'; });
await page.click('#sc-camera-save');
await waitText('sc-cam-text', /No picture/);
await waitText('sc-nopic-text', /No answer from http:\/\/127\.0\.0\.1:8999\/stream/);
check('says the camera does not answer', await text('sc-nopic-text'), /Check that the camera has power and is on the same network/);
await shot('10-setup-no-camera');
await page.$eval('#sc-camera', (e) => { e.value = 'http://127.0.0.1:81/stream'; });
await page.click('#sc-camera-save');
await waitText('sc-cam-text', /Camera live/);
check('a full stream address works, and has no snapshot link', await page.$eval('#sc-snap', (e) => e.style.display), 'none');

// ---- Reduced motion --------------------------------------------------------------
await tab('zero');
check('motion: a tab comes in with an animation', [await anim('#sc-pane-zero'), await anim('#sc-cam-dot', '::after')], ['sc-in', 'sc-ring']);
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
await tab('measure');
check('motion: none when the computer asks for reduced motion', [await anim('#sc-pane-measure'), await page.$eval('#sc-cam-dot', (e) => getComputedStyle(e, '::after').display), await page.$eval('#sc-map-follow', (e) => getComputedStyle(e).transitionDuration)], ['none', 'none', '0s']);
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);

// ---- Screen sizes and orientation ------------------------------------------------
const screenAt = async (w, h) => {
  await page.setViewport({ width: w, height: h });
  await sleep(400);
  return page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    const root = box('#sc-root'), left = box('.sc-left'), side = box('.sc-side'), stage = box('#sc-stage'), motion = box('#sc-motion');
    return {
      text: Math.round(parseFloat(getComputedStyle(document.getElementById('sc-root')).fontSize) * 10) / 10,
      tabs: side.left >= left.right - 2 ? 'right' : 'below',
      inScreen: root.right <= window.innerWidth + 1 && root.bottom <= window.innerHeight + 1 && document.documentElement.scrollHeight <= window.innerHeight + 2,
      noSideways: document.documentElement.scrollWidth <= window.innerWidth + 2,
      pictureBiggest: stage.width * stage.height > 2.5 * motion.width * motion.height,
      close: Math.round(box('#sc-zero-cross').height),
      full: (() => { const g = [root.left, window.innerWidth - root.right, root.top, window.innerHeight - root.bottom].map(Math.round); return g[0] === g[1] && g[2] === g[3] && g[0] === g[2] && g[0] >= 8 && g[0] <= 34; })(),   // the screen but for an even gap
      gap: Math.round(root.left),
      scrollsInside: document.getElementById('sc-root').scrollHeight > document.getElementById('sc-root').clientHeight + 2
    };
  });
};
const small = await screenAt(1280, 720), hd = await screenAt(1920, 1080), big = await screenAt(2560, 1440), wide = await screenAt(3440, 1440);
check('screen 1280 x 720: smallest text, tabs on the right, the screen with an even gap', [small.text, small.tabs, small.inScreen, small.full, small.pictureBiggest], [13, 'right', true, true, true]);
check('screen 1920 x 1080: 16 px text, the screen with an even gap', [Math.round(hd.text), hd.tabs, hd.inScreen, hd.full, hd.pictureBiggest], [16, 'right', true, true, true]);
check('screen 2560 x 1440: bigger text, buttons and gap', [big.text > hd.text + 3, big.close > hd.close + 5, big.gap > hd.gap, big.tabs, big.inScreen], [true, true, true, 'right', true]);
check('screen 3440 x 1440 (ultrawide): the screen with an even gap', [wide.tabs, wide.inScreen, wide.full, wide.noSideways, wide.pictureBiggest], ['right', true, true, true, true]);
const upright = await screenAt(1080, 1920);
await shot('14-upright-monitor');
check('monitor turned upright: the screen with an even gap, picture on top, tabs under it, no scrolling', [upright.tabs, upright.inScreen, upright.full, upright.scrollsInside, upright.pictureBiggest, Math.round(upright.text)], ['below', true, true, false, true, 17]);
const tablet = await screenAt(820, 1180);
check('tablet upright: tabs under the picture, no scrolling', [tablet.tabs, tablet.inScreen, tablet.noSideways], ['below', true, true]);
const lowWide = await screenAt(1024, 600);
check('small wide screen: tabs on the right, all in the screen', [lowWide.tabs, lowWide.inScreen, lowWide.text], ['right', true, 13]);
const phone = await screenAt(600, 780);
check('small screen: one column that scrolls inside the window, nothing cut off sideways', [phone.tabs, phone.full, phone.noSideways, phone.scrollsInside], ['below', true, true, true]);
check('small screen: the bottom bar stays in reach', await page.evaluate(() => { const f = document.getElementById('sc-foot').getBoundingClientRect(); const r = document.getElementById('sc-root').getBoundingClientRect(); return [Math.abs(f.bottom - r.bottom) < 2, getComputedStyle(document.getElementById('sc-foot')).position]; }), [true, 'sticky']);
// A touch screen gets bigger things to press.
await page.setViewport({ width: 1320, height: 900, hasTouch: true });
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
await sleep(600);
check('touch screen: buttons, tabs and fields are at least 44 px high', await page.evaluate(() => [matchMedia('(pointer: coarse)').matches].concat(['#sc-close', '#sc-zero-cross', '#sc-tab-zero', '#sc-crosshair'].map((s) => document.querySelector(s).getBoundingClientRect().height >= 44))), [true, true, true, true, true]);
await page.setViewport({ width: 1320, height: 900, hasTouch: false });
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('#sc-root');
await waitText('sc-cam-text', /Camera live/);
await waitText('sc-mach-text', /Idle/);
check('mouse screen: buttons keep their normal size', await page.evaluate(() => [matchMedia('(pointer: coarse)').matches, document.querySelector('#sc-zero-cross').getBoundingClientRect().height < 44]), [false, true]);

// ---- Light theme, and a narrow window -----------------------------------------
await tab('view');
await page.evaluate(() => { document.body.className = 'theme-light'; });
await shot('11-view-light');
await tab('setup'); await shot('12-setup-light');
await page.evaluate(() => { document.body.className = 'theme-dark'; });
await page.setViewport({ width: 700, height: 1250 });
await sleep(300);
check('upright: all four sections are shown together, without tabs', await page.evaluate(() => [getComputedStyle(document.querySelector('.sc-tabs')).display].concat(['view', 'zero', 'measure', 'setup'].map((n) => document.getElementById('sc-pane-' + n).getBoundingClientRect().height > 40))), ['none', true, true, true, true]);
await shot('13-narrow');
await page.setViewport({ width: 1320, height: 900 });

// ---- Closing the window -------------------------------------------------------
await sleep(600);
check('one video connection while open', sim.streams, 1);
await page.click('#sc-close');
await sleep(1200);
check('Close asks ncSender to close the window', await page.evaluate(() => [window.closedByPlugin, document.getElementById('sc-root')]), [1, null]);
const calls = sim.requests;
await sleep(1500);
check('polling stops after the window is closed', sim.requests - calls, 0);
check('the video connection is closed', sim.streams, 0);
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
check('opens again cleanly', await text('sc-mach-text'), 'Idle');
check('the motion window comes back as it was left: the live map', [await text('sc-motion-cap'), await shown('#sc-map')], ['Motion, from above', true]);

// ---- A camera that takes the connection but sends nothing (busy with another viewer) --------
const silent = http.createServer(() => {});          // never answers
await new Promise((r) => silent.listen(8998, '127.0.0.1', r));
await tab('setup');
await page.$eval('#sc-camera', (e) => { e.value = 'http://127.0.0.1:8998/stream'; });
await page.click('#sc-camera-save');
await sleep(1500);
check('a camera that does not answer yet: still "Connecting"', [await text('sc-nopic-title'), /busy with another viewer/.test(await text('sc-nopic-text'))], ['Connecting to the camera', false]);
await waitText('sc-nopic-text', /busy with another viewer/, 9000);
check('after 8 s it says the camera may be busy with another viewer', await text('sc-nopic-text'), /Still no picture from http:\/\/127\.0\.0\.1:8998\/stream\. The camera may be busy with another viewer/);
await page.$eval('#sc-camera', (e) => { e.value = '127.0.0.1'; });
await page.click('#sc-camera-save');
await waitText('sc-cam-text', /Camera live/);
silent.closeAllConnections(); silent.close();
await sleep(1300);

// ---- Colour and brightness: settings kept in the camera (camera firmware 0.2) ---------------
// What the simulated camera sees of a sheet of white paper: yellow-green until the red and
// blue gains make up for it. It is white when red = 1.29 and blue = 1.905.
const paper = await browser.newPage();
await paper.setViewport({ width: 320, height: 180 });
await page.bringToFront();              // the plugin window stays the tab in front
let paperLight = 170;
sim.capture = async (pic) => {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))), k = paperLight * pic.exposure / 80;
  await paper.setContent('<body style="margin:0;background:rgb(' + c(k * 0.62 * pic.red / 1000) + ',' + c(k * 0.80) + ',' + c(k * 0.42 * pic.blue / 1000) + ')"></body>');
  return paper.screenshot({ type: 'jpeg', quality: 90 });
};
const slide = (id, v) => page.$eval('#' + id, (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
const sentBeforeColour = sim.sent.length;
await tab('view');
await page.waitForFunction(() => !document.getElementById('sc-pic-white').disabled, { timeout: 6000 });
check('colour settings are read from the camera', [await text('sc-pic-red-text'), await text('sc-pic-blue-text'), await text('sc-pic-exposure-text'), await text('sc-pic-brightness-text'), await text('sc-pic-note')], ['1.00×', '1.00×', '80', '0', '']);
await page.click('#sc-pic-white');
await waitText('sc-msg', /White balance set/, 20000);
check('white paper: the red and blue gains make the paper white', [Math.abs(sim.picture.red - 1290) <= 45, Math.abs(sim.picture.blue - 1905) <= 65, sim.picture.red, sim.picture.blue].slice(0, 2), [true, true]);
check('and the camera stores them', [sim.picture.saved && sim.picture.saved.red === sim.picture.red, sim.picture.saved && sim.picture.saved.blue === sim.picture.blue, await text('sc-msg')], [true, true, 'White balance set: red ' + (sim.picture.red / 1000).toFixed(2) + '×, blue ' + (sim.picture.blue / 1000).toFixed(2) + '×.']);
check('the sliders show the new gains', [await page.$eval('#sc-pic-red', (e) => e.value), await page.$eval('#sc-pic-blue', (e) => e.value)], [String(sim.picture.red), String(sim.picture.blue)]);
await page.$eval('#sc-pic-white', (e) => e.scrollIntoView({ block: 'center' }));
await shot('19-colour-settings');
await slide('sc-pic-exposure', 120);
await slide('sc-pic-brightness', -15);
await sleep(700);
check('sliders: the camera follows and stores the value when the slider is let go', [sim.picture.exposure, sim.picture.brightness, sim.picture.saved.exposure, sim.picture.saved.brightness, sim.picture.calls.some((q) => /exposure=120/.test(q) && /save=1/.test(q))], [120, -15, 120, -15, true]);
// Paper too bright to read: nothing is changed.
const gainsBefore = [sim.picture.red, sim.picture.blue];
paperLight = 600;
await sleep(9200);                       // let the earlier "set" message go
await page.click('#sc-pic-white');
await waitText('sc-msg', /too bright/, 8000);
check('white paper too bright: says so and leaves the gains alone', [await text('sc-msg'), sim.picture.red, sim.picture.blue], ['The paper is too bright to read its colour. Lower Exposure and try again.', gainsBefore[0], gainsBefore[1]]);
paperLight = 30;
await page.click('#sc-pic-white');
await waitText('sc-msg', /too dark/, 8000);
check('picture too dark: says so and leaves the gains alone', [await text('sc-msg'), sim.picture.red, sim.picture.blue], ['The picture is too dark to read the colour of the paper. Raise Exposure and try again.', gainsBefore[0], gainsBefore[1]]);
paperLight = 170;
await page.click('#sc-pic-reset');
await waitText('sc-msg', /back to its own picture/);
check('back to the camera\'s own picture', [sim.picture.red, sim.picture.blue, sim.picture.exposure, sim.picture.brightness, sim.picture.saved], [1000, 1000, 80, 0, { red: 1000, blue: 1000, brightness: 0, exposure: 80 }]);
check('none of this sends anything to the machine', sim.sent.length, sentBeforeColour);

// ---- Bug hunt: answers a camera should never give, late answers, a camera that goes quiet ------
const reopenView = async () => {
  await page.evaluate(() => window.closePlugin()); await sleep(300);
  await page.evaluate(() => window.openPlugin()); await waitText('sc-cam-text', /Camera live/); await tab('view');
};
const answers = (body, code = 200) => async (url, res, cors) => {
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(typeof body === 'string' ? body : JSON.stringify(body)); return true;
};
const good = { ok: true, firmware: '0.2', red: 1000, blue: 1000, brightness: 0, exposure: 80, saved: null };
const picState = async () => [await disabled('sc-pic-white'), await disabled('sc-pic-red'), await disabled('sc-pic-exposure'), await disabled('sc-pic-reset'),
  await text('sc-pic-red-text') + await text('sc-pic-blue-text') + await text('sc-pic-exposure-text') + await text('sc-pic-brightness-text'), await text('sc-pic-note')];
// When the first picture arrives the window asks the camera once more, so the note can go from the answer
// back to "Asking" for a moment. This waits until the question is answered and the note stays the same.
const settled = async (read, note) => {
  let last = '', same = 0; const end = Date.now() + 15000;
  for (;;) {
    const st = await read(), k = JSON.stringify(st);
    same = k === last && !/^Asking/.test(st[note]) ? same + 1 : 0; last = k;
    if (same >= 5 || Date.now() > end) return st;
    await sleep(100);
  }
};
const picSettled = () => settled(picState, 5);
const notUnderstood = 'The camera gave an answer about its colour settings that this plugin does not understand. Update the camera with the camera flasher.';
for (const [name, body] of [
  ['blue is missing', { ok: true, red: 1000, exposure: 80, brightness: 0 }],
  ['a number is text', Object.assign({}, good, { exposure: '80' })],
  ['a gain far outside what the camera can do', Object.assign({}, good, { red: 1e9 })],
  ['a number below the camera\'s lowest', Object.assign({}, good, { exposure: 0 })],
  ['a number with a fraction', Object.assign({}, good, { brightness: 0.5 })],
  ['nothing where a number belongs', Object.assign({}, good, { blue: null })],
  ['"ok" is not true', Object.assign({}, good, { ok: 'yes' })],
  ['a list', [1, 2, 3]], ['only the word null', 'null'], ['an empty answer', ''], ['a web page', '<html><body>Please sign in</body></html>']
]) {
  sim.pictureHook = answers(body);
  await reopenView();
  await waitText('sc-pic-note', /not understand|no colour settings|did not answer/);
  check('bug hunt, camera answer with ' + name + ': the controls stay off and no number is shown', await picSettled(), [true, true, true, true, '', notUnderstood]);
}
sim.pictureHook = answers({ error: 'broken' }, 500);
await reopenView();
await waitText('sc-pic-note', /not understand|no colour settings|did not answer/);
check('bug hunt, camera answers with an error code: the controls stay off', (await picSettled()).slice(0, 5), [true, true, true, true, '']);

// A camera that takes the question and never answers: first "asking", then, after 6 s, "did not answer". Never "update the firmware".
const held = [];
sim.pictureHook = async (url, res) => { held.push(res); return true; };
await reopenView();
await sleep(900);
check('bug hunt, slow camera: while waiting the note says it is asking', await picState(), [true, true, true, true, '', 'Asking the camera for its colour settings …']);
await waitText('sc-pic-note', /did not answer/, 8000);
check('bug hunt, slow camera: after 6 s it says the camera did not answer', await picState(), [true, true, true, true, '', 'The camera did not answer about its colour settings. Close this window and open it again to ask once more.']);
held.splice(0).forEach((res) => res.destroy());

// A browser that says "loaded" for every video frame must not ask the camera again and again.
let asked = 0;
sim.pictureHook = async () => { asked++; return false; };
sim.picture.firmware = false;
await reopenView();
await waitText('sc-pic-note', /firmware 0\.2/);
const askedOnce = asked;
for (let i = 0; i < 25; i++) { await page.$eval('#sc-img', (e) => e.dispatchEvent(new Event('load'))); await sleep(100); }
check('bug hunt, "loaded" for every video frame: the camera is not asked again on every frame', [askedOnce <= 2, asked - askedOnce], [true, 0]);
sim.picture.firmware = true;

// An older answer that arrives after a newer one does not put the slider back.
sim.pictureHook = async (url, res, cors) => {
  if (url.searchParams.get('exposure') !== '100') return false;
  await sleep(900);
  res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(JSON.stringify(Object.assign({}, good, { exposure: 100 }))); return true;
};
await reopenView();
await page.waitForFunction(() => !document.getElementById('sc-pic-white').disabled, { timeout: 6000 });
const nudge = (id, v) => page.$eval('#' + id, (e, v) => { e.value = String(v); e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
await nudge('sc-pic-exposure', 100);
await sleep(300);
await nudge('sc-pic-exposure', 150);
const heldPlace = [];
for (let i = 0; i < 6; i++) { await sleep(100); heldPlace.push(await page.$eval('#sc-pic-exposure', (e) => e.value)); }
check('bug hunt, a slider moved by touch (no focus) keeps its place while the window refreshes', heldPlace, ['150', '150', '150', '150', '150', '150']);
await sleep(1000);
check('bug hunt, an old answer arriving late: the slider keeps the newest value', [await page.$eval('#sc-pic-exposure', (e) => e.value), await text('sc-pic-exposure-text'), sim.picture.exposure], ['150', '150', 150]);

// The camera says it could not store the value: the user is told.
sim.pictureHook = async (url, res, cors) => {
  if (url.searchParams.get('save') !== '1') return false;
  res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(JSON.stringify(Object.assign({}, good, { exposure: 90, saved: false }))); return true;
};
await sleep(9200);
await slide('sc-pic-exposure', 90);
await waitText('sc-msg', /did not store/);
check('bug hunt, the camera could not store a setting: it says so', await text('sc-msg'), 'The camera did not store this setting.');
sim.pictureHook = null;
await page.click('#sc-pic-reset');
await waitText('sc-msg', /back to its own picture/);

// The camera goes quiet in the middle of the white balance: it ends with a message and the controls come back.
let quiet = false;
sim.pictureHook = async (url, res) => { if (quiet && url.searchParams.has('red')) { held.push(res); return true; } return false; };
await sleep(9200);
await page.click('#sc-pic-white');
await sleep(500);
quiet = true;
await waitText('sc-msg', /not finished/, 12000);
await sleep(300);
check('bug hunt, the camera goes quiet during the white balance: it stops, says so, and the controls work again', [await text('sc-msg'), await disabled('sc-pic-white'), await disabled('sc-pic-red')], ['The camera did not answer. The white balance was not finished.', false, false]);
held.splice(0).forEach((res) => res.destroy());
quiet = false; sim.pictureHook = null;

// The camera address is changed in the middle of the white balance: nothing worked out for the old camera is sent to the new one.
await page.click('#sc-pic-reset');
await waitText('sc-msg', /back to its own picture/);
await sleep(9200);
await page.click('#sc-pic-white');
await sleep(1000);
await tab('setup');
await page.$eval('#sc-camera', (e) => { e.value = 'localhost'; });      // the same simulated camera under another name
await page.click('#sc-camera-save');
await waitText('sc-msg', /address changed/, 8000);
const callsAtChange = sim.picture.calls.length, saidAtChange = await text('sc-msg');
await sleep(3000);
await tab('view');
check('bug hunt, camera address changed during the white balance: it stops and sends nothing more', [saidAtChange, sim.picture.calls.length - callsAtChange, await disabled('sc-pic-white')], ['The camera address changed. The white balance was not finished.', 0, false]);
await tab('setup');
// From the moment a new address is saved the colour controls are off, until the new camera has given its settings:
// a press in between would go to the camera that is no longer in the window.
check('bug hunt, a new camera address: the colour controls are off at once, not at the next refresh', await page.evaluate(() => {
  document.getElementById('sc-camera').value = '127.0.0.1';
  document.getElementById('sc-camera-save').click();
  return [document.getElementById('sc-pic-red').disabled, document.getElementById('sc-pic-reset').disabled, document.getElementById('sc-pic-white').disabled];
}), [true, true, true]);
await waitText('sc-cam-text', /Camera live/);
await tab('view');
await page.waitForFunction(() => !document.getElementById('sc-pic-white').disabled, { timeout: 6000 });
await page.click('#sc-pic-reset');
await waitText('sc-msg', /back to its own picture/);
check('bug hunt: none of this sends anything to the machine', sim.sent.length, sentBeforeColour);

// The first camera firmware has no /api/picture.
sim.picture.firmware = false;
await page.evaluate(() => window.closePlugin());
await sleep(300);
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
await tab('view');
await waitText('sc-pic-note', /firmware 0\.2/);
check('a camera with the first firmware: the controls are off and a note says what to do', [await disabled('sc-pic-white'), await disabled('sc-pic-red'), await disabled('sc-pic-reset'), await text('sc-pic-note')], [true, true, true, 'This camera has no colour settings yet. Update it to camera firmware 0.2 with the camera flasher.']);
sim.picture.firmware = true;
sim.capture = null;
await paper.close();
await page.evaluate(() => window.closePlugin());
await sleep(300);
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
await sleep(1300);

// ---- Camera firmware over Wi-Fi --------------------------------------------------------
// The window gets the firmware file from the project's page (simulated here) and sends it to the camera.
const sentBeforeFirmware = sim.sent.length;
const fwm = sim.firmware;
const listOf = (version, more) => Object.assign({ firmwares: [{ id: 'cnc-cam', kind: 'camera', version, builds: { 'ESP32-P4': { settingsAddress: 4259840, variants: [
  { id: 'rev3', parts: [{ path: `firmware/cnccam-${version}/ESP32-P4-rev3/bootloader.bin`, address: 8192 }, { path: `firmware/cnccam-${version}/ESP32-P4-rev3/app.bin`, address: 65536 }, { path: `firmware/cnccam-${version}/ESP32-P4-rev3/otadata.bin`, address: 4263936 }] },
  { id: 'rev1', parts: [{ path: `firmware/cnccam-${version}/ESP32-P4-rev1/app.bin`, address: 65536 }] }] },
  'ESP32-S3': { settingsAddress: 4259840, variants: [{ id: 's3', parts: [{ path: `firmware/cnccam-${version}/ESP32-S3/bootloader.bin`, address: 0 }, { path: `firmware/cnccam-${version}/ESP32-S3/app.bin`, address: 65536 }] }] } } },
  { id: 'cnc-cam-0.2', kind: 'camera', version: '0.2', builds: { 'ESP32-P4': { variants: [{ id: 'rev3', parts: [{ path: 'firmware/cnccam-0.2/ESP32-P4-rev3/app.bin', address: 65536 }] }] } } }] }, more || {});
const publish = (version, files) => { sim.site.manifest = listOf(version); sim.site.files = files || { [`firmware/cnccam-${version}/ESP32-P4-rev3/app.bin`]: makeFirmware({ version }), [`firmware/cnccam-${version}/ESP32-P4-rev1/app.bin`]: makeFirmware({ version, min: 0, max: 199 }), [`firmware/cnccam-${version}/ESP32-S3/app.bin`]: makeFirmware({ version, min: 0, max: 99, chip: 0x0009 }) }; sim.site.asked = []; };
const fwState = async () => [await text('sc-fw-now'), await text('sc-fw-note'), await disabled('sc-fw-check'), await page.$eval('#sc-fw-go', (e) => (getComputedStyle(e).display === 'none' ? null : e.textContent))];
const fwSettled = () => settled(fwState, 0);   // it is asked twice too when the first picture arrives
const reopenSetup = async () => {
  await page.evaluate(() => window.closePlugin()); await sleep(300);
  await page.evaluate(() => window.openPlugin()); await waitText('sc-cam-text', /Camera live/); await tab('setup');
};
const look = async () => { await page.click('#sc-fw-check'); await page.waitForFunction(() => document.getElementById('sc-fw-note') && !/Looking for/.test(document.getElementById('sc-fw-note').textContent) && !document.getElementById('sc-fw-check').disabled, { timeout: 8000 }); };
const update = async (answer) => { await page.click('#sc-fw-go'); await page.click(answer === 'cancel' ? '#sc-confirm-no' : '#sc-confirm-yes'); };
const RUNS3 = 'The camera runs firmware 0.3 (for chip revision v3.0 or newer).';
check('the real address of the firmware page is in the window once (the simulator points it at its own copy)', fs.readFileSync(path.join(HERE, '..', 'plugin', 'config.html'), 'utf8').split(FIRMWARE_SITE).length - 1, 1);
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
// Found by looking at the recorded animation: a button marked hidden was still on the screen.
check('nothing marked as hidden can be seen, on any tab', await (async () => { const seen = []; for (const t of ['view', 'zero', 'measure', 'setup']) { await tab(t); seen.push(...await page.evaluate(() => Array.from(document.querySelectorAll('#sc-root [hidden]')).filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.id || e.className))); } return seen; })(), []);
check('camera firmware: the window says which firmware the camera runs, and offers its update page', [await fwState(), await page.$eval('#sc-fw-page', (e) => [getComputedStyle(e).display === 'none', e.getAttribute('href')])], [[RUNS3, '', false, null], [false, 'http://127.0.0.1/update']]);
publish('0.3');
await look();
check('camera firmware: the newest is already on the camera', await fwState(), [RUNS3, 'The camera has the newest firmware.', false, 'Send firmware 0.3 again']);
publish('0.2');
await look();
check('camera firmware: the camera is ahead of the published firmware, so nothing is offered', await fwState(), [RUNS3, 'The camera has newer firmware than the published one (0.2).', false, null]);
publish('0.4');
await look();
check('camera firmware: a newer one is offered', await fwState(), [RUNS3, 'Firmware 0.4 is available.', false, 'Update the camera to 0.4']);
await shot('20-firmware-available');
await update('cancel');
await sleep(500);
check('camera firmware: it asks first, and Cancel sends nothing', [fwm.uploads.length, sim.site.asked.filter((n) => /app\.bin/.test(n)).length, await fwState()], [0, 0, [RUNS3, 'Firmware 0.4 is available.', false, 'Update the camera to 0.4']]);
await page.click('#sc-fw-go');
check('camera firmware: the question says what happens', await text('sc-confirm-text'), 'Send firmware 0.4 to the camera over Wi-Fi? The picture stops for about half a minute. Do not switch the camera off.');
await page.evaluate(() => { window.fwSteps = []; new MutationObserver(() => window.fwSteps.push(document.getElementById('sc-fw-note').textContent)).observe(document.getElementById('sc-fw-note'), { childList: true, characterData: true, subtree: true }); });
await page.click('#sc-confirm-yes');
await page.click('#sc-confirm-yes').catch(() => {});                      // a double click must not send it twice
await sleep(150);
check('camera firmware: during the update its buttons are off', [await disabled('sc-fw-check'), await page.$eval('#sc-fw-go', (e) => getComputedStyle(e).display === 'none')], [true, true]);
await page.$eval('#sc-fw-go', (e) => e.click());                           // the hidden button, pressed by a script or a key
check('camera firmware: during the update a second update cannot be started', await page.$eval('#sc-confirm', (e) => e.hidden), true);
await waitText('sc-msg', /now runs firmware|did not|not finish|lost|went back/, 30000);
const steps = new Set(await page.evaluate(() => window.fwSteps));
check('camera firmware: sent once, marked as an update, the file for this chip revision, and the camera runs it', [await text('sc-msg'), fwm.version, fwm.running, fwm.uploads, sim.site.asked.filter((n) => /app\.bin/.test(n))],
  ['The camera now runs firmware 0.4.', '0.4', 'ota_1', [{ bytes: 300000, marked: '1', version: '0.4' }], ['firmware/cnccam-0.4/ESP32-P4-rev3/app.bin']]);
check('camera firmware: it said what it was doing on the way', ['Getting firmware 0.4 from the internet …', 'Sending the firmware to the camera …', 'The camera has checked the firmware and is restarting …'].filter((t) => !steps.has(t)), []);
check('camera firmware: afterwards the window shows the new firmware and has nothing more to offer', await fwState(), ['The camera runs firmware 0.4 (for chip revision v3.0 or newer).', 'The camera has the newest firmware.', false, 'Send firmware 0.4 again']);
await waitText('sc-cam-text', /Camera live/, 15000);
check('camera firmware: the picture comes back by itself after the camera restarted', [await text('sc-cam-text'), sim.streams], ['Camera live', 1]);

// A camera with an older chip gets the other file.
fwm.build = 'rev1'; fwm.chipRevision = 103; fwm.uploads = [];
publish('0.5');
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
await look();
check('camera firmware: an older chip is told so, and offered the update', await fwState(), ['The camera runs firmware 0.4 (for chip revisions older than v3.0).', 'Firmware 0.5 is available.', false, 'Update the camera to 0.5']);
await update();
await waitText('sc-msg', /now runs firmware|did not|not finish|lost|went back/, 30000);
check('camera firmware: the older chip got the file made for it', [await text('sc-msg'), sim.site.asked.filter((n) => /app\.bin/.test(n)), fwm.running], ['The camera now runs firmware 0.5.', ['firmware/cnccam-0.5/ESP32-P4-rev1/app.bin'], 'ota_0']);
// The Waveshare ESP32-S3-CAM gets the ESP32-S3 file, and Find lists it.
await waitText('sc-cam-text', /Camera live/, 15000);
fwm.build = 's3'; fwm.chip = 'ESP32-S3'; fwm.chipRevision = 2; fwm.version = '0.5'; fwm.uploads = [];
publish('0.6');
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
await look();
check('camera firmware: an ESP32-S3 camera is named so, and offered the update', await fwState(), ['The camera runs firmware 0.5 (for the ESP32-S3 camera board).', 'Firmware 0.6 is available.', false, 'Update the camera to 0.6']);
await update();
await waitText('sc-msg', /now runs firmware|did not|not finish|lost|went back/, 30000);
check('camera firmware: the ESP32-S3 camera got the ESP32-S3 file', [await text('sc-msg'), sim.site.asked.filter((n) => /app\.bin/.test(n)), fwm.uploads.length], ['The camera now runs firmware 0.6.', ['firmware/cnccam-0.6/ESP32-S3/app.bin'], 1]);
fwm.build = 'rev3'; fwm.chip = 'ESP32-P4'; fwm.chipRevision = 301; fwm.version = '0.3'; fwm.uploads = [];
await waitText('sc-cam-text', /Camera live/, 15000);

// ---- Devices: the camera laid out like ncSender's Accessories window, with the same update -------------
const sentBeforeDevices = sim.sent.length;
publish('0.4');
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
await page.click('#sc-pages button[data-page="devices"]');
await page.waitForFunction(() => /Update to v0\.4/.test(document.getElementById('scd-go').textContent), { timeout: 8000 });
const devState = () => page.evaluate(() => ({
  chips: document.getElementById('scd-chips').textContent, go: document.getElementById('scd-go').textContent, goOff: document.getElementById('scd-go').disabled,
  grid: getComputedStyle(document.querySelector('.sc-grid')).display, acts: ['sc-point-add', 'sc-zero-cross'].map((id) => getComputedStyle(document.getElementById(id)).display),
  close: getComputedStyle(document.getElementById('sc-close')).display !== 'none', confirm: document.getElementById('scd-confirm').hidden,
  pill: document.getElementById('sc-pages-pill').hidden ? '' : document.getElementById('sc-pages-pill').textContent,
  hiddenSeen: Array.from(document.querySelectorAll('#sc-root [hidden]')).filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.id || e.className) }));
let ds = await devState();
check('devices: the camera with its firmware and the update on offer; the camera page and its machine buttons are put away, Close stays',
  [ds.chips, ds.go, ds.goOff, ds.grid, ds.acts, ds.close, ds.pill, ds.hiddenSeen], ['ConnectedESP32-P4 v3.0+Firmware 0.3', 'Update to v0.4', false, 'none', ['none', 'none'], true, '↑', []]);
await shot('30-devices');
check('devices: firmware 0.3 has no power saving, and the page says so', /Power saving\s*None: always on\. Update to 0\.4 or newer/.test(await text('scd-dev-grid')), true);
await page.click('#scd-go');
check('devices: Update asks first, inside the window', [await page.$eval('#scd-confirm', (e) => e.hidden), await text('scd-confirm-title'), fwm.uploads.length], [false, 'Update the camera to 0.4?', 0]);
await page.click('#scd-cancel');
await sleep(300);
check('devices: Cancel sends nothing', [await page.$eval('#scd-confirm', (e) => e.hidden), fwm.uploads.length, sim.site.asked.filter((n) => /app\.bin/.test(n)).length], [true, 0, 0]);
Object.assign(sim.state, { machineStatus: 'Run', jobStatus: 'running' });
await sleep(1200);
ds = await devState();
check('devices: while a job runs Update is off and says why', [ds.goOff, await text('scd-fw-note')], [true, 'A job is running or paused. Update the camera when no job is running.']);
await page.$eval('#scd-go', (e) => { e.disabled = false; e.click(); });
check('devices: a forced press during a job opens nothing', await page.$eval('#scd-confirm', (e) => e.hidden), true);
Object.assign(sim.state, { machineStatus: 'Idle', jobStatus: null });
await sleep(1200);
await page.click('#scd-go');
Object.assign(sim.state, { machineStatus: 'Run', jobStatus: 'running' });
await sleep(1200);
check('devices: a job that starts while the question is open closes it', await page.$eval('#scd-confirm', (e) => e.hidden), true);
Object.assign(sim.state, { machineStatus: 'Idle', jobStatus: null });
await sleep(1200);
await page.click('#scd-go');
await page.click('#scd-yes');
await page.click('#scd-yes').catch(() => {});
await sleep(400);
await shot('31-devices-updating');
await waitText('sc-msg', /now runs firmware|did not|not finish|lost|went back/, 30000);
await sleep(300);
check('devices: the update ran once, the same way as from the Camera tab, and the page shows it done',
  [await text('sc-msg'), fwm.uploads.length, fwm.version, await page.$eval('#scd-run', (e) => e.hidden), /Done/.test(await text('scd-run')), await text('scd-go')],
  ['The camera now runs firmware 0.4.', 1, '0.4', false, true, 'Up to date']);
await shot('32-devices-done');
check('devices: after the update to 0.4 the camera rests when nobody watches, and the page says so', /Power saving\s*Rests 20 s after nobody watches/.test(await text('scd-dev-grid')), true);
await page.click('#sc-pages button[data-page="camera"]');
await sleep(300);
check('devices: back on the camera page everything is where it was', [await page.$eval('.sc-grid', (e) => getComputedStyle(e).display), await page.$eval('#sc-zero-cross', (e) => getComputedStyle(e).display !== 'none'), await page.$eval('#scd', (e) => e.hidden)], ['grid', true, true]);
check('devices: nothing was sent to the machine', sim.sent.slice(sentBeforeDevices).map((x) => x.line), []);
fwm.version = '0.3'; fwm.uploads = []; fwm.running = 'ota_0';
await waitText('sc-cam-text', /Camera live/, 15000);

// Not while a job runs, and not when that is not known.
publish('0.4');
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
await look();
for (const [name, state, want] of [
  ['a job is running', { machineStatus: 'Run', jobStatus: 'running' }, 'A job is running or paused. Update the camera when no job is running.'],
  ['a job is paused', { machineStatus: 'Hold:0', jobStatus: 'paused' }, 'A job is running or paused. Update the camera when no job is running.'],
  ['the job state is not known', { machineStatus: 'Idle', jobStatus: 'resuming' }, 'A job is running or paused. Update the camera when no job is running.']
]) {
  const keep = Object.assign({}, sim.state);
  Object.assign(sim.state, state);
  await sleep(1000);
  await page.click('#sc-fw-go');
  await sleep(400);
  check('camera firmware, ' + name + ': refused with the reason, nothing fetched or sent', [await text('sc-msg'), await page.$eval('#sc-confirm', (e) => e.hidden), fwm.uploads.length, sim.site.asked.filter((n) => /app\.bin/.test(n)).length], [want, true, 0, 0]);
  sim.state = keep;
  await sleep(1000);
}
// The job starts between the question and the answer.
await page.click('#sc-fw-go');
Object.assign(sim.state, { machineStatus: 'Run', jobStatus: 'running' });
await sleep(1000);
await page.click('#sc-confirm-yes');
await sleep(600);
check('camera firmware, a job starts while the question is open: refused at Yes', [await text('sc-msg'), fwm.uploads.length], ['A job is running or paused. Update the camera when no job is running.', 0]);
Object.assign(sim.state, { machineStatus: 'Idle', jobStatus: null });
sim.hook = async (kind, req, res) => { if (kind !== 'request') return false; held.push(res); return true; };
await sleep(3200);
await page.click('#sc-fw-go');
await sleep(400);
check('camera firmware, ncSender is not answering: refused, because a job may be running', [await text('sc-msg'), fwm.uploads.length], ['ncSender is not answering, so it is not known whether a job is running. The camera is not updated now.', 0]);
sim.hook = null; held.splice(0).forEach((res) => res.destroy());
await waitText('sc-mach-text', /^Idle$/, 8000);

// What can go wrong with the file, and with the camera's answer. The camera keeps its firmware every time.
const rev3File = 'firmware/cnccam-0.4/ESP32-P4-rev3/app.bin';
for (const [name, file, want] of [
  ['the file is not on the page', null, 'Could not get the firmware file from the internet. Nothing was sent to the camera.'],
  ['a web page comes instead of the file', Buffer.from('<html><body>Not Found</body></html>'.repeat(20)), 'What came from the internet is not a firmware file. Nothing was sent to the camera.'],
  ['the file is empty', Buffer.alloc(0), 'What came from the internet is not a firmware file. Nothing was sent to the camera.'],
  ['the file is larger than the camera has room for', makeFirmware({ version: '0.4', size: 4194304 + 4096 }), 'The firmware file is larger than the space for firmware on the camera. Nothing was sent.'],
  ['the file is for a newer chip than the camera has', makeFirmware({ version: '0.4', min: 400, max: 499 }), 'This firmware is for a newer chip revision than this camera has. Use the other file (for chip revisions older than v3.0).'],
  ['the file is for another device', makeFirmware({ version: '0.4', project: 'vacuum_gauge' }), 'This firmware is for another device, not the CNC spindle camera.'],
  ['the file is for another kind of chip', makeFirmware({ version: '0.4', chip: 9 }), 'This firmware is for another kind of chip, not the ESP32-P4.'],
  ['the file arrives damaged', makeFirmware({ version: '0.4', damaged: true }), 'The file arrived damaged or is not complete. The camera keeps its firmware. Try again.']
]) {
  sim.site.files = file === null ? {} : { [rev3File]: file };
  const before = fwm.uploads.length;
  await update();
  await waitText('sc-msg', /now runs firmware|Nothing was sent|This firmware|damaged|did not|not finish|lost|went back/, 30000);
  await sleep(300);
  check('camera firmware, ' + name + ': it says what is wrong and the camera keeps its firmware', [await text('sc-msg'), fwm.version, fwm.running, fwm.uploads.length - before <= 1, await fwState()], [want, '0.3', 'ota_0', true, [RUNS3, 'Firmware 0.4 is available.', false, 'Update the camera to 0.4']]);
}
sim.site.files = { [rev3File]: makeFirmware({ version: '0.4' }) };
// The camera's answer.
for (const [name, hook, want] of [
  ['the connection breaks while sending', async (req) => { if (req.method !== 'POST') return false; req.socket.destroy(); return true; }, 'The connection to the camera was lost while sending. The camera keeps the firmware it has.'],
  ['the camera answers with nonsense', async (req, res, url, cors) => { if (req.method !== 'POST') return false; for await (const c of req) { void c; } res.writeHead(200, Object.assign({ 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': req.headers.origin }, {})); res.end('{"ok":true}'); return true; }, 'The camera did not take the firmware. It keeps the firmware it has.'],
  ['the camera answers with a web page', async (req, res) => { if (req.method !== 'POST') return false; for await (const c of req) { void c; } res.writeHead(500, { 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': req.headers.origin }); res.end('<h1>Error</h1>'); return true; }, 'The camera did not take the firmware. It keeps the firmware it has.'],
  ['an update is already running on the camera', async (req, res) => { if (req.method !== 'POST') return false; for await (const c of req) { void c; } res.writeHead(409, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': req.headers.origin }); res.end(JSON.stringify({ ok: false, error: 'An update is already running.' })); return true; }, 'An update is already running.']
]) {
  fwm.hook = hook;
  await update();
  await waitText('sc-msg', /now runs firmware|lost|did not take|already running|not finish|went back/, 30000);
  check('camera firmware, ' + name + ': it says so and the camera keeps its firmware', [await text('sc-msg'), fwm.version, fwm.running], [want, '0.3', 'ota_0']);
  fwm.hook = null;
  await sleep(300);
}

// The list of firmware on the internet.
const noList = 'Could not get the list of firmware from the internet. On a computer with internet, download the firmware file and send it from the camera\'s update page.';
const wrongPath = (p) => { const m = listOf('0.4'); m.firmwares[0].builds['ESP32-P4'].variants[0].parts[1].path = p; return m; };
for (const [name, manifest] of [
  ['no internet (not found)', null], ['a web page instead of the list', '<html><body>Sign in</body></html>'], ['an empty object', {}], ['a list that is text', { firmwares: 'x' }],
  ['no camera firmware in it', { firmwares: [{ id: 'vacuum-gauge', version: '9.9' }] }], ['a version that is not a version', listOf('newest')],
  ['no file for this chip revision', (() => { const m = listOf('0.4'); m.firmwares[0].builds['ESP32-P4'].variants.shift(); return m; })()],
  ['a file address that leaves the project\'s page', wrongPath('https://evil.example/app.bin')], ['a file address that climbs out of its folder', wrongPath('firmware/../../other/app.bin')],
  ['a file address from the top of the site', wrongPath('/other-project/app.bin')], ['a file address with odd characters', wrongPath('firmware/app.bin?x=<script>/app.bin')]
]) {
  sim.site.manifest = manifest;
  await look();
  check('camera firmware, the list from the internet is ' + name + ': it says so and offers nothing', await fwState(), [RUNS3, noList, false, null]);
}
publish('0.4');

// Cameras that cannot take an update over Wi-Fi.
fwm.possible = false;
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
check('camera firmware, a camera with one firmware slot: told to flash once by USB, nothing to press', await fwSettled(), [RUNS3, 'This camera has one firmware slot only. Flash it once by USB with the camera flasher. After that, updates go over Wi-Fi.', true, null]);
fwm.possible = true; fwm.has = false;
await reopenSetup();
await waitText('sc-fw-now', /cannot take/);
check('camera firmware, firmware 0.2 or older: told to flash 0.3 once by USB, nothing to press', [await fwSettled(), await page.$eval('#sc-fw-page', (e) => getComputedStyle(e).display === 'none')], [['This camera\'s firmware cannot take new firmware over Wi-Fi yet. Flash camera firmware 0.3 or newer once by USB with the camera flasher. After that, updates go over Wi-Fi.', '', true, null], true]);
fwm.has = true;
for (const [name, body] of [['a version that is not a version', { ok: true, firmware: 'latest', build: 'rev3', update: { possible: true, max: 4194304, running: 'ota_0' } }], ['an unknown chip build', { ok: true, firmware: '0.3', build: 'rev9', update: { possible: true } }],
  ['"ok" missing', { firmware: '0.3', build: 'rev3' }], ['a list', [1, 2]], ['a web page', '<html>']]) {
  fwm.hook = async (req, res, url, cors) => { res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(typeof body === 'string' ? body : JSON.stringify(body)); return true; };
  await reopenSetup();
  await waitText('sc-fw-now', /does not understand|runs firmware|cannot take/);
  check('camera firmware, the camera answers with ' + name + ': not understood, nothing to press', await fwSettled(), ['The camera gave an answer about its firmware that this plugin does not understand.', '', true, null]);
}
fwm.hook = null;
// An answer that only lacks the update details counts as a camera that cannot update.
fwm.hook = async (req, res, url, cors) => { res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(JSON.stringify({ ok: true, firmware: '0.3', build: 'rev3', update: 'yes' })); return true; };
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
check('camera firmware, no update details in the answer: treated as one firmware slot', (await fwState()).slice(2), [true, null]);
fwm.hook = null;

// The new firmware does not start and the camera goes back; and a camera that does not come back at all.
await reopenSetup();
await waitText('sc-fw-now', /runs firmware/);
await look();
fwm.after = 'old';
await update();
await waitText('sc-msg', /now runs firmware|went back|not come back|not finish/, 45000);
check('camera firmware, the new firmware does not start: it says the camera went back to its firmware', [await text('sc-msg'), await fwState()], ['The new firmware did not start, so the camera went back to firmware 0.3.', [RUNS3, 'Firmware 0.4 is available.', false, 'Update the camera to 0.4']]);
await waitText('sc-cam-text', /Camera live/, 15000);
fwm.after = 'gone';
await update();
await waitText('sc-msg', /now runs firmware|went back|not come back|not finish/, 110000);
check('camera firmware, the camera does not come back: it says so after a minute and a half and the buttons work again', [await text('sc-msg'), await disabled('sc-fw-check')], ['The camera has not come back yet. Give it a minute. If it does not come back, switch it off and on.', false]);
fwm.after = 'new'; fwm.down = false; fwm.busy = false; fwm.version = '0.3'; fwm.running = 'ota_0';

// Another kind of camera.
await page.$eval('#sc-camera', (e) => { e.value = 'http://127.0.0.1:81/stream'; });
await page.click('#sc-camera-save');
await sleep(800);
check('camera firmware, another kind of camera: no update over Wi-Fi is offered', [await fwState(), await page.$eval('#sc-fw-page', (e) => getComputedStyle(e).display === 'none')], [['Updating over Wi-Fi is for this project\'s camera. Another kind of camera is updated its own way.', '', true, null], true]);
await page.$eval('#sc-camera', (e) => { e.value = '127.0.0.1'; });
await page.click('#sc-camera-save');
await waitText('sc-cam-text', /Camera live/, 15000);
await waitText('sc-fw-now', /runs firmware/);
check('camera firmware: none of this sends anything to the machine', sim.sent.length, sentBeforeFirmware);
await tab('view');
await sleep(1500);                       // the address save above restarts the plugin script half a second later

// ---- The floating camera window -------------------------------------------------------
const sentBeforeFloat = sim.sent.length;
await tab('view');
check('floating window: off at first, and not on the screen', [await page.$eval('#sc-float', (e) => e.checked), await page.$eval('#sc-float-size', (e) => e.disabled), sim.overlay.shown, await page.$('#floating-panel')], [false, true, false, null]);
check('and the note says so', await text('sc-float-note'), /^Off\./);
const restartsBeforeFloat = sim.restarts;
await page.click('#sc-float');
await page.select('#sc-float-size', '520');
await page.waitForSelector('#floating-panel', { timeout: 6000 });
await sleep(800);
// 520 wide, 16:9 -> 293 high, in the bottom-right of the 640 x 360 box.
check('switched on: kept by the plugin, shaped and shown by ncSender, with no restart of the plugin script', [sim.stored.float, sim.overlay.shown, sim.overlay.shape, sim.restarts - restartsBeforeFloat], [{ on: true, size: 520 }, true, 'inset(67px 0px 0px 120px round 10px)', 0]);
const panel = await (await page.$('#floating-panel')).contentFrame();
await panel.waitForFunction(() => /Spindle Camera window/.test(document.getElementById('note').textContent), { timeout: 6000 });
check('while the camera window is open the floating window waits: one viewer', [await panel.$eval('#cam', (e) => e.className), await panel.$eval('#note', (e) => e.textContent), sim.streams], ['off', 'The picture is in the Spindle Camera window while it is open.', 1]);
await shot('16-window-with-float-waiting');
await page.click('#sc-close');
await panel.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 8000 });
await sleep(400);
check('window closed: the floating window shows the camera, with the crosshair', await panel.evaluate(() => { const c = document.getElementById('cam').getBoundingClientRect(); return [Math.round(c.width), Math.round(c.height), Math.round(window.innerWidth - c.right), Math.round(window.innerHeight - c.bottom), document.getElementById('img').src, document.querySelectorAll('#cross line').length, document.querySelectorAll('#cross circle').length]; }), [520, 293, 0, 0, 'http://127.0.0.1:81/stream', 8, 2]);
check('still one viewer on the camera', sim.streams, 1);
check('nothing on the floating picture is animated', await panel.evaluate(() => Array.from(document.querySelectorAll('#cam, #cam img, #cam svg')).every((e) => { const c = getComputedStyle(e); return c.animationName === 'none' && c.transitionDuration.split(',').every((t) => parseFloat(t) === 0); })), true);
await page.screenshot({ path: path.join(SHOTS, '17-floating-window.png') });
// Found on the real ncSender: the floating window went away when its size was changed. The size button must
// leave the window on the screen: the same panel, never taken away, and the plugin script is not restarted.
await page.$eval('#floating-panel', (e) => { e.dataset.mark = 'same panel'; });
const onScreen = [];
const watch = setInterval(() => { page.$eval('#floating-panel', (e) => e.dataset.mark).then((m) => onScreen.push(m), () => onScreen.push('gone')); }, 150);
await panel.click('#b-size');
await sleep(1600);
check('its size button: next size, kept and reshaped', [sim.stored.float, sim.overlay.shape, await panel.$eval('#cam', (e) => Math.round(e.getBoundingClientRect().width))], [{ on: true, size: 640 }, 'inset(0px 0px 0px 0px round 10px)', 640]);
await panel.click('#b-size');
await sleep(1600);
check('after the largest comes the smallest', [sim.stored.float, sim.overlay.shape], [{ on: true, size: 280 }, 'inset(202px 0px 0px 360px round 10px)']);
await panel.click('#b-size');
await sleep(1600);
clearInterval(watch);
check('while the size changes the floating window never leaves the screen, the picture stays live, and the script is not restarted',
  [onScreen.length > 20, onScreen.filter((m) => m !== 'same panel'), await panel.$eval('#cam', (e) => e.className), sim.streams, sim.restarts - restartsBeforeFloat, sim.overlay.calls.indexOf('closed by ncSender')], [true, [], '', 1, 0, -1]);
check('and the size is 400 again', [sim.stored.float, sim.overlay.shape], [{ on: true, size: 400 }, 'inset(135px 0px 0px 240px round 10px)']);
check('the floating window never sends anything to the machine', sim.sent.length, sentBeforeFloat);
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
await panel.waitForFunction(() => document.getElementById('cam').className === 'off', { timeout: 6000 });
check('camera window opened again: the floating window gives way', [await panel.$eval('#note', (e) => e.textContent), sim.streams], ['The picture is in the Spindle Camera window while it is open.', 1]);
await page.evaluate(() => window.closePlugin());
await panel.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 8000 });
await panel.click('#b-hide');
await page.waitForFunction(() => !document.getElementById('floating-panel'), { timeout: 6000 });
check('its hide button: switched off, kept, and taken off the screen', [sim.stored.float.on, sim.overlay.shown, sim.restarts - restartsBeforeFloat], [false, false, 0]);
await sleep(800);
check('and the camera has no viewer left', sim.streams, 0);

// A settings save restarts the plugin script, and an ncSender may then close the floating window a moment later
// (this simulated one does, 0.8 s after the restart). The window must come back by itself.
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
await tab('view');
await page.click('#sc-float');
await page.waitForSelector('#floating-panel', { timeout: 6000 });
await sleep(1200);
const closedBefore = sim.overlay.calls.filter((c) => c === 'closed by ncSender').length, restartsBeforeSave = sim.restarts;
await page.$eval('#sc-zoom', (e) => { e.value = '1.5'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await page.waitForFunction(() => !document.getElementById('floating-panel'), { timeout: 6000 });
check('a settings save restarted the script and this ncSender closed the floating window', [sim.restarts - restartsBeforeSave >= 1, sim.overlay.calls.filter((c) => c === 'closed by ncSender').length - closedBefore >= 1], [true, true]);
await page.waitForSelector('#floating-panel', { timeout: 8000 });
check('and the floating window came back by itself', [sim.overlay.shown, sim.overlay.calls[sim.overlay.calls.length - 1]], [true, 'show']);
await page.$eval('#sc-zoom', (e) => { e.value = '1'; e.dispatchEvent(new Event('input', { bubbles: true })); });
await sleep(1500);
await page.evaluate(() => window.closePlugin());
const back = await (await page.waitForSelector('#floating-panel', { timeout: 8000 })).contentFrame();
await back.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 10000 });
await sleep(4000);
check('after that it stays, with the live picture and one viewer', [await page.$eval('#floating-panel', () => true), await back.$eval('#cam', (e) => e.className), sim.streams], [true, '', 1]);

// An ncSender without plugin storage: the size is saved in the settings, which restarts the script, and this
// ncSender closes the window. It comes back by itself, in the new size, and nothing else in the settings is lost.
sim.hasStorage = false; sim.stored = null;
sim.settings = { camera: '127.0.0.1', offset: { x: 40, y: -20 }, toolMark: null, points: [{ x: 1, y: 2 }], float: true, floatSize: 400, zoom: 2 };
host.restart();
await sleep(3500);
const plain = await (await page.waitForSelector('#floating-panel', { timeout: 8000 })).contentFrame();
await plain.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 10000 });
await plain.click('#b-size');
await page.waitForFunction(() => !document.getElementById('floating-panel'), { timeout: 6000 });
const plain2 = await (await page.waitForSelector('#floating-panel', { timeout: 8000 })).contentFrame();
await plain2.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 10000 });
check('without plugin storage: the size is saved in the settings, the window comes back by itself in the new size, and the calibration is kept',
  [sim.settings.floatSize, sim.settings.float, sim.settings.offset, sim.settings.points, sim.overlay.shape, await plain2.$eval('#cam', (e) => Math.round(e.getBoundingClientRect().width))],
  [520, true, { x: 40, y: -20 }, [{ x: 1, y: 2 }], 'inset(67px 0px 0px 120px round 10px)', 520]);
await plain2.click('#b-hide');
await page.waitForFunction(() => !document.getElementById('floating-panel'), { timeout: 6000 });
await sleep(4500);
check('without plugin storage: Hide is saved, and a window that was switched off does not come back', [sim.settings.float, sim.overlay.shown, await page.$('#floating-panel')], [false, false, null]);
check('none of this sends anything to the machine', sim.sent.length, sentBeforeFloat);
// ---- Bug hunt: the floating window when ncSender cannot be read or does not answer ------------
const WHOLE = { camera: '127.0.0.1', offset: { x: 40, y: -20 }, toolMark: null, points: [{ x: 1, y: 2 }, { x: 30, y: 40 }], float: true, floatSize: 400, zoom: 2 };
sim.hasStorage = false; sim.stored = null;           // these are about the settings path, used when ncSender has no plugin storage
sim.settings = JSON.parse(JSON.stringify(WHOLE));
host.restart();
const panel2 = await (await page.waitForSelector('#floating-panel', { timeout: 6000 })).contentFrame();
await panel2.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 8000 });
const floatState = () => panel2.evaluate(() => [document.getElementById('cam').style.display !== 'none', document.getElementById('cam').style.width, document.getElementById('warn').textContent]);
const couldNotSave = 'Could not save: ncSender did not answer. Nothing was changed.';
const refuse = (which, code, body) => async (kind, req, res) => { if (kind !== which) return false; res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(body); return true; };
// ncSender replaces all saved settings with what is sent: a save built on settings that could not be read would wipe the calibration.
sim.hook = refuse('settings-get', 500, '{"error":"x"}');
await panel2.click('#b-size');
await sleep(1500);
check('bug hunt, floating window: the saved settings cannot be read, so nothing is saved and the calibration is kept', [sim.settings, await floatState()], [WHOLE, [true, '400px', couldNotSave]]);
sim.hook = refuse('settings-get', 200, '{}');
await sleep(6200);
await panel2.click('#b-hide');
await sleep(1500);
check('bug hunt, floating window: the saved settings read as empty, so Hide saves nothing and the window stays', [sim.settings, await floatState()], [WHOLE, [true, '400px', couldNotSave]]);
sim.hook = refuse('settings-put', 500, '{"error":"x"}');
await sleep(6200);
await panel2.click('#b-size');
await sleep(1500);
check('bug hunt, floating window: ncSender refuses the save, so the size goes back and it says so', [sim.settings, await floatState()], [WHOLE, [true, '400px', couldNotSave]]);
await sleep(6200);
check('bug hunt, floating window: the message goes away by itself', (await floatState())[2], '');
// A status request that never gets an answer must not stop the floating window for good.
const stuck = [];
sim.hook = async (kind, req, res) => { if (kind !== 'request') return false; stuck.push(res); return true; };
await panel2.waitForFunction(() => document.getElementById('note').textContent === 'Cannot reach ncSender.' && document.getElementById('cam').className === 'off', { timeout: 20000 });
sim.hook = null;
await panel2.waitForFunction(() => document.getElementById('cam').className === '', { timeout: 12000 });
check('bug hunt, floating window: ncSender goes quiet and comes back, and the picture comes back by itself', [await panel2.$eval('#cam', (e) => e.className), stuck.length >= 1], ['', true]);
stuck.splice(0).forEach((res) => res.destroy());
// Answers that are not a status: the window keeps what it has.
for (const [name, body] of [['the word null', 'null'], ['an empty object', '{}'], ['settings that are nonsense', JSON.stringify({ ok: true, windowOpen: 'no', cfg: { camera: 5, float: 'yes', floatSize: 'big', rotate: 'x' } })]]) {
  sim.hook = refuse('request', 200, body);
  await sleep(1000);                      // one or two answers; after three in a row it says "Cannot reach ncSender."
  check('bug hunt, floating window: ncSender answers with ' + name + ', and the picture and size stay as they are', [await panel2.$eval('#img', (e) => e.getAttribute('src')), (await floatState()).slice(0, 2)], ['http://127.0.0.1:81/stream', [true, '400px']]);
  sim.hook = null;
  await sleep(900);
}
check('bug hunt, floating window: none of this sends anything to the machine', sim.sent.length, sentBeforeFloat);

// ---- Bug hunt: the camera window when ncSender gives answers it should never give ------------
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
await waitText('sc-mach-text', /^Idle$/);
await sleep(600);
const goodStatus = await (await fetch(host.url + 'api/plugins/community.spindle-camera/request', { method: 'POST', body: JSON.stringify({ action: 'status' }) })).json();
const windowState = async () => [await text('sc-mach-text'), await text('sc-pos'), await text('sc-ro'), await disabled('sc-zero-cross'), await disabled('sc-point-add')];
check('bug hunt: before the bad answers the window is live, with positions and working buttons', [(await windowState())[0], /Crosshair, work/.test(await text('sc-ro')), await disabled('sc-zero-cross'), await disabled('sc-point-add')], ['Idle', true, false, false]);
const quietWindow = ['ncSender not answering', '', 'No machine position.', true, true];
const noPosition = ['Idle', '', 'No machine position.', true, true];
const withMachine = (m) => JSON.stringify(Object.assign({}, goodStatus, { machine: Object.assign({}, goodStatus.machine, m) }));
for (const [name, body, code, want] of [
  ['the word null', 'null', 200, quietWindow], ['a list', '[1]', 200, quietWindow], ['a number', '5', 200, quietWindow], ['an empty object', '{}', 200, quietWindow],
  ['only "ok"', '{"ok":true}', 200, quietWindow], ['a web page', '<html>', 200, quietWindow], ['nothing', '', 200, quietWindow],
  ['an error code', '{"error":"x"}', 500, quietWindow], ['"not found"', '{"error":"not found"}', 404, quietWindow],
  ['a reason that is not text', JSON.stringify(Object.assign({}, goodStatus, { blocked: {} })), 200, quietWindow],
  ['settings that are text', JSON.stringify(Object.assign({}, goodStatus, { cfg: 'x' })), 200, quietWindow],
  ['settings full of nonsense', JSON.stringify(Object.assign({}, goodStatus, { cfg: { camera: 5, rotate: 'x', offset: 'bad', toolMark: 7, points: 'x', zoom: {}, circle: [], color: 9, crosshair: null, float: 'yes', floatSize: 'big' } })), 200, quietWindow],
  ['saved points that are nonsense', JSON.stringify(Object.assign({}, goodStatus, { cfg: Object.assign({}, goodStatus.cfg, { points: [null, 5, { x: 'a' }, {}] }) })), 200, quietWindow],
  ['a machine position that is text', withMachine({ mpos: 'a', wco: 5 }), 200, noPosition],
  ['a machine position with text for numbers', withMachine({ mpos: { x: 'a', y: null }, wco: { x: {}, y: [] } }), 200, noPosition]
]) {
  sim.hook = refuse('request', code, body);
  await sleep(2600);
  for (const t of ['zero', 'measure', 'setup', 'view']) await tab(t);
  check('bug hunt, ncSender answers with ' + name + ': no made-up position, buttons off', await windowState(), want);
  sim.hook = null;
  await waitText('sc-ro', /Crosshair, work/);
}
// A status request that never gets an answer: the window says so, and carries on when ncSender is back.
sim.hook = async (kind, req, res) => { if (kind !== 'request') return false; stuck.push(res); return true; };
await sleep(3000);
check('bug hunt, ncSender takes the question and never answers: no old position stays on the screen, buttons off', await windowState(), quietWindow);
sim.hook = null;
await waitText('sc-ro', /Crosshair, work/, 8000);
check('bug hunt, and when ncSender answers again the window carries on by itself', [(await windowState())[0], stuck.length >= 1], ['Idle', true]);
stuck.splice(0).forEach((res) => res.destroy());
// A zero request that gets no answer: the window does not claim that nothing was sent.
await tab('zero');
sim.hook = async (kind, req, res, asked) => { if (kind !== 'request' || !/"zero"/.test(asked)) return false; stuck.push(res); return true; };
await page.click('#sc-zero-cross');
await page.click('#sc-confirm-yes');
await waitText('sc-msg', /did not answer in time/, 8000);
check('bug hunt, a zero request with no answer: it says to look at the machine, not that nothing was sent', [await text('sc-msg'), sim.sent.length], ['ncSender did not answer in time. Look at the machine position before trying again.', sentBeforeFloat]);
sim.hook = null;
stuck.splice(0).forEach((res) => res.destroy());
await page.evaluate(() => window.closePlugin());
await sleep(300);
await (await (await page.waitForSelector('#floating-panel', { timeout: 6000 })).contentFrame()).click('#b-hide');
await page.waitForFunction(() => !document.getElementById('floating-panel'), { timeout: 6000 });

// An ncSender without the floating panel.
sim.hasOverlay = false;
host.restart();
await page.evaluate(() => window.openPlugin());
await waitText('sc-cam-text', /Camera live/);
await tab('view');
await sleep(900);
check('ncSender without the floating panel: the switch is off and says why', [await page.$eval('#sc-float', (e) => e.disabled), await text('sc-float-note')], [true, 'This ncSender has no floating panel. It needs ncSender Pro 2.0.317 or newer.']);
await page.$eval('#sc-float', (e) => e.scrollIntoView());
await shot('18-view-float-settings');

// Expected in the browser's console: the refused test addresses, and the first camera firmware's "not found" for /api/picture.
check('snapshots (white balance) are asked for at exactly /api/capture_image?source=0, which is all the real camera accepts', [snapAsked.length > 0, snapAsked.filter((q) => q !== '?source=0')], [true, []]);
check('no page errors', errors.filter((e) => !/ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET|Failed to load resource/.test(e) && !/api\/(picture|firmware).*blocked by CORS policy/.test(e)), []);

await browser.close();
await host.close();
console.log('\n' + (count - fails) + ' of ' + count + ' page checks passed. Screenshots are in tests/shots/.');
process.exit(fails ? 1 : 0);
