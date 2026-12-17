// Runs every test at once and stops them all after 20 minutes.
// Usage: npm run test:all
import { spawn } from 'node:child_process';
const LIMIT_MS = 20 * 60 * 1000;
const runs = [
  ['script', 'node', ['tests/commands.test.cjs']],
  ['firmware', 'bash', ['tests/firmware/run.sh']],
  ['window', 'node', ['tests/page.test.mjs']],     // ncSender on port 8090
  ['fit', 'node', ['tests/fit.test.mjs']],         // ncSender on port 8091
  ['find', 'node', ['tests/find.test.mjs']],       // ncSender on port 8096
  ['update', 'node', ['tests/update.test.mjs']],   // ncSender on port 8098
  ['ncSender jog', 'node', ['tests/ncjog.test.mjs']], // ncSender on ports 8106 and 8107
  ['second computer', 'node', ['tests/remote.test.mjs']], // ncSender on port 8112
  ['focus', 'node', ['tests/focus.test.mjs']],     // ncSender on port 8114
  ['floating box', 'node', ['tests/float-box.test.mjs']],
  ['camera power', 'node', ['tests/power.test.mjs']],   // ncSender on port 8116
  ['fixes of 0.8.0', 'node', ['tests/fixes.test.mjs']], // ncSender on port 8118
  ['vision maths', 'node', ['tests/vision-unit.test.mjs']],
  ['vision', 'node', ['tests/vision.test.mjs']],   // ncSender on port 8102
  ['vision fit', 'node', ['tests/vision-fit.test.mjs']] // ncSender on port 8104
];
const t0 = Date.now();
// The Vision suites calibrate and trace with many pictures and time each step; on a small computer they
// run after the rest instead of beside nine other browsers, so a busy processor cannot fail them.
const LATER = ['vision', 'vision fit', 'fixes of 0.8.0'];
const run = ([name, cmd, args]) => new Promise((done) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const kill = setTimeout(() => { out += '\nStopped: over 20 minutes.'; p.kill('SIGKILL'); }, LIMIT_MS);
  p.on('close', (code) => {
    clearTimeout(kill);
    const lines = out.trim().split('\n');
    done({ name, ok: code === 0, last: lines[lines.length - 1], fails: lines.filter((l) => /^FAIL|Error/.test(l)).slice(0, 5), s: Math.round((Date.now() - t0) / 1000) });
  });
});
const results = await Promise.all(runs.filter((r) => !LATER.includes(r[0])).map(run));
for (const r of runs.filter((r) => LATER.includes(r[0]))) results.push(await run(r));
for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + ' (' + r.s + ' s): ' + r.last + (r.ok ? '' : '\n     ' + r.fails.join('\n     ')));
console.log('\nAll tests took ' + Math.round((Date.now() - t0) / 1000) + ' s (limit 20 minutes).');
process.exit(results.every((r) => r.ok) ? 0 : 1);
