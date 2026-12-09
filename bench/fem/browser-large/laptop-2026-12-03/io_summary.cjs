// Usage: node io_summary.cjs <runDir>...: mean disk read MB/s and GPU % from io.log, per solve step of log.txt, plus RAM minimum.
// Step boundaries come from log.txt seconds after "clicked Solve" in driver.log; io.log has local clock times.
const fs = require('node:fs'), path = require('node:path');
for (const dir of process.argv.slice(2)) {
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).filter(Boolean);
  const click = new Date(read('driver.log').find((l) => l.includes('clicked Solve')).split(' ')[0]);
  const base = new Date(click.getFullYear(), click.getMonth(), click.getDate());
  const io = read('io.log').map((l) => { const m = l.match(/^(\d+):(\d+):(\d+) readMBs (\d+) writeMBs (\d+) cpu (\d+) gpuPct,MHz (\d+), (\d+)/); if (!m) return null; let t = (base.getTime() + ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 - click.getTime()) / 1000; if (t < -60) t += 86400; return { t, read: +m[4], gpu: +m[7] }; }).filter(Boolean);
  const mean = (a, k) => a.length ? Math.round(a.reduce((s, x) => s + x[k], 0) / a.length) : '-';
  console.log(`\n${dir}: ${io.length} samples, mean read ${mean(io, 'read')} MB/s, mean GPU ${mean(io, 'gpu')} %, min free RAM ${Math.round(Math.min(...read('ram.log').map((l) => Number((l.match(/profileDiskMB: (\d+)/) || [])[1])).filter((v) => v > 0)) / 1024)} MB`);
  let prev = 0;
  for (const l of read('log.txt')) { const m = l.match(/^\s*([\d.]+) s\s+(.*)/); if (!m) continue; const t = +m[1]; const s = io.filter((x) => x.t > prev && x.t <= t); if (t - prev > 15) console.log(`${prev.toFixed(0).padStart(6)}-${t.toFixed(0).padEnd(6)} read ${String(mean(s, 'read')).padStart(4)} MB/s gpu ${String(mean(s, 'gpu')).padStart(3)} % (${s.length})  until: ${m[2].slice(0, 70)}`); prev = t; }
}
