// A simulated work bed seen through a simulated camera with a known lens, for the Vision tests.
// The scene is drawn in machine coordinates "where the crosshair would be"; the picture is what the camera
// on the spindle would see with the machine at a given position. The lens model is the plugin's own, with
// numbers the plugin does not know, so a calibration can be checked against the truth.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(path.join(here, '..', 'plugin', 'config.html'), 'utf8');
const code = page.slice(page.indexOf('/* ---- vision begin ---- */'), page.indexOf('/* ---- vision end ---- */'));
export const SCV = new Function(code + '; return SCV;')();
let sharp = null;
for (const p of ['sharp', '/opt/npm-tools/node_modules/sharp']) { try { sharp = require(p); break; } catch (e) { /* next */ } }

// The camera: 1280 x 720, about 0.045 mm per pixel (a 58 x 32 mm view), a little barrel distortion, turned 1.5°,
// slightly tilted. Picture right = machine +X, picture down = machine -Y, as on a typical spindle camera.
export function truthLens(w = 1280, h = 720, o = {}) {
  const s = (o.mmPerPx || 0.045) * w, a = (o.turn ?? 1.5) * Math.PI / 180;
  return { w, h, n: w, cx: w / 2 + 10, cy: h / 2 - 6, k1: -0.08, k2: 0.02, g: [s * Math.cos(a), s * Math.sin(a), s * Math.sin(a), -s * Math.cos(a), 0.004, -0.003] };
}

// The bed: a light board with tags, and a dark plate with a 10 mm hole and a slot, turned 7°.
export function bedScene() {
  const turn = 7 * Math.PI / 180, c = [150, 120];
  const rot = ([x, y]) => [c[0] + x * Math.cos(turn) - y * Math.sin(turn), c[1] + x * Math.sin(turn) + y * Math.cos(turn)];
  const plate = [[-30, -18], [30, -18], [30, 18], [-30, 18]].map(rot);
  return {
    bg: 205,
    plate, turn: 7, centre: c, hole: { at: rot([-12, 4]), d: 10 },
    shapes: [
      { type: 'tag', id: 0, x: 100, y: 100, side: 12, angle: 3 },
      { type: 'tag', id: 5, x: 116, y: 90, side: 12, angle: 3 },
      { type: 'tag', id: 9, x: 205, y: 160, side: 12, angle: -21 },
      { type: 'poly', pts: plate, val: 45 },
      { type: 'circle', x: rot([-12, 4])[0], y: rot([-12, 4])[1], r: 5, val: 205 },
      { type: 'poly', pts: [[8, -10], [20, -10], [20, -4], [8, -4]].map(rot), val: 205 }
    ]
  };
}

function texture(scene, X, Y) {
  for (let i = scene.shapes.length - 1; i >= 0; i--) {
    const sh = scene.shapes[i];
    if (sh.type === 'tag') {
      const a = (sh.angle || 0) * Math.PI / 180, dx = X - sh.x, dy = Y - sh.y;
      const lx = dx * Math.cos(a) + dy * Math.sin(a), ly = -dx * Math.sin(a) + dy * Math.cos(a), cell = sh.side / 8;
      const cx = Math.floor(lx / cell + 4), cy = Math.floor(-ly / cell + 4);
      if (cx >= -1 && cy >= -1 && cx <= 8 && cy <= 8) { sh.grid = sh.grid || SCV.tagGrid(sh.id); return sh.grid[cy + 1][cx + 1] ? 235 : 25; }
    } else if (sh.type === 'circle') {
      if ((X - sh.x) ** 2 + (Y - sh.y) ** 2 <= sh.r * sh.r) return sh.val;
    } else if (sh.type === 'poly') {
      let inside = false; const p = sh.pts;
      for (let a = 0, b = p.length - 1; a < p.length; b = a++) if ((p[a][1] > Y) !== (p[b][1] > Y) && X < (p[b][0] - p[a][0]) * (Y - p[a][1]) / (p[b][1] - p[a][1]) + p[a][0]) inside = !inside;
      if (inside) return sh.val;
    }
  }
  return scene.bg;
}

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
// The grey picture at machine position m (x, y; z for the height: the bed is seen from d0 above at z0).
export function render(scene, lens, m, o = {}) {
  const { w, h } = lens, d = new Uint8Array(w * h), ss = o.ss || 2;
  const scale = o.d0 ? (o.d0 + (m.z - (o.z0 ?? m.z))) / o.d0 : 1;
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    let s = 0;
    for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
      const p = SCV.pixToMm(lens, u + (i + 0.5) / ss - 0.5, v + (j + 0.5) / ss - 0.5, scale);
      s += texture(scene, m.x + p[0], m.y + p[1]);
    }
    d[v * w + u] = Math.max(0, Math.min(255, Math.round(s / (ss * ss) + (rnd() - 0.5) * 4)));
  }
  return { w, h, d };
}
export async function jpeg(g) {
  return sharp(Buffer.from(g.d), { raw: { width: g.w, height: g.h, channels: 1 } }).jpeg({ quality: 95 }).toBuffer();
}
