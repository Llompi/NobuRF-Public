// Compares browser/ with cli/ : meshes per pass and the Touchstone rows.
const fs = require('node:fs'), path = require('node:path');
const read = (d, f) => fs.readFileSync(path.join(__dirname, d, f), 'utf8');
const rows = (t) => t.split('\n').map((l) => l.replace(/!.*/, '').trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/).map(Number));
const b = JSON.parse(read('browser', 'fem_result.json')), c = JSON.parse(read('cli', 'fem_result.json'));
const P = (j) => j.passes.map((p) => `${p.unknowns}/${p.tets}`).join(', ');
const out = {
  samePasses: P(b) === P(c), browserPasses: P(b), cliPasses: P(c),
  browserSeconds: b.seconds, cliSeconds: c.seconds, browserPass0Seconds: b.passes[0].seconds, cliPass0Seconds: c.passes[0].seconds,
  sameSolvedFrequencies: JSON.stringify(b.sweep.solved_ghz) === JSON.stringify(c.sweep.solved_ghz), browserSolves: b.sweep.solves, cliSolves: c.sweep.solves,
};
const rb = rows(read('browser', 's11.s1p')), rc = rows(read('cli', 's11.s1p'));
out.rows = [rb.length, rc.length];
out.sameFrequencies = rb.length === rc.length && rb.every((r, k) => r[0] === rc[k][0]);
if (out.sameFrequencies) {
  let d = 0, at = 0, dc = 0, atc = 0;
  rb.forEach((r, k) => { r.slice(1).forEach((v, i) => { const e = Math.abs(v - rc[k][i + 1]); if (!(e <= d)) { d = e; at = r[0]; } });
    const m = Math.hypot(r[1] - rc[k][1], r[2] - rc[k][2]); if (!(m <= dc)) { dc = m; atc = r[0]; } });
  out.maxAbsDiffReIm = d; out.atGHz = at; out.maxComplexDiff = dc; out.maxComplexDiffAtGHz = atc;
}
const dip = (r) => r.reduce((m, x) => { const s = 20 * Math.log10(Math.hypot(x[1], x[2])); return s < m.dB ? { GHz: x[0], dB: s } : m; }, { dB: Infinity });
out.browserDip = dip(rb); out.cliDip = dip(rc);
console.log(JSON.stringify(out, null, 2)); fs.writeFileSync(path.join(__dirname, 'comparison.json'), JSON.stringify(out, null, 2) + '\n');
