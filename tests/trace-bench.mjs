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
// One picture of case k with the camera over m.
function picture(k, m) {
  const { w, h } = lens, d = new Uint8Array(w * h);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    let s = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const p = SCV.pixToMm(lens, u + (i + 0.5) / 2 - 0.5, v + (j + 0.5) / 2 - 0.5, 1), X = m.x + p[0], Y = m.y + p[1];
      let val;
      if (inPart(X, Y)) val = k.part + (k.partGrain ? grain(X * 1.3, Y * 0.7, k.partGrain) : 0);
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
    val += gauss() * (k.noise || 1.5);
    d[v * w + u] = Math.max(0, Math.min(255, Math.round(val)));
  }
  return { w, h, d };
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
  { name: 'a dim, very grainy picture (little light)', part: 90, bed: 140, noise: 16, limit: { mean: 0.12, max: 0.5 } },
  { name: 'everything at once: grain, light, glare, noise', part: 80, bed: 170, grain: 14, partGrain: 6, vignette: 0.45, slope: 0.2, glare: 40, noise: 6, limit: { mean: 0.15, max: 0.6 } }
];

// Traces one case as the Trace page does: one picture, the outlines as the page would show them.
export function runCase(k, opt = {}) {
  seed = 11;
  const m = { x: C[0] + 3, y: C[1] - 2 }, v = { wx: lens.w * 0.07, hy: lens.h * 0.07 };
  // One picture, or four round the part (as the Trace page takes an area: 3 % of each edge left out).
  const at = k.grid ? [[-22, -13], [22, -13], [22, 13], [-22, 13]].map(([dx, dy]) => ({ x: m.x + dx, y: m.y + dy })) : [m];
  const x0 = Math.min(...at.map((p) => p.x)), x1 = Math.max(...at.map((p) => p.x)), y0 = Math.min(...at.map((p) => p.y)), y1 = Math.max(...at.map((p) => p.y));
  const mos = SCV.mosaic(x0 - v.wx * 0.55, y0 - v.hy * 0.55, x1 + v.wx * 0.55, y1 + v.hy * 0.55, SCV.mmPerPixel(lens));
  for (const p of at) SCV.mosaicAdd(mos, picture(k, p), lens, [p.x, p.y], 1, k.grid ? 0.03 : 0);
  const map = SCV.mosaicDone(mos);
  const t0 = Date.now();
  const r = SCV.trace(map, Object.assign({ dark: opt.dark !== undefined ? opt.dark : !k.light, minArea: 2 }, opt.trace || {}));
  const ms = Date.now() - t0;
  return Object.assign(score(r.paths), { ms, level: r.level, dark: r.dark });
}
// Scores: how far the traced lines are from the true outline (mean and worst, in mm), how much of the true
// outline has a traced line within 0.3 mm, and how many closed outlines are not part of the true one.
export function score(paths) {
  const closed = paths.filter((p) => p.closed);
  let n = 0, sum = 0, max = 0, extra = 0;
  for (const p of closed) {
    const ds = p.pts.map(trueDist), far = ds.filter((d) => d > 1).length / ds.length;
    if (far > 0.5) { extra++; continue; }
    for (const d of ds) { sum += d; n++; if (d > max) max = d; }
  }
  // The true outline, a point every 0.5 mm: is a traced line near?
  const truth = [];
  for (let i = 0; i < PART.length; i++) { const A = PART[i], B = PART[(i + 1) % PART.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]); for (let s = 0; s < L; s += 0.5) truth.push([A[0] + (B[0] - A[0]) * s / L, A[1] + (B[1] - A[1]) * s / L]); }
  for (let a = 0; a < 2 * Math.PI; a += 0.5 / HOLE.r) truth.push([HOLE.at[0] + HOLE.r * Math.cos(a), HOLE.at[1] + HOLE.r * Math.sin(a)]);
  const kept = closed.filter((p) => p.pts.map(trueDist).filter((d) => d > 1).length / p.pts.length <= 0.5);
  const covered = truth.filter((P) => kept.some((p) => polyDist(P, p.pts) < 0.3)).length / truth.length;
  return { mean: n ? sum / n : Infinity, max: n ? max : Infinity, covered, extra, outlines: closed.length };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  let fails = 0;
  for (const k of CASES) {
    const r = runCase(k);
    const ok = r.mean <= k.limit.mean && r.max <= k.limit.max && r.covered >= 0.98 && r.extra === 0;
    if (!ok) fails++;
    console.log((ok ? 'ok   ' : 'FAIL ') + k.name.padEnd(50) + ' mean ' + r.mean.toFixed(3) + ' mm, worst ' + r.max.toFixed(3) + ' mm, outline found ' + (r.covered * 100).toFixed(1) + ' %, extra outlines ' + r.extra + ', ' + r.ms + ' ms');
  }
  console.log('\n' + (CASES.length - fails) + ' of ' + CASES.length + ' trace cases within their limits.');
  process.exit(fails ? 1 : 0);
}
