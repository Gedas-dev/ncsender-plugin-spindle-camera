// The Vision page's own maths, one function at a time, with right and with odd input.
// Nothing may throw, nothing may come back as a made-up number, and every refusal has to hold.
// Usage: node tests/vision-unit.test.mjs
import { SCV, truthLens, bedScene, render } from './vision-bed.mjs';

let fails = 0, count = 0;
const check = (ok, text, extra) => { count++; if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + text + (ok || extra === undefined ? '' : '\n     got: ' + JSON.stringify(extra))); };
const safe = (f) => { try { return { v: f() }; } catch (e) { return { err: e && e.message || String(e) }; } };
const rnd = SCV.rng(12345);
const finite = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' && !isFinite(v) ? '__BAD__' : v)).indexOf('__BAD__') < 0;
const img = (w, h, f) => { const d = new Uint8Array(w * h); for (let i = 0; i < d.length; i++) d[i] = f(i % w, (i / w) | 0); return { w, h, d }; };
const lens = Object.assign(truthLens(), { z0: -30, d0: null });

// ---- tags -------------------------------------------------------------------------------------
{
  // The page of tags to print has one aiming target in its middle cell; the tags round it are numbered from 0
  // without a gap and drawn as always. The target is not read as a tag.
  const sheets = [10, 20, 30, 40, 60, 100].map((size) => ({ size, s: SCV.tagSheet(size) }));
  check(sheets.every(({ s }) => s.figures.length === s.cols * s.rows && s.figures.filter((f) => f.indexOf('class="target"') > 0).length === (s.figures.length > 1 ? 1 : 0) && s.tags === s.figures.length - (s.figures.length > 1 ? 1 : 0)
    && s.figures.filter((f) => f.indexOf('class="target"') < 0).every((f, i) => f.indexOf('tag36h11 #' + i + ' ') > 0)), 'tag page: one aiming target, and the tags numbered from 0 without a gap, at every tag size', sheets.map(({ size, s }) => [size, s.cols, s.rows, s.tags, s.target]));
  const s20 = SCV.tagSheet(20), mid = s20.figures[s20.target];
  check(s20.target === Math.floor(s20.rows / 2) * s20.cols + Math.floor(s20.cols / 2) && /<circle[^>]*r="0.3"/.test(mid) && (mid.match(/<circle/g) || []).length === 1 + SCV.TARGET_RINGS_MM.length && mid.indexOf('<rect') < 0 && s20.figures[0].indexOf('<circle') < 0,
    'tag page: the target sits in the middle cell and has rings, a cross and a centre dot; the tags carry no extra marks', [s20.target, s20.cols, s20.rows]);
  const tgt = (c) => { const W = Math.ceil(25 * c + 40), o = W / 2; return img(W, W, (px, py) => { const x = (px + 0.5 - o) / c, y = (py + 0.5 - o) / c, r = Math.hypot(x, y), hw = 0.1;
    if (Math.abs(x) > 12.5 || Math.abs(y) > 12.5) return 235;
    if (r <= 0.3 || SCV.TARGET_RINGS_MM.some((R) => Math.abs(r - R) <= hw) || (Math.abs(x) <= hw && Math.abs(y) >= 0.8) || (Math.abs(y) <= hw && Math.abs(x) >= 0.8)) return 25; return 235; }); };
  const tr = [3, 8, 20].map((c) => safe(() => SCV.findTags(tgt(c))));
  check(tr.every((x) => !x.err && x.v.length === 0), 'tag page: the aiming target is never read as a tag', tr.map((x) => x.err || x.v.length));

  const scene = bedScene(), g = render(scene, truthLens(), { x: 108, y: 95, z: -30 }, { ss: 1 });
  const r = safe(() => SCV.findTags(g));
  const ids = r.v ? r.v.map((t) => t.id).sort((a, b) => a - b) : [];
  check(!r.err && ids.join(',') === '0,5', 'tags: the two tags in the picture are found, and nothing else', r.err || ids);
  const odd = [img(1, 1, () => 0), img(8, 8, () => 255), img(64, 48, () => 128), img(320, 240, () => (rnd() * 256) | 0), img(320, 240, (x, y) => ((x >> 3) + (y >> 3)) & 1 ? 255 : 0), img(3, 900, () => 40)];
  const res = odd.map((g2) => safe(() => SCV.findTags(g2)));
  check(res.every((x) => !x.err && Array.isArray(x.v) && x.v.length === 0), 'tags: blank, noisy, chequered and one-pixel pictures give no tags and do not throw', res.map((x) => x.err || x.v.length));
  // A tag code that is one bit off from no real code is not read as a tag.
  check(SCV.tagGrid(0).length === 10 && SCV.tagGrid(586).length === 10 && !safe(() => SCV.tagGrid(587)).err, 'tags: the code table has 587 tags (0 to 586) and an unknown number does not throw');
}

// ---- picture calibration ------------------------------------------------------------------------
{
  const bad = [[], [{ pts: [] }], [{ m: [0, 0], pts: [[1, 1]] }, { m: [1, 0], pts: [[2, 1]] }]].map((o) => safe(() => SCV.fitPicture(o, 1280, 720)));
  check(bad.every((x) => !x.err && x.v && x.v.error), 'calibration: too few pictures is refused with a reason, not a made-up lens', bad);
}

// ---- find ---------------------------------------------------------------------------------------
{
  const plain = [img(640, 360, () => 128), img(640, 360, () => (rnd() * 256) | 0)];
  const out = [];
  for (const g of plain) for (const f of ['findCircle', 'findEdge', 'findCorner']) {
    const r = safe(() => SCV[f](g, lens, 320, 180, { scale: 1 }));
    out.push([f, r.err || (r.v && r.v.error ? 'refused' : 'answer:' + JSON.stringify(r.v).slice(0, 60))]);
  }
  check(out.every((o) => o[1] === 'refused'), 'find: a plain or noisy picture gives "nothing found" for hole, edge and corner', out);
  const edges = [[-5, -5], [0, 0], [639, 359], [1e9, 3], [NaN, 4]].map(([u, v]) => safe(() => SCV.findCircle(plain[0], lens, u, v, {})));
  check(edges.every((r) => !r.err && r.v && r.v.error), 'find: a click outside the picture or at its very edge is refused, not thrown', edges.map((r) => r.err || r.v));
}

// ---- trace --------------------------------------------------------------------------------------
{
  const empty = { x0: 0, y0: 0, cell: 0.1, gw: 20, gh: 20, v: new Float32Array(400).fill(NaN) };
  const flat = { x0: 0, y0: 0, cell: 0.1, gw: 20, gh: 20, v: new Float32Array(400).fill(90) };
  const r1 = safe(() => SCV.trace(empty, {})), r2 = safe(() => SCV.trace(flat, {}));
  check(!r1.err && !r2.err && finite(r1.v) && finite(r2.v), 'trace: a map with no pictures and a map of one colour do not throw or give made-up numbers', [r1, r2]);
  const lst = (x) => (Array.isArray(x) ? x : (x && x.paths) || []);
  check(lst(r1.v).length === 0 && lst(r2.v).length === 0, 'trace: and they give no outlines', [lst(r1.v).length, lst(r2.v).length]);
  // A 10 mm dark square in a light field: one closed outline of 100 mm2 (corners lose a little).
  const sq = { x0: 0, y0: 0, cell: 0.05, gw: 300, gh: 300, v: new Float32Array(90000) };
  for (let j = 0; j < 300; j++) for (let i = 0; i < 300; i++) sq.v[j * 300 + i] = i >= 50 && i < 250 && j >= 50 && j < 250 ? 30 : 220;
  const r3 = lst(safe(() => SCV.trace(sq, { dark: true, minArea: 0.1 })).v);
  const A = r3.length ? Math.abs(SCV.area(r3[0].pts)) : 0, xs = r3.length ? r3[0].pts.map((p) => p[0]) : [0];
  check(r3.length === 1 && r3[0].closed && Math.abs(A - 100) < 0.5 && Math.abs(Math.max(...xs) - Math.min(...xs) - 10) < 0.02, 'trace: a 10 x 10 mm square comes back as one closed outline, 10 mm wide and within 0.5 % of 100 mm2', [r3.length, A]);
  // The same square found by itself (no darker/lighter given), and a light square on a dark field.
  const r4 = safe(() => SCV.trace(sq, { minArea: 0.1 }));
  const inv = { x0: 0, y0: 0, cell: 0.05, gw: 300, gh: 300, v: sq.v.map((x) => 250 - x) };
  const r5 = safe(() => SCV.trace(inv, { minArea: 0.1 }));
  check(!r4.err && r4.v.dark === true && r4.v.paths.length === 1 && !r5.err && r5.v.dark === false && r5.v.paths.length === 1 && Math.abs(Math.abs(SCV.area(r5.v.paths[0].pts)) - 100) < 0.5,
    'trace, part found by itself: a dark square on light and a light square on dark each come back as one 100 mm2 outline, the right way round', [r4.err || [r4.v.dark, r4.v.paths.length], r5.err || [r5.v.dark, r5.v.paths.length]]);
  // Light falling from one side to a third of its strength: one level fails, the level at the edges does not.
  const ramp = { x0: 0, y0: 0, cell: 0.05, gw: 300, gh: 300, v: sq.v.map((x, i) => x * (1 - 0.66 * (i % 300) / 299)) };
  const r6 = safe(() => SCV.trace(ramp, { minArea: 0.1 }));
  const A6 = !r6.err && r6.v.paths.length === 1 ? Math.abs(SCV.area(r6.v.paths[0].pts)) : -1;
  check(!r6.err && r6.v.paths.length === 1 && Math.abs(A6 - 100) < 0.6, 'trace, uneven light: the square under light falling to a third across the map is still one 100 mm2 outline', r6.err || [r6.v.paths.length, A6]);
  // Odd maps: one row, one column, NaN holes, a map of noise, huge and tiny values. Nothing throws, nothing made up.
  const rr = SCV.rng(7), mk = (gw, gh, f) => ({ x0: 0, y0: 0, cell: 0.1, gw, gh, v: Float32Array.from({ length: gw * gh }, (_, i) => f(i % gw, (i / gw) | 0)) });
  const odd = [mk(1, 1, () => 50), mk(200, 1, (x) => (x > 100 ? 250 : 0)), mk(1, 200, (x, y) => (y > 100 ? 250 : 0)), mk(60, 60, (x, y) => ((x + y) % 7 ? NaN : 255)),
    mk(120, 120, () => rr() * 255), mk(80, 80, (x) => (x > 40 ? 1e9 : -1e9)), mk(80, 80, (x, y) => (x > 40 ? 200 : y > 40 ? NaN : 10))];
  const ro = odd.map((m) => safe(() => SCV.trace(m, { minArea: 0.1 })));
  check(ro.every((x) => !x.err && finite(x.v)), 'trace: odd maps (one row, one column, full of holes, noise, huge values) do not throw or give made-up numbers', ro.map((x) => x.err || x.v.paths.length));
  check(!ro[4].err && ro[4].v.paths.filter((p) => p.closed && p.area > 2).length === 0, 'trace: a map of pure noise gives no outline bigger than 2 mm2', !ro[4].err && ro[4].v.paths.length);
}

// ---- straight lines and arcs ------------------------------------------------------------------------
{
  const jit = SCV.rng(3), noisy = (x) => x + (jit() - 0.5) * 0.02;
  const rect = [], per = [[0, 0], [20, 0], [20, 10], [0, 10]];
  for (let k = 0; k < 4; k++) { const A = per[k], B = per[(k + 1) % 4]; for (let t = 0; t < 1; t += 0.005) rect.push([noisy(A[0] + (B[0] - A[0]) * t), noisy(A[1] + (B[1] - A[1]) * t)]); }
  const r1 = safe(() => SCV.fitShapes(SCV.smoothLine(rect, true, 2), true, 0.05));
  const cornerOk = !r1.err && r1.v && r1.v.segs.length === 4 && r1.v.segs.every((g) => g.t === 'line') && per.every((C) => r1.v.segs.some((g) => Math.hypot(g.a[0] - C[0], g.a[1] - C[1]) < 0.01));
  check(cornerOk, 'lines and arcs: a traced 20 x 10 rectangle with rounded, noisy corners comes back as 4 lines meeting in sharp corners within 0.01 mm', r1.err || (r1.v && r1.v.segs.map((g) => g.t + ' ' + (g.a || []).map((x) => x.toFixed(3)))));
  const circ = []; for (let a2 = 0; a2 < 2 * Math.PI; a2 += 0.01) circ.push([5 + 3 * Math.cos(a2), 2 + 3 * Math.sin(a2)]);
  const r2 = safe(() => SCV.fitShapes(circ, true, 0.02));
  check(!r2.err && r2.v && r2.v.segs.length === 1 && r2.v.segs[0].t === 'circle' && Math.abs(r2.v.segs[0].r - 3) < 0.001 && Math.hypot(r2.v.segs[0].c[0] - 5, r2.v.segs[0].c[1] - 2) < 0.001, 'lines and arcs: a traced circle is one circle, radius and centre within 0.001 mm', r2.err || r2.v);
  const slot = [];
  for (let x = 0; x < 10; x += 0.02) slot.push([x, -2]);
  for (let a2 = -Math.PI / 2; a2 < Math.PI / 2; a2 += 0.01) slot.push([10 + 2 * Math.cos(a2), 2 * Math.sin(a2)]);
  for (let x = 10; x > 0; x -= 0.02) slot.push([x, 2]);
  for (let a2 = Math.PI / 2; a2 < 3 * Math.PI / 2; a2 += 0.01) slot.push([2 * Math.cos(a2), 2 * Math.sin(a2)]);
  const r3 = safe(() => SCV.fitShapes(slot, true, 0.02));
  const kinds = r3.v ? r3.v.segs.map((g) => g.t).sort().join(',') : '';
  check(!r3.err && kinds === 'arc,arc,line,line' && r3.v.segs.filter((g) => g.t === 'arc').every((g) => Math.abs(g.r - 2) < 0.01), 'lines and arcs: a slot is two lines and two arcs of radius 2', r3.err || kinds);
  // As a DXF: LINE, ARC and CIRCLE entities, and the arc runs anticlockwise from 50 to 51 the right way.
  const d = SCV.dxf([{ pts: r3.v.pts, closed: true, segs: r3.v.segs }, { pts: r2.v.pts, closed: true, segs: r2.v.segs }], [0, 0]);
  check((d.match(/\r\nLINE\r\n/g) || []).length === 2 && (d.match(/\r\nARC\r\n/g) || []).length === 2 && (d.match(/\r\nCIRCLE\r\n/g) || []).length === 1 && d.indexOf('POLYLINE') < 0, 'lines and arcs: the DXF has 2 LINE, 2 ARC and 1 CIRCLE, no polyline', d.length);
  const arcs = []; const re = /\r\nARC\r\n8\r\nTRACE\r\n10\r\n([-\d.]+)\r\n20\r\n([-\d.]+)\r\n30\r\n0.0\r\n40\r\n([-\d.]+)\r\n50\r\n([-\d.]+)\r\n51\r\n([-\d.]+)/g; let mm;
  while ((mm = re.exec(d))) arcs.push(mm.slice(1).map(Number));
  // The right arc of the slot (centre 10,0) spans -90..90 anticlockwise: start 270, end 90.
  const right = arcs.find((x) => Math.abs(x[0] - 10) < 0.05);
  check(!!right && Math.abs(right[3] - 270) < 2 && Math.abs(right[4] - 90) < 2, 'lines and arcs: the slot\'s right end is an ARC from 270 to 90 degrees (anticlockwise, as DXF reads it)', right);
  // A rounded rectangle has no sharp corner at all: it is still 4 lines and 4 arcs (the pieces the loop is
  // first cut into are joined back where they lie on one line or one circle).
  const rr = [], R = 3, Wd = 30, Ht = 16;
  const ctrs = [[Wd - R, R], [Wd - R, Ht - R], [R, Ht - R], [R, R]], st = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
  for (let c = 0; c < 4; c++) {
    for (let a2 = 0; a2 < Math.PI / 2; a2 += 0.01) rr.push([ctrs[c][0] + R * Math.cos(st[c] + a2), ctrs[c][1] + R * Math.sin(st[c] + a2)]);
    const A = [ctrs[c][0] + R * Math.cos(st[c] + Math.PI / 2), ctrs[c][1] + R * Math.sin(st[c] + Math.PI / 2)], nx = ctrs[(c + 1) % 4], B = [nx[0] + R * Math.cos(st[(c + 1) % 4]), nx[1] + R * Math.sin(st[(c + 1) % 4])];
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]); for (let t = 0; t < L; t += 0.02) rr.push([A[0] + (B[0] - A[0]) * t / L, A[1] + (B[1] - A[1]) * t / L]);
  }
  const r4 = safe(() => SCV.fitShapes(rr, true, 0.02)), k4 = r4.v ? r4.v.segs.map((g) => g.t).sort().join(',') : '';
  check(!r4.err && k4 === 'arc,arc,arc,arc,line,line,line,line' && r4.v.segs.filter((g) => g.t === 'arc').every((g) => Math.abs(g.r - 3) < 0.02), 'lines and arcs: a rectangle with 3 mm rounded corners is 4 lines and 4 arcs of radius 3', r4.err || k4);
  // Whatever comes back follows the traced line: a gear with teeth too fine to fit is refused (null) or followed.
  const gear = []; for (let a2 = 0; a2 < 2 * Math.PI; a2 += 0.002) { const rad = 10 + 0.4 * (Math.floor(a2 / (2 * Math.PI) * 120) % 2); gear.push([rad * Math.cos(a2), rad * Math.sin(a2)]); }
  const r5 = safe(() => SCV.fitShapes(gear, true, 0.03));
  const follow = (fit, q) => { if (!fit) return 0; let worst = 0; for (let i = 0; i < q.length; i += 7) { let b = Infinity; for (let j = 0; j < fit.pts.length; j++) { const A = fit.pts[j], B = fit.pts[(j + 1) % fit.pts.length], dx = B[0] - A[0], dy = B[1] - A[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((q[i][0] - A[0]) * dx + (q[i][1] - A[1]) * dy) / l)) : 0; b = Math.min(b, Math.hypot(q[i][0] - A[0] - t * dx, q[i][1] - A[1] - t * dy)); } worst = Math.max(worst, b); } return worst; };
  check(!r5.err && follow(r5.v, gear) <= 0.3, 'lines and arcs: a gear with 60 fine teeth comes back following its line (or not at all), never cutting across the teeth', r5.err || follow(r5.v, gear));
  // Odd input: too few points, NaN, all the same point, a zigzag. Nothing throws; null or a line that follows.
  const odd = [[], [[0, 0]], [[0, 0], [1, 1], [NaN, 2], [3, 3]], Array(50).fill([1, 1]), Array.from({ length: 200 }, (_, i) => [i * 0.1, (i % 2) * 0.5])];
  const ro = odd.map((q) => safe(() => SCV.fitShapes(q, true, 0.05)));
  check(ro.every((x) => !x.err && (x.v === null || (x.v.pts.length >= 3 && x.v.pts.every((p) => isFinite(p[0]) && isFinite(p[1]))))), 'lines and arcs: odd lines (empty, one point, NaN, one point many times, a zigzag) do not throw', ro.map((x) => x.err || (x.v ? x.v.segs.length : null)));
}

// ---- colour and light -----------------------------------------------------------------------------
{
  // Red on green, both as bright: brightness sees nothing, red-against-green sees the square.
  const w = 200, h = 160, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const inSq = x >= 60 && x < 140 && y >= 40 && y < 120, c = inSq ? [200, 90, 95] : [95, 140, 100]; px.set([c[0], c[1], c[2], 255], (y * w + x) * 4); }
  const ch = SCV.channels(px, w, h);
  const toMap = (g) => { const m = SCV.mosaic(0, 0, 20, 16, 0.1); for (let i = 0; i < g.d.length; i++) { const x = i % w, y = (i / w) | 0; const k = y * m.gw + x; if (x < m.gw && y < m.gh) { m.sum[k] += g.d[i]; m.cnt[k] += 1; } } return SCV.mosaicDone(m); };
  const maps = [toMap(ch.L), toMap(ch.A), toMap(ch.B)], pick = safe(() => SCV.bestMap(maps));
  check(!pick.err && pick.v && pick.v.i === 1, 'colour: a red square on green of the same brightness is traced on the red-against-green map', pick.err || (pick.v && pick.v.scores));
  const r = safe(() => SCV.trace(pick.v.map, { minArea: 1 }));
  check(!r.err && r.v.paths.length === 1 && Math.abs(r.v.paths[0].area - 64) < 0.5, 'colour: and it comes back as the 8 x 8 mm square', r.err || r.v.paths.map((p) => p.area));
  check(SCV.bestMap([null, null]) === null && SCV.bestMap([]) === null, 'colour: with no usable map there is no choice, and no error');
  // Yellow on blue, nearly as bright: yellow-against-blue beats a weak brightness difference.
  const px2 = new Uint8ClampedArray(w * h * 4), nz = SCV.rng(5);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const inSq = x >= 60 && x < 140 && y >= 40 && y < 120, c = inSq ? [180, 180, 60] : [150, 150, 200]; px2.set([c[0] + (nz() - 0.5) * 8, c[1] + (nz() - 0.5) * 8, c[2] + (nz() - 0.5) * 8, 255], (y * w + x) * 4); }
  const ch2 = SCV.channels(px2, w, h), pick2 = safe(() => SCV.bestMap([toMap(ch2.L), toMap(ch2.A), toMap(ch2.B)]));
  check(!pick2.err && pick2.v && pick2.v.i === 2, 'colour: a yellow square on blue, nearly as bright, is traced on the yellow-against-blue map', pick2.err || (pick2.v && pick2.v.scores));
  // Brightness and a colour map that show the part about equally well: brightness is kept.
  const sq2 = (sd) => { const r2 = SCV.rng(9); return toMap({ w, h, d: Uint8Array.from({ length: w * h }, (_, i) => { const x = i % w, y = (i / w) | 0; return Math.round((x >= 60 && x < 140 && y >= 40 && y < 120 ? 80 : 180) + (r2() - 0.5) * sd); }) }); };
  const pick3 = safe(() => SCV.bestMap([sq2(14), sq2(13)]));
  check(!pick3.err && pick3.v && pick3.v.i === 0 && pick3.v.scores[1] > pick3.v.scores[0], 'colour: when a colour map is only a little clearer than brightness, brightness is kept', pick3.err || (pick3.v && pick3.v.scores));
  // The light: a picture of white paper with dark corners evens out a picture taken with the same light.
  const W = 320, H = 180, light = (u, v) => 1 - 0.6 * (((u - W / 2) / (W / 2)) ** 2 + ((v - H / 2) / (W / 2)) ** 2);
  const paper = { w: W, h: H, d: Uint8Array.from({ length: W * H }, (_, i) => Math.round(230 * light(i % W, (i / W) | 0))) };
  const f = SCV.flatFrom(paper);
  const scene = { w: W, h: H, d: Uint8Array.from({ length: W * H }, (_, i) => Math.round(150 * light(i % W, (i / W) | 0))) };
  const ev = typeof f === 'object' ? SCV.applyFlat(scene, f, 0) : null;
  const spread = ev ? Math.max(...ev.d) - Math.min(...ev.d) : 999;
  const before = Math.max(...scene.d) - Math.min(...scene.d);
  check(typeof f === 'object' && spread <= 12 && before > 100, 'light: evened out with the white paper picture, a plain picture whose corners got a fifth of the light varies by 12 or less (of 255) instead of ' + before, typeof f === 'string' ? f : spread);
  check(typeof SCV.flatFrom({ w: 64, h: 36, d: new Uint8Array(64 * 36).fill(20) }) === 'string' && typeof SCV.flatFrom({ w: 64, h: 36, d: new Uint8Array(64 * 36).fill(255) }) === 'string' && typeof SCV.flatFrom({ w: 64, h: 36, d: Uint8Array.from({ length: 64 * 36 }, (_, i) => (i % 64 < 8 ? 0 : 200)) }) === 'string',
    'light: paper too dark, all white, or not filling the picture is refused with a reason');
  check(SCV.applyFlat(scene, Object.assign({}, f, { w: 999 }), 0) === scene && SCV.applyFlat(scene, null, 0) === scene, 'light: a picture of another size than the paper\'s, or no light measured, is left as it is');
}

// ---- toolpaths ----------------------------------------------------------------------------------
{
  const odd = [[], [{ pts: [[0, 0], [1, 1]], closed: true }], [{ pts: [[0, 0], [0, 0], [0, 0]], closed: true }], [{ pts: [[0, 0], [10, 10], [10, 0], [0, 10]], closed: true }], [{ pts: [[0, 0], [5, 0]], closed: false }]];
  const res = [];
  for (const p of odd) for (const side of ['outside', 'inside', 'on']) for (const r of [0, 1.5, -1, NaN, 1e6]) res.push(safe(() => SCV.toolLoops(p, side, r, {})));
  check(res.every((x) => !x.err && Array.isArray(x.v) && finite(x.v)), 'toolpath: empty, two-point, zero-size, crossed and open outlines with odd tool sizes never throw or give made-up numbers', res.filter((x) => x.err).slice(0, 3));
  const sqr = [{ pts: [[0, 0], [20, 0], [20, 10], [0, 10]], closed: true }];
  const out = SCV.toolLoops(sqr, 'outside', 1.5, {}), inn = SCV.toolLoops(sqr, 'inside', 1.5, {});
  const bb = (l) => { const xs = l.flatMap((q) => q.pts.map((p) => p[0])), ys = l.flatMap((q) => q.pts.map((p) => p[1])); return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((v) => Math.round(v * 100) / 100); };
  const bo = bb(out), bi = bb(inn);
  check(Math.abs(bo[0] + 1.5) < 0.06 && Math.abs(bo[1] - 21.5) < 0.06 && Math.abs(bi[0] - 1.5) < 0.06 && Math.abs(bi[3] - 8.5) < 0.06, 'toolpath: a 20 x 10 mm square with a 3 mm tool runs 1.5 mm outside it, or 1.5 mm inside', [bo, bi]);
  const big = SCV.toolLoops([{ pts: [[0, 0], [2, 0], [2, 2], [0, 2]], closed: true }], 'inside', 1.5, {});
  check(big.length === 0, 'toolpath: a hole smaller than the tool gives no path inside it', big.length);
  const huge = SCV.toolLoops(sqr, 'outside', 60, {}), wide = SCV.toolLoops([{ pts: [[0, 0], [5000, 0], [5000, 5000], [0, 5000]], closed: true }], 'outside', 1.5, {});
  check(huge.length === 0 && huge.error && wide.length === 0 && wide.error, 'toolpath: a tool over 100 mm or an outline too large to work on is refused with a reason', [huge.error, wide.error]);
}

// ---- profile G-code -----------------------------------------------------------------------------
{
  const loop = [{ pts: [[0, 0], [40, 0], [40, 20], [0, 20]], closed: true }];
  const base = { depth: 3, step: 1, feed: 800, plunge: 200, safe: 5, rpm: 18000, tool: 3.175, tabs: 0, tabW: 4, tabH: 1, side: 'outside' };
  const refuse = [{ depth: 0 }, { depth: 101 }, { depth: 'x' }, { step: 0 }, { step: -1 }, { feed: 0 }, { plunge: NaN }, { safe: 0 }, { safe: 101 }];
  const r = refuse.map((o) => safe(() => SCV.profileGcode(loop, [0, 0], Object.assign({}, base, o))));
  check(r.every((x) => !x.err && x.v.error), 'cut: a depth, pass, feed or safe height out of range is refused', r.map((x) => x.err || x.v.error || 'made a program'));
  check(SCV.profileGcode([], [0, 0], base).error, 'cut: nothing to cut is refused');
  const g = SCV.profileGcode(loop, [0, 0], base).text.split('\n');
  const zs = g.filter((l) => /^G1 Z/.test(l)).map((l) => parseFloat(l.slice(4)));
  check(Math.min(...zs) === -3 && zs.includes(-1) && zs.includes(-2), 'cut: 3 mm deep in 1 mm passes goes to -1, -2 and -3', zs);
  const firstXY = g.findIndex((l) => /^G[01] X/.test(l)), firstZ = g.findIndex((l) => /^G0 Z/.test(l));
  check(firstZ >= 0 && firstZ < firstXY && g[firstZ] === 'G0 Z5.000', 'cut: the program goes up to the safe height before any X/Y move', [g[firstZ], firstZ, firstXY]);
  check(g.includes('M5') && g[g.length - 2] === 'M30' && !g.some((l) => /G28|G30|G10|G92|G53/.test(l)), 'cut: the spindle stops at the end and the program never homes or changes offsets');
  // With tabs: every X/Y cut after a change of height carries the cutting feed again.
  const t = SCV.profileGcode(loop, [0, 0], Object.assign({}, base, { tabs: 4, tabH: 1.5 })).text.split('\n');
  let feed = null, slow = 0, lifts = 0;
  for (const l of t) {
    const f = /F(\d+)/.exec(l); if (f) feed = +f[1];
    if (/^G1 Z/.test(l)) lifts++;
    if (/^G1 X/.test(l) && feed !== base.feed) slow++;
  }
  check(lifts > 6 && slow === 0, 'cut: with tabs, the cut after going over a tab is at the cutting feed, not the plunge feed', { lifts, slow });
  const tabTop = t.filter((l) => /^G1 Z-1\.500/.test(l)).length;
  check(tabTop >= 4, 'cut: four tabs 1.5 mm high are left on the last pass', tabTop);
  const sh = SCV.profileGcode(loop, [10, -5], base).text;
  check(/G0 X10\.000 Y-5\.000/.test(sh), 'cut: the outline is moved by the picture-to-work shift');
}

// ---- align --------------------------------------------------------------------------------------
{
  let worst = 0;
  for (let k = 0; k < 200; k++) {
    const rot = (rnd() - 0.5) * 360, tx = (rnd() - 0.5) * 400, ty = (rnd() - 0.5) * 400, T = { rot, tx, ty };
    const d = [[rnd() * 100, rnd() * 100], [rnd() * 100 + 120, rnd() * 100]], a = d.map((p) => SCV.turnPoint(T, p[0], p[1]));
    const f = SCV.alignTwo(d, a), q = SCV.turnPoint(f, 33, 44), q0 = SCV.turnPoint(T, 33, 44);
    worst = Math.max(worst, Math.hypot(q[0] - q0[0], q[1] - q0[1]));
  }
  check(worst < 1e-6, 'align: two points give back any turn and shift exactly (200 random cases)', worst);
  check(SCV.alignTwo([[0, 0], [0.5, 0]], [[0, 0], [0.5, 0]]).error, 'align: two points closer than 1 mm are refused');
  // The marks of a program to pick from: hole centres with their diameter, the middle of other closed outlines,
  // sharp corners and open ends; the same place cut at several depths is listed once.
  {
    const prog = ['G21 G90', 'G0 X10 Y10', 'G1 Z-1 F300', 'G1 X110 Y10', 'G1 X110 Y60', 'G1 X10 Y60', 'G1 X10 Y10', 'G1 Z-2', 'G1 X110 Y10', 'G1 X110 Y60', 'G1 X10 Y60', 'G1 X10 Y10', 'G0 Z5',
      'G0 X33 Y35', 'G1 Z-1', 'G2 X33 Y35 I-3 J0', 'G0 Z5', 'G0 X93 Y35', 'G1 Z-1', 'G3 X93 Y35 I-3 J0', 'G0 Z5', 'G0 X20 Y80', 'G1 Z-1', 'G1 X60 Y80', 'G0 Z5', 'M30'].join('\n');
    const marks = SCV.programMarks(SCV.programLines(prog)), has = (k, x, y) => marks.filter((m) => m.kind === k && Math.abs(m.x - x) < 0.01 && Math.abs(m.y - y) < 0.01);
    const holes = marks.filter((m) => m.kind === 'hole');
    check(holes.length === 2 && has('hole', 30, 35).length === 1 && has('hole', 90, 35).length === 1 && holes.every((m) => Math.abs(m.d - 6) < 0.002) && has('hole', 30, 35).concat(has('hole', 90, 35)).every((m) => Math.abs(m.x - Math.round(m.x)) < 0.0005 && Math.abs(m.y - 35) < 0.0005), 'program marks: both 6 mm holes, by their centre (0.0005 mm) and diameter', holes);
    check(has('shape', 60, 35).length === 1 && [[10, 10], [110, 10], [110, 60], [10, 60]].every((c) => has('corner', c[0], c[1]).length === 1), 'program marks: the rectangle gives its middle and its four corners, once each although it is cut at two depths', marks.filter((m) => m.kind !== 'hole'));
    check(has('corner', 20, 80).length === 1 && has('corner', 60, 80).length === 1 && marks.filter((m) => m.kind === 'corner').length === 6, 'program marks: an open cut gives its two ends; a round hole gives no corners', marks.filter((m) => m.kind === 'corner').length);
    check(SCV.programMarks(null).length === 0 && SCV.programMarks(SCV.programLines('M30')).length === 0 && SCV.programMarks(SCV.programLines(prog), { max: 3 }).length === 3, 'program marks: nothing from an empty program, and never more than the limit');
  }
  // Two-sided work from one corner. The same physical corner is measured on both sides.
  {
    const F = (side, ref, datum, w = 300, h = 200) => SCV.flipCorner({ side, ref, datum, w, h });
    check([F('one', 'bl', 'bl'), F('lr', 'bl', 'bl'), F('fb', 'bl', 'bl'), F('lr', 'tr', 'bl'), F('fb', 'tr', 'bl')].map((r) => [r.now, r.x, r.y]).join(' | ') === 'bl,0,0 | br,300,0 | tl,0,200 | tl,0,200 | br,300,0',
      'two-sided: turned left to right the front left corner is now front right, at X = the material width; front to back it is back left, at Y = its depth', [F('lr', 'bl', 'bl'), F('fb', 'bl', 'bl')]);
    check([F('lr', 'bl', 'c'), F('fb', 'bl', 'c'), F('lr', 'bl', 'br'), F('fb', 'br', 'tl')].map((r) => [r.now, r.x, r.y]).join(' | ') === 'br,150,-100 | tl,-150,100 | br,0,0 | tr,300,0',
      'two-sided: the corner in the program follows where X0 Y0 is in the job (middle, or another corner)', [F('lr', 'bl', 'c'), F('fb', 'br', 'tl')]);
    check(!!F('lr', 'bl', 'bl', 0, 200).error && !!F('lr', 'bl', 'bl', 300, -1).error && !!F('xx', 'bl', 'bl').error && !!F('lr', 'zz', 'bl').error && !!F('lr', 'bl', 'q').error && !!SCV.flipCorner({}).error, 'two-sided: no size, a nonsense corner, datum or side is refused');
    // The whole thing: material really 301.2 wide instead of 300, lying turned by 1.5 degrees, somewhere on the bed.
    // Side 1 is lined up on its front left corner; a hole is drilled at job (40, 60). The part is turned over left
    // to right and lies at another place and angle. Side 2's program has that hole at (300 - 40, 60). Lined up on
    // the same corner (now front right) the hole is met exactly; lined up on the other corner it is 1.2 mm off.
    const rad = (d) => d * Math.PI / 180, place = (o, ang, x, y) => [o[0] + Math.cos(rad(ang)) * x - Math.sin(rad(ang)) * y, o[1] + Math.sin(rad(ang)) * x + Math.cos(rad(ang)) * y];
    const real = 301.2, o1 = [120, 80], t1 = 1.5;
    const side1 = SCV.alignOne([0, 0], 0, o1, t1), holeBed1 = SCV.turnPoint(side1, 40, 60);
    const holeOnPart = [40, 60];                                  // from the reference corner along the front edge, and in
    // Turned over left to right: the reference corner is the front right one; the part lies at o2 (its new front left), turned by t2.
    const o2 = [400, 210], t2 = -2.2, cornerNow = place(o2, t2, real, 0), holeBed2 = place(o2, t2, real - holeOnPart[0], holeOnPart[1]);
    const fc = F('lr', 'bl', 'bl'), side2 = SCV.alignOne([fc.x, fc.y], 0, cornerNow, t2), got = SCV.turnPoint(side2, 300 - 40, 60);
    const wrong = SCV.alignOne([0, 0], 0, o2, t2), gotWrong = SCV.turnPoint(wrong, 300 - 40, 60);
    check(Math.hypot(holeBed1[0] - place(o1, t1, 40, 60)[0], holeBed1[1] - place(o1, t1, 40, 60)[1]) < 1e-9 && Math.hypot(got[0] - holeBed2[0], got[1] - holeBed2[1]) < 1e-9 && Math.abs(Math.hypot(gotWrong[0] - holeBed2[0], gotWrong[1] - holeBed2[1]) - 1.2) < 1e-9,
      'two-sided: lined up on the same corner, side 2 meets side 1 exactly although the material is 1.2 mm wider than in the job (the other corner would be 1.2 mm off)', [got, holeBed2, gotWrong]);
  }
  const one = SCV.alignOne([10, 0], 0, [20, 5], 90), p = SCV.turnPoint(one, 10, 0), p2 = SCV.turnPoint(one, 11, 0);
  check(Math.hypot(p[0] - 20, p[1] - 5) < 1e-9 && Math.abs(p2[0] - 20) < 1e-9 && Math.abs(p2[1] - 6) < 1e-9, 'align: one point and its angle lands the point and turns the direction');
}

// ---- moving a program ---------------------------------------------------------------------------
{
  const T = { rot: 90, tx: 10, ty: 0 };
  const refused = ['G92 X0 Y0', 'G92 Z0', 'G10 L2 P1 Z0', 'G52 Z1', 'G10 L20 P1 X0', 'G52 X5', 'G68 X0 Y0 R30', 'G1 X#1 Y0', 'G1 X[1+2] Y0', 'O100 sub', 'G28 X0 Y0', 'G30 X1', 'G18\nG0 X0 Y0 Z0\nG2 X10 Z0 I5 K0', 'G0 X5\nG1 Y3', 'G1 X1 Y2 @3'];
  const r = refused.map((p) => safe(() => SCV.moveProgram(p, T)));
  check(r.every((x) => !x.err && x.v.error), 'program: offsets, variables, expressions, subprograms, homing through a point, arcs off the X/Y plane and a first move without both axes are refused', r.map((x, i) => refused[i] + ' -> ' + (x.err || x.v.error || 'turned')));
  const ok = SCV.moveProgram('G21 G90\nG0 X10 Y0 (start)\nG2 X0 Y10 I-10 J0 ; arc\nG91 G1 X5\nG28\nG53 G0 Z-1\nM30', T);
  const L = ok.text.split('\n');
  check(!ok.error && L[1] === 'G0 X10.000 Y10.000 (start)' && L[2] === 'G2 X0.000 Y0.000 I0.000 J-10.000 ; arc' && L[3] === 'G91 G1 X0.000 Y5.000' && L[4] === 'G28' && L[5] === 'G53 G0 Z-1', 'program: moves, arc centres and relative moves turn; comments, G28 and G53 lines stay as they were', L);
  const inch = SCV.moveProgram('G20 G90\nG0 X1 Y1', { rot: 0, tx: 25.4, ty: 0 }).text.split('\n')[1];
  check(inch === 'G0 X2.0000 Y1.0000', 'program: an inch program is shifted in inches', inch);
  const rr = SCV.moveProgram('G0 X0 Y0\nG2 X10 Y0 R5', { rot: 30, tx: 0, ty: 0 }).text.split('\n')[1];
  check(/R5$/.test(rr), 'program: an R arc keeps its radius when turned', rr);
  const canned = SCV.moveProgram('G0 X0 Y0 Z5\nG81 X10 Y10 Z-2 R1 F100\nX20 Y10\nG80', { rot: 0, tx: 5, ty: 5 }).text.split('\n');
  check(canned[1] === 'G81 X15.000 Y15.000 Z-2 R1 F100' && canned[2] === 'X25.000 Y15.000', 'program: drilling holes move, their depth and retract stay', canned);
  // Odd text: never throws.
  const chars = 'GXYZIJKRFSMT0123456789.-+ ()%;#[]\n\t\r';
  let thrown = 0;
  for (let k = 0; k < 2000; k++) {
    let s = ''; const n = (rnd() * 60) | 0; for (let i = 0; i < n; i++) s += chars[(rnd() * chars.length) | 0];
    const t = { rot: (rnd() - 0.5) * 720, tx: (rnd() - 0.5) * 1000, ty: (rnd() - 0.5) * 1000 };
    const a = safe(() => SCV.moveProgram(s, t)), b = safe(() => SCV.programLines(s, {}));
    if (a.err || b.err || (a.v && !a.v.error && /NaN|Infinity/.test(a.v.text))) thrown++;
  }
  check(thrown === 0, 'program: 2000 random scraps of G-code never throw and never write NaN', thrown);
}

// ---- files --------------------------------------------------------------------------------------
{
  const p = [{ pts: [[0, 0], [10, 0], [10, 5]], closed: true }, { pts: [[1, 1], [2, 2]], closed: false }];
  const d = SCV.dxf(p, [0, 0]), s = SCV.svg(p, [0, 0]);
  check(/SECTION/.test(d) && /EOF\s*$/.test(d) && (d.match(/POLYLINE/g) || []).length === 2, 'files: the DXF has one polyline per outline and ends properly');
  check(/^<\?xml|^<svg/.test(s.trim()) && /viewBox/.test(s) && (s.match(/<path/g) || []).length === 2, 'files: the SVG has one path per outline and a size in mm');
  const e = [safe(() => SCV.dxf([], [0, 0])), safe(() => SCV.svg([], [0, 0]))];
  check(e.every((x) => !x.err && typeof x.v === 'string' && !/NaN|Infinity/.test(x.v)), 'files: no outlines still gives a valid empty file', e);
}

// ---- fixes of 0.8.0 ----
{
  // Climb with a clockwise spindle: the edge that stays is on the right. A part is cut round clockwise, the holes in it
  // and a pocket anticlockwise. Whatever way round the outline was traced.
  const circle = (x, y, r, n, back) => [...Array(n)].map((_, i) => { const a = (back ? -1 : 1) * i * 2 * Math.PI / n; return [x + r * Math.cos(a), y + r * Math.sin(a)]; });
  const bad = []; let seen = 0;
  for (let k = 0; k < 40; k++) for (const climb of [true, false]) for (const side of ['outside', 'inside', 'on']) {
    const part = circle(0, 0, 12 + k % 9, 3 + k % 6, k % 2).map(([x, y]) => [x * (1 + (k % 3) * 0.3), y]), hole = circle(0, 0, 3, 40, k % 4 > 1);
    const loops = SCV.toolLoops([{ pts: part, closed: true }, { pts: hole, closed: true }], side, side === 'on' ? 0 : 1, { climb });
    if (loops.length < 1) bad.push('no loops');
    for (const l of loops) {
      const A = SCV.area(l.pts), big = Math.abs(A) > 60, clockwise = A < 0; seen++;
      // inside: what is cut out is the shape, so its outer edge is the wall of a pocket and the hole an island
      const want = (big === (side !== 'inside')) === climb;
      if (clockwise !== want) bad.push([k, climb, side, big, clockwise]);
    }
  }
  check(bad.length === 0 && seen > 400, 'cut: Climb runs a part clockwise and a hole or pocket anticlockwise, without it the other way round', bad.slice(0, 5));
  // A thin ring: the far edge is close to the path too.
  const ring = SCV.toolLoops([{ pts: circle(0, 0, 10, 60), closed: true }, { pts: circle(0, 0, 8.5, 60, true), closed: true }], 'outside', 1.5, { climb: true }).map((l) => [Math.abs(SCV.area(l.pts)) > 250, SCV.area(l.pts) < 0]);
  check(ring.length === 2 && ring.every(([outer, cw]) => outer === cw), 'cut: Climb is right on a ring thinner than the tool too', ring);

  // A part with a slot hardly wider than the tool: both walls of the slot are beside the path, so one look is not enough.
  const bars = [4.2, 4.6, 5].map((gap) => { const w = 3.2, h = 60, p = [[0, 0], [2 * w + gap, 0], [2 * w + gap, h], [w + gap, h], [w + gap, w], [w, w], [w, h], [0, h]];
    return [true, false].map((climb) => SCV.toolLoops([{ pts: p, closed: true }], 'outside', 2, { climb }).map((l) => [Math.abs(SCV.area(l.pts)) > 300, SCV.area(l.pts) < 0])); });
  check(bars.every(([on, off]) => on.length && off.length && on.every(([, cw]) => cw) && off.every(([, cw]) => !cw)), 'cut: Climb is right round a part with a slot hardly wider than the tool', bars);

  // A long hole hardly wider than the tool, in a plate: both walls are beside the path from end to end.
  const slots = [4.05, 4.06, 4.1, 4.2, 4.5, 5].map((gap) => [true, false].map((climb) => { const l = SCV.toolLoops([{ pts: [[0, 0], [80, 0], [80, 40], [0, 40]], closed: true }, { pts: [[10, 15], [70, 15], [70, 15 + gap], [10, 15 + gap]], closed: true }], 'outside', 2, { climb });
    return l.length === 2 && l.every((x) => (Math.abs(SCV.area(x.pts)) > 1000) === (SCV.area(x.pts) < 0) === climb); }));
  check(slots.every((x) => x[0] && x[1]), 'cut: Climb is right in a long hole hardly wider than the tool', slots);

  // Tabs on small parts.
  const c = { depth: 3, step: 1, feed: 800, plunge: 200, safe: 5, rpm: 18000, tabs: 4, tabW: 4, tabH: 1, tool: 3.175, side: 'outside' };
  const one = (s) => { const l = SCV.toolLoops([{ pts: [[0, 0], [s, 0], [s, s], [0, s]], closed: true }], 'outside', 3.175 / 2, {}), g = SCV.profileGcode(l, [0, 0], c);
    return { over: (g.text.slice(g.text.indexOf('G1 Z-3.000')).match(/G1 Z-2\.000/g) || []).length, head: g.text.split('\n')[1], tabs: g.tabs }; };
  const t15 = one(15), t10 = one(10), t2 = one(1.5);
  check(t15.over === 4 && t15.tabs.fewer === 0 && /4 tabs 4\.000 x 1\.000 mm\)/.test(t15.head), 'tabs: a 15 mm square gets all four', t15);
  check(t10.over === 3 && t10.tabs.fewer === 1 && t10.tabs.none === 0 && /fewer on 1 short path\)/.test(t10.head), 'tabs: a 10 mm square gets the three that fit, and the header says so', t10);
  check(t2.over >= 0 && (t2.tabs.none === 1) === (t2.over === 0), 'tabs: what is too short for any is counted as such', t2);
  const tiny = SCV.profileGcode([{ pts: [[0, 0], [3, 0], [3, 3], [0, 3]], closed: true }], [0, 0], c);
  check(tiny.tabs.none === 1 && /none on 1 path too short for a tab\)/.test(tiny.text) && !/G1 Z-2\.000[\s\S]*G1 Z-2\.000/.test(tiny.text), 'tabs: a 12 mm long path has no room for one: said in the header', tiny.tabs);

  // A move written with variables cannot be turned, also when nothing else is on its line.
  const T = { rot: 90, tx: 10, ty: 0 };
  const refused = ['G90 G0 X0 Y0\nG1 F500\nX#1 Y#2', 'G90 G0 X0 Y0\nx [1+2]', 'G90 G0 X0 Y0\nG2\nI#3'].map((p) => SCV.moveProgram(p, T));
  check(refused.every((x) => x.error && x.line === (/^Line 3/.test(x.error) ? 3 : 2)), 'align: X#1 Y#2 on a line of its own refuses the program, with its line number', refused.map((x) => x.error || 'taken'));
  // Thousands of programs that switch between inch and mm, absolute and relative, and visit machine positions:
  // every place of the turned program is where it belongs, or the program is refused.
  {
    let seed = 7; const R = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
// an own, simple interpreter: end point (mm) of every X/Y move; null when a coordinate is unknown
function run(t){let abs=true,k=1,p=[null,null],out=[];for(const l of t.split('\n')){const c=l.replace(/\([^)]*\)/g,'').replace(/;.*/,'');const w=[...c.matchAll(/([A-Z])\s*([-+]?[\d.]+)/g)].map(m=>[m[1],+m[2]]);const g=w.filter(x=>x[0]==='G').map(x=>x[1]);
 if(g.includes(20))k=25.4;if(g.includes(21))k=1;if(g.includes(90))abs=true;if(g.includes(91))abs=false;
 const X=w.find(x=>x[0]==='X'),Y=w.find(x=>x[0]==='Y');
 if(g.includes(28)){if(!w.some(x=>'XYZ'.includes(x[0])))p=[null,null];continue;}
 if(g.includes(53)){if(X)p[0]=null;if(Y)p[1]=null;continue;}
 if(!X&&!Y)continue;if(abs){if(X)p[0]=X[1]*k;if(Y)p[1]=Y[1]*k;}else{if(X&&p[0]!==null)p[0]+=X[1]*k;if(Y&&p[1]!==null)p[1]+=Y[1]*k;}out.push(p.slice());}return out;}
let bad=0,err=0,ok=0;const ex=[],N=6000;
for(let i=0;i<N;i++){let L=['G21 G90','G0 X'+(R()*100).toFixed(3)+' Y'+(R()*100).toFixed(3)],inch=false;const n=3+Math.floor(R()*12);
 for(let j=0;j<n;j++){const r=R(),f=()=>(inch?(R()*4).toFixed(4):(R()*100).toFixed(3));
  if(r<.08){inch=!inch;L.push(inch?'G20':'G21');}else if(r<.16)L.push(R()<.5?'G90':'G91');else if(r<.2)L.push('G53 G0 X0 Y0');else if(r<.23)L.push('G53 G0 Z-5');else if(r<.25)L.push('G28');else if(r<.6)L.push('G1 X'+f()+' Y'+f()+' F500');else if(r<.8)L.push('X'+f());else L.push('G1 Y'+f()+' (note X5)');}
 const t={rot:R()*360-180,tx:R()*50,ty:R()*50},src=L.join('\n'),m=SCV.moveProgram(src,t);
 if(m.error){err++;continue;}
 const a=run(src),b=run(m.text);const c=Math.cos(t.rot*Math.PI/180),s=Math.sin(t.rot*Math.PI/180);let w=0;
 for(let q=0;q<a.length;q++){if(a[q][0]===null||a[q][1]===null)continue; if(!b[q]||b[q][0]===null||b[q][1]===null||Math.hypot(c*a[q][0]-s*a[q][1]+t.tx-b[q][0],s*a[q][0]+c*a[q][1]+t.ty-b[q][1])>.05){w=1;break;}}
 // a coordinate that is not known in the source may not be used to write a definite place
 for(let q=0;q<a.length&&!w;q++)if((a[q][0]===null)!==(a[q][1]===null)&&b[q]&&b[q][0]!==null&&b[q][1]!==null)w=2;
 if(w){bad++;if(ex.length<2)ex.push([w,src]);}else ok++;}
    check(bad === 0 && ok > 4000 && err > 100, 'align: 6000 programs with inch, mm, relative moves and machine positions are turned right or refused', [ok, err, bad, ex[0] || '']);
  }
  const both = (p) => { const x = SCV.moveProgram(p, T); return x.error ? x.line : x.text.split('\n').pop(); };
  check(both('G21 G90\nG0 X25.4 Y25.4\nG20\nG1 X2') === 'G1 X-0.6063 Y2.0000', 'align: Y is carried over from mm to inch', both('G21 G90\nG0 X25.4 Y25.4\nG20\nG1 X2'));
  check(both('G0 X1 Y1\nG53 G0 X0 Y0\nG1 X5') === 3 && both('G0 X1 Y1\nG28\nG1 X5') === 3 && both('G0 X1 Y1\nG53 G0 Z0\nG1 X5') === 'G1 X9.000 Y5.000' && both('G0 X1 Y1\nG28 Z0\nG1 X5') === 'G1 X9.000 Y5.000', 'align: after a machine position in X or Y both have to be given again; after one in Z not');
  check(['G5 X1 Y1 I0 J1 P0 Q-1', 'G16', 'G51 X2 Y2', 'G65 P1 X1', 'G66 P1'].every((g) => both('G0 X0 Y0\n' + g) === 2), 'align: splines, polar, scaled and macro lines are refused with their line number');
  check(!SCV.moveProgram('G0 X0 Y0\nG5 X1 Y1 I0 J1 P0 Q-1', { rot: 0, tx: 5, ty: 0 }).error, 'align: a spline that is only moved, not turned, is fine');
  const rel = SCV.moveProgram('G90 G0 X0 Y0\nG91\nG1 X30\nG1 Y20', { rot: 0, tx: 5, ty: 7 }).bounds;
  check(JSON.stringify([rel.before, rel.after]) === '[{"x0":0,"y0":0,"x1":30,"y1":20},{"x0":5,"y0":7,"x1":35,"y1":27}]', 'align: relative moves count for the size too', rel);
  const fine = SCV.moveProgram('%\n(X#1 in a comment)\n#1=5\nG90 G0 X0 Y0\nG1 X10 F500\n%', T);
  check(!fine.error && fine.text.split('\n')[2] === '#1=5', 'align: a variable that is only set, a comment and % are left alone', fine.error || '');
  check(JSON.stringify([SCV.otherOffsets('G21 G54\nG0 X1'), SCV.otherOffsets('G55 G0 X1\n(G56)\nG55\ng59.1 x2'), SCV.otherOffsets('G5 X1')]) === '[[],["G55","G59.1"],[]]', 'align: the work offsets a program names, other than G54', [SCV.otherOffsets('G55 G0 X1\ng59.1 x2')]);
}

console.log('\n' + (count - fails) + ' of ' + count + ' vision unit checks passed.');
process.exit(fails ? 1 : 0);
