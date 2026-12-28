// How well Trace finds a part's outline in hard pictures: uneven light, wood grain, noise, low contrast,
// a shadow, a light part on a dark bed. Every picture is drawn from a known scene through the plugin's own
// lens model, so each traced outline is measured against the true one.
// Usage: node tests/trace-bench.mjs            (prints a table; exits 1 if a case is worse than its limit)
import { SCV, truthLens } from './vision-bed.mjs';

const lens = truthLens(1280, 720, { mmPerPx: 0.07 });          // a 90 x 50 mm view, 0.07 mm a pixel
const turn = 7 * Math.PI / 180, C = [150, 120];
const rot = ([x, y]) => [C[0] + x * Math.cos(turn) - y * Math.sin(turn), C[1] + x * Math.sin(turn) + y * Math.cos(turn)];
// The part: an L-shaped plate 50 x 34 mm with a 10 mm hole, turned 7 degrees.
const PART = [[-25, -17], [25, -17], [25, 2], [5, 2], [5, 17], [-25, 17]].map(rot);
const HOLE = { at: rot([-12, 0]), r: 5 };
function insidePoly(p, X, Y) { let c = false; for (let a = 0, b = p.length - 1; a < p.length; b = a++) if ((p[a][1] > Y) !== (p[b][1] > Y) && X < (p[b][0] - p[a][0]) * (Y - p[a][1]) / (p[b][1] - p[a][1]) + p[a][0]) c = !c; return c; }
function inPart(X, Y) { return insidePoly(PART, X, Y) && Math.hypot(X - HOLE.at[0], Y - HOLE.at[1]) > HOLE.r; }
function segDist(P, A, B) { const dx = B[0] - A[0], dy = B[1] - A[1], l = dx * dx + dy * dy, s = l ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l)) : 0; return Math.hypot(P[0] - A[0] - s * dx, P[1] - A[1] - s * dy); }
function polyDist(P, pts, closed = true) { let d = Infinity; for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) d = Math.min(d, segDist(P, pts[i], pts[(i + 1) % pts.length])); return d; }
function trueDist(P) { return Math.min(polyDist(P, PART), Math.abs(Math.hypot(P[0] - HOLE.at[0], P[1] - HOLE.at[1]) - HOLE.r)); }

let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += rnd(); return (s - 3) * Math.SQRT2; };
// The board's grain: stripes along X that wander, with fine noise, in mm (it moves with the board).
function grain(X, Y, amp) {
  const w = Y * 1.7 + Math.sin(X * 0.11) * 2.2 + Math.sin(X * 0.031 + Y * 0.05) * 4;
  return amp * (0.6 * Math.sin(w) + 0.3 * Math.sin(w * 2.3 + 1) + 0.25 * Math.sin(X * 0.9 + Y * 3.1));
}
// One picture of case k with the camera over m: grey, or (k.colour) RGBA with the part and bed in colour.
function picture(k, m) {
  const { w, h } = lens, d = new Uint8Array(w * h), rgba = k.colour ? new Uint8ClampedArray(w * h * 4) : null;
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    let s = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const p = SCV.pixToMm(lens, u + (i + 0.5) / 2 - 0.5, v + (j + 0.5) / 2 - 0.5, 1), X = m.x + p[0], Y = m.y + p[1];
      let val;
      if (k.paper) val = k.bed;
      else if (inPart(X, Y)) val = k.part + (k.partGrain ? grain(X * 1.3, Y * 0.7, k.partGrain) : 0);
      else {
        val = k.bed + (k.grain ? grain(X, Y, k.grain) : 0);
        if (k.shadow) { const sx = X - k.shadow.dx, sy = Y - k.shadow.dy; if (insidePoly(PART, sx, sy)) val -= k.shadow.depth * Math.min(1, polyDist([sx, sy], PART) / 1.2 + 0.2); }
      }
      s += val;
    }
    let val = s / 4;
    // Light: the middle brighter than the corners, and one side brighter than the other (picture pixels).
    const rx = (u - w / 2) / (w / 2), ry = (v - h / 2) / (w / 2);
    if (k.vignette) val *= 1 - k.vignette * (rx * rx + ry * ry);
    if (k.slope) val *= 1 + k.slope * rx;
    if (k.glare) val += k.glare * Math.exp(-((rx + 0.25) ** 2 + (ry - 0.1) ** 2) / 0.02);
    if (rgba) {
      // The same light on a coloured part and bed: the part's colour where the part is.
      const p = SCV.pixToMm(lens, u, v, 1), col = !k.paper && inPart(m.x + p[0], m.y + p[1]) ? k.colour.part : k.colour.bed, f = val / 128;
      for (let c = 0; c < 3; c++) rgba[(v * w + u) * 4 + c] = Math.round(col[c] * f + gauss() * (k.noise || 1.5));
      rgba[(v * w + u) * 4 + 3] = 255;
      continue;
    }
    val += gauss() * (k.noise || 1.5);
    d[v * w + u] = Math.max(0, Math.min(255, Math.round(val)));
  }
  return rgba ? SCV.channels(rgba, w, h) : { w, h, d };
}

export const CASES = [
  { name: 'clean: dark part on a light bed', part: 50, bed: 200, limit: { mean: 0.05, max: 0.25 } },
  { name: 'uneven light: dark corners, one side brighter', part: 60, bed: 190, vignette: 0.55, slope: 0.3, noise: 3, limit: { mean: 0.08, max: 0.35 } },
  { name: 'wood grain and noise', part: 70, bed: 175, grain: 18, noise: 6, limit: { mean: 0.1, max: 0.45 } },
  { name: 'low contrast and uneven light', part: 125, bed: 165, vignette: 0.4, slope: 0.15, noise: 4, limit: { mean: 0.1, max: 0.45 } },
  { name: 'a soft shadow beside the part', part: 70, bed: 190, shadow: { dx: 1.6, dy: -1.2, depth: 45 }, noise: 3, limit: { mean: 0.15, max: 0.9 } },
  { name: 'light part on a dark bed', part: 210, bed: 70, noise: 3, light: true, limit: { mean: 0.05, max: 0.25 } },
  { name: 'a deep shadow, almost as dark as the part', part: 60, bed: 200, shadow: { dx: 1.6, dy: -1.2, depth: 95 }, noise: 3, limit: { mean: 0.15, max: 0.9 } },
  { name: '4 pictures put together, each with dark corners', part: 60, bed: 190, vignette: 0.5, slope: 0.2, noise: 4, grid: true, limit: { mean: 0.1, max: 0.45 } },
  { name: 'a dim, very grainy picture (little light)', part: 90, bed: 140, noise: 16, noShapes: true, limit: { mean: 0.12, max: 0.5 } },
  // A red part on a green-grey board, both equally bright: brightness alone sees nothing.
  { name: 'a part as bright as the bed, but red on green', dark: 'auto', part: 128, bed: 128, vignette: 0.3, noise: 3, colour: { part: [205, 95, 85], bed: [100, 150, 110] }, limit: { mean: 0.1, max: 0.45 } },
  // Light falling to a fifth in one corner and a weak part: evened out first with a picture of white paper.
  { name: 'very dark corners, low contrast, light evened out', part: 140, bed: 175, vignette: 0.6, slope: 0.25, noise: 3, flat: true, limit: { mean: 0.1, max: 0.45 } },
  { name: 'everything at once: grain, light, glare, noise', part: 80, bed: 170, grain: 14, partGrain: 6, vignette: 0.45, slope: 0.2, glare: 40, noise: 6, limit: { mean: 0.15, max: 0.6 } }
];

// Traces one case as the Trace page does: one picture, the outlines as the page would show them.
export function runCase(k, opt = {}) {
  seed = 11;
  let picked = null;
  const m = { x: C[0] + 3, y: C[1] - 2 }, v = { wx: lens.w * 0.07, hy: lens.h * 0.07 };
  // One picture, or four round the part (as the Trace page takes an area: 3 % of each edge left out).
  const at = k.grid ? [[-22, -13], [22, -13], [22, 13], [-22, 13]].map(([dx, dy]) => ({ x: m.x + dx, y: m.y + dy })) : [m];
  const x0 = Math.min(...at.map((p) => p.x)), x1 = Math.max(...at.map((p) => p.x)), y0 = Math.min(...at.map((p) => p.y)), y1 = Math.max(...at.map((p) => p.y));
  const mos = SCV.mosaic(x0 - v.wx * 0.55, y0 - v.hy * 0.55, x1 + v.wx * 0.55, y1 + v.hy * 0.55, SCV.mmPerPixel(lens));
  // The light from a picture of white paper, when the case asks for it (as Even out the light does).
  const flat = k.flat ? SCV.flatFrom(picture({ paper: true, bed: 235, vignette: k.vignette, slope: k.slope, noise: 2 }, m)) : null;
  if (k.flat && typeof flat === 'string') throw new Error(flat);
  let map;
  if (k.colour) {
    // Brightness and the two colour pictures, each its own map; the clearest one is traced.
    const ms = ['L', 'A', 'B'].map(() => SCV.mosaic(x0 - v.wx * 0.55, y0 - v.hy * 0.55, x1 + v.wx * 0.55, y1 + v.hy * 0.55, SCV.mmPerPixel(lens)));
    for (const p of at) { const ch = picture(k, p); ['L', 'A', 'B'].forEach((c, i) => SCV.mosaicAdd(ms[i], ch[c], lens, [p.x, p.y], 1, k.grid ? 0.03 : 0)); }
    const pick = SCV.bestMap(ms.map(SCV.mosaicDone));
    map = pick.map; picked = pick.i;
  } else {
    for (const p of at) SCV.mosaicAdd(mos, flat ? SCV.applyFlat(picture(k, p), flat) : picture(k, p), lens, [p.x, p.y], 1, k.grid ? 0.03 : 0);
    map = SCV.mosaicDone(mos);
  }
  const t0 = Date.now();
  const r = SCV.trace(map, Object.assign({ dark: opt.dark !== undefined ? opt.dark : k.dark !== undefined ? k.dark : !k.light, minArea: 2 }, opt.trace || {}));
  const ms = Date.now() - t0;
  return Object.assign(score(r.paths), { ms, level: r.level, dark: r.dark, picked });
}
// Scores: how far the traced lines are from the true outline (mean and worst, in mm), how much of the true
// outline has a traced line within 0.3 mm, and how many closed outlines are not part of the true one.
export function score(paths) {
  const closed = paths.filter((p) => p.closed);
  let n = 0, sum = 0, max = 0, extra = 0;
  // Points every 0.25 mm along each traced line (its corners alone would hide a line that cuts across).
  const along = (pts) => { const out = []; for (let i = 0; i < pts.length; i++) { const A = pts[i], B = pts[(i + 1) % pts.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]); for (let t = 0; t < L; t += 0.25) out.push([A[0] + (B[0] - A[0]) * t / L, A[1] + (B[1] - A[1]) * t / L]); } return out; };
  for (const p of closed) {
    const ds = along(p.pts).map(trueDist), far = ds.filter((d) => d > 1).length / ds.length;
    if (far > 0.5) { extra++; continue; }
    for (const d of ds) { sum += d; n++; if (d > max) max = d; }
  }
  // The true outline, a point every 0.5 mm: is a traced line near?
  const truth = [];
  for (let i = 0; i < PART.length; i++) { const A = PART[i], B = PART[(i + 1) % PART.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]); for (let s = 0; s < L; s += 0.5) truth.push([A[0] + (B[0] - A[0]) * s / L, A[1] + (B[1] - A[1]) * s / L]); }
  for (let a = 0; a < 2 * Math.PI; a += 0.5 / HOLE.r) truth.push([HOLE.at[0] + HOLE.r * Math.cos(a), HOLE.at[1] + HOLE.r * Math.sin(a)]);
  const kept = closed.filter((p) => p.pts.map(trueDist).filter((d) => d > 1).length / p.pts.length <= 0.5);
  const covered = truth.filter((P) => kept.some((p) => polyDist(P, p.pts) < 0.3)).length / truth.length;
  // Straight lines and arcs: the L-shape as 6 lines with sharp corners, the hole as one 10 mm circle.
  const part = kept.find((p) => p.depth === 0), hole = kept.find((p) => p.depth === 1);
  const segs = (p) => (p && p.segs ? p.segs.map((g) => g.t).join(',') : 'none');
  const circle = hole && hole.segs && hole.segs.length === 1 && hole.segs[0].t === 'circle' ? hole.segs[0] : null;
  const shapes = segs(part) === 'line,line,line,line,line,line' && !!circle && Math.abs(circle.r - HOLE.r) < 0.03 && Math.hypot(circle.c[0] - HOLE.at[0], circle.c[1] - HOLE.at[1]) < 0.03;
  // How far the part's corners are from the true corners.
  let cornerErr = Infinity;
  if (part && part.segs && segs(part) === 'line,line,line,line,line,line') cornerErr = Math.max(...PART.map((C) => Math.min(...part.segs.map((g) => Math.hypot(g.a[0] - C[0], g.a[1] - C[1])))));
  return { mean: n ? sum / n : Infinity, max: n ? max : Infinity, covered, extra, outlines: closed.length, shapes, shapeText: segs(part) + ' / ' + segs(hole), cornerErr };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  let fails = 0;
  for (const k of CASES) {
    const r = runCase(k);
    // Every case but the very noisy one has to come out as lines and arcs, with corners within 0.05 mm.
    const ok = r.mean <= k.limit.mean && r.max <= k.limit.max && r.covered >= 0.98 && r.extra === 0 && (k.noShapes || (r.shapes && r.cornerErr < 0.05));
    if (!ok) fails++;
    console.log((ok ? 'ok   ' : 'FAIL ') + k.name.padEnd(50) + ' mean ' + r.mean.toFixed(3) + ' mm, worst ' + r.max.toFixed(3) + ' mm, outline found ' + (r.covered * 100).toFixed(1) + ' %, extra ' + r.extra + ', ' + (r.shapes ? '6 lines + circle, corners ' + r.cornerErr.toFixed(3) + ' mm' : 'shapes: ' + r.shapeText) + ', ' + r.ms + ' ms');
  }
  console.log('\n' + (CASES.length - fails) + ' of ' + CASES.length + ' trace cases within their limits.');
  process.exit(fails ? 1 : 0);
}
