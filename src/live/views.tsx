/**
 * The views a Live screen is built from. Each reads the patch from the store
 * and redraws from the closed-form estimate (patch_estimate.ts), so dragging
 * never waits on the model or a solver. Every view says it is an estimate.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import * as THREE from 'three';
import { bestMatchGHz, farField, fieldMap, sweep, type FieldMap } from './patch_estimate';
import { geometryKey, lengthForGHz, live, useLive } from './store';
import { estimateClaim } from './claims';

/** Magma-like ramp for magnitudes (data colors may be warm; interface accents stay cool). */
const RAMP: Array<[number, [number, number, number]]> = [
  [0, [4, 4, 12]], [0.25, [60, 18, 110]], [0.5, [150, 40, 120]], [0.75, [240, 100, 80]], [1, [252, 240, 170]],
];
/** Diverging ramp for signed fields: blue, black, warm. */
const DIVERGING: Array<[number, [number, number, number]]> = [
  [0, [98, 205, 232]], [0.5, [11, 11, 12]], [1, [240, 160, 80]],
];
function ramp(stops: typeof RAMP, t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const u = (x - t0) / (t1 - t0);
      return [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u];
    }
  }
  return stops[stops.length - 1][1];
}

/**
 * The frequency the field views show: the estimated resonance, which moves as
 * the patch is shaped. The target is marked on the chart and in the readout.
 */
function useViewGHz(): number {
  return useLive((s) => s.model.f10GHz);
}

export function EstimateTag({ children }: { children?: string }) {
  return <span className="estimate-tag" title={estimateClaim()}>{children ?? 'Estimate'}</span>;
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="panel">
      <header><h2>{title}</h2><EstimateTag /></header>
      {children}
      {note && <p className="panel-note">{note}</p>}
    </section>
  );
}

// ----------------------------------------------------------------- field maps

function drawMap(canvas: HTMLCanvasElement, map: FieldMap, kind: 'current' | 'near', l: number, w: number) {
  const ctx = canvas.getContext('2d')!;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  // The map spans the effective cavity; fit it with the physical patch outlined inside.
  const spanX = map.x1Mm - map.x0Mm, spanY = map.y1Mm - map.y0Mm;
  const scale = Math.min((width * 0.86) / spanX, (height * 0.86) / spanY);
  const ox = (width - spanX * scale) / 2, oy = (height - spanY * scale) / 2;
  const img = ctx.createImageData(map.nx, map.ny);
  for (let iy = 0; iy < map.ny; iy++) {
    for (let ix = 0; ix < map.nx; ix++) {
      const k = iy * map.nx + ix;
      const [r, g, b] = kind === 'current' ? ramp(RAMP, map.j[k]) : ramp(DIVERGING, 0.5 + 0.5 * map.ezSigned[k]);
      const o = ((map.ny - 1 - iy) * map.nx + ix) * 4;
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
  }
  const tmp = document.createElement('canvas');
  tmp.width = map.nx; tmp.height = map.ny;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(tmp, ox, oy, spanX * scale, spanY * scale);
  // Physical patch outline.
  const px = ox + (0 - map.x0Mm) * scale, py = oy + (map.y1Mm - w / 2) * scale;
  ctx.strokeStyle = 'rgba(233,235,239,0.85)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(px, py, l * scale, w * scale);
  ctx.setLineDash([]);
  if (kind === 'current') {
    // Arrows along Re J at phase 0, on a coarse grid.
    ctx.strokeStyle = 'rgba(11,11,12,0.75)';
    ctx.fillStyle = 'rgba(11,11,12,0.75)';
    const step = Math.max(6, Math.round(map.nx / 10));
    for (let iy = Math.floor(step / 2); iy < map.ny; iy += step) {
      for (let ix = Math.floor(step / 2); ix < map.nx; ix += step) {
        const k = iy * map.nx + ix;
        const mag = Math.hypot(map.jx[k], map.jy[k]);
        if (mag < 0.15) continue;
        const cx = ox + ((ix + 0.5) / map.nx) * spanX * scale;
        const cy = oy + (1 - (iy + 0.5) / map.ny) * spanY * scale;
        const len = 9 * Math.min(1, mag) + 3;
        const ux = map.jx[k] / mag, uy = -map.jy[k] / mag;
        ctx.beginPath();
        ctx.moveTo(cx - ux * len, cy - uy * len);
        ctx.lineTo(cx + ux * len, cy + uy * len);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx + ux * len, cy + uy * len);
        ctx.lineTo(cx + ux * len - ux * 4 - uy * 3, cy + uy * len - uy * 4 + ux * 3);
        ctx.lineTo(cx + ux * len - ux * 4 + uy * 3, cy + uy * len - uy * 4 - ux * 3);
        ctx.fill();
      }
    }
  }
}

function FieldCanvas({ kind }: { kind: 'current' | 'near' }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const model = useLive((s) => s.model);
  const fGHz = useViewGHz();
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const t0 = performance.now();
    const map = fieldMap(model, fGHz, 72, 72);
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    drawMap(canvas, map, kind, model.geometry.lMm, model.geometry.wMm);
    live.setEstimateMs(performance.now() - t0);
  }, [model, fGHz, kind]);
  return <canvas ref={ref} className="field-canvas" role="img" aria-label={kind === 'current' ? 'Estimated surface current on the patch' : 'Estimated electric field under the patch'} />;
}

export function CurrentMap() {
  const f = useViewGHz();
  return (
    <Panel title={`Surface current at ${f.toFixed(2)} GHz`} note="Brighter is more current. Arrows show which way it flows at one instant.">
      <FieldCanvas kind="current" />
    </Panel>
  );
}

export function NearField() {
  const f = useViewGHz();
  return (
    <Panel title={`Field under the patch at ${f.toFixed(2)} GHz`} note="Blue and warm are opposite signs. The strong edges are the ones that radiate.">
      <FieldCanvas kind="near" />
    </Panel>
  );
}

// ------------------------------------------------------------------ far field

export function FarField({ view }: { view?: '3d' | 'cuts' }) {
  const model = useLive((s) => s.model);
  const fGHz = useViewGHz();
  const ff = useMemo(() => farField(model, fGHz, 46, 72), [model, fGHz]);
  return (
    <Panel title={`Radiation pattern at ${fGHz.toFixed(2)} GHz`} note={`Peak ${ff.peakDbi.toFixed(1)} dBi at ${ff.peakThetaDeg.toFixed(0)}° from broadside, over an infinite ground.`}>
      {view === 'cuts' ? <PatternCuts ff={ff} /> : <Lobe ff={ff} />}
    </Panel>
  );
}

type FF = ReturnType<typeof farField>;

function Lobe({ ff }: { ff: FF }) {
  const host = useRef<HTMLDivElement>(null);
  const three = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; mesh: THREE.Mesh | null } | null>(null);
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    camera.position.set(2.6, -2.6, 2.2);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0.3);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(1.1, 64), new THREE.MeshBasicMaterial({ color: 0x1b1f26, transparent: true, opacity: 0.9 }));
    scene.add(ground);
    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(2, -1, 3);
    scene.add(sun);
    el.appendChild(renderer.domElement);
    three.current = { renderer, scene, camera, mesh: null };
    let spin = 0;
    let raf = 0;
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tick = () => {
      if (!reduce) spin += 0.003;
      scene.rotation.z = spin;
      renderer.render(scene, camera);
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); el.removeChild(renderer.domElement); };
  }, []);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    if (t.mesh) { t.scene.remove(t.mesh); t.mesh.geometry.dispose(); }
    const { nTheta, nPhi, dBi, peakDbi } = ff;
    const floor = peakDbi - 30;
    const positions: number[] = [];
    const colors: number[] = [];
    for (let ip = 0; ip <= nPhi; ip++) {
      const phi = (2 * Math.PI * ip) / nPhi;
      for (let it = 0; it < nTheta; it++) {
        const theta = ((Math.PI / 2) * it) / (nTheta - 1);
        const d = dBi[(ip % nPhi) * nTheta + it];
        const r = Math.max(0, (d - floor) / (peakDbi - floor));
        positions.push(r * Math.sin(theta) * Math.cos(phi), r * Math.sin(theta) * Math.sin(phi), r * Math.cos(theta));
        const [cr, cg, cb] = ramp(RAMP, 0.1 + 0.9 * r * r);
        colors.push(cr / 255, cg / 255, cb / 255);
      }
    }
    const index: number[] = [];
    for (let ip = 0; ip < nPhi; ip++) {
      for (let it = 0; it < nTheta - 1; it++) {
        const a = ip * nTheta + it, b = (ip + 1) * nTheta + it;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    t.scene.add(mesh);
    t.mesh = mesh;
  }, [ff]);
  return <div ref={host} className="lobe" role="img" aria-label={`Estimated 3D radiation pattern, peak ${ff.peakDbi.toFixed(1)} dBi`} />;
}

function PatternCuts({ ff }: { ff: FF }) {
  const size = 220, c = size / 2, rMax = c - 14;
  const floor = ff.peakDbi - 30;
  const path = (phiIndex: number) => {
    const pts: string[] = [];
    const side = (ip: number, sign: number) => {
      for (let it = 0; it < ff.nTheta; it++) {
        const theta = ((Math.PI / 2) * it) / (ff.nTheta - 1);
        const r = (Math.max(0, ff.dBi[ip * ff.nTheta + it] - floor) / (ff.peakDbi - floor)) * rMax;
        pts.push(`${(c + sign * r * Math.sin(theta)).toFixed(1)},${(c - r * Math.cos(theta)).toFixed(1)}`);
      }
    };
    const opposite = (phiIndex + ff.nPhi / 2) % ff.nPhi;
    side(opposite, -1);
    pts.reverse();
    side(phiIndex, 1);
    return pts.join(' ');
  };
  return (
    <svg viewBox={`0 0 ${size} ${size / 2 + 20}`} className="cuts" role="img" aria-label="Estimated E-plane and H-plane cuts">
      {[1, 2, 3].map((k) => <path key={k} d={`M ${c - (rMax * k) / 3} ${c} A ${(rMax * k) / 3} ${(rMax * k) / 3} 0 0 1 ${c + (rMax * k) / 3} ${c}`} className="grid" />)}
      <line x1={c - rMax} y1={c} x2={c + rMax} y2={c} className="grid" />
      <polyline points={path(0)} className="cut e" />
      <polyline points={path(ff.nPhi / 4)} className="cut h" />
      <text x={6} y={size / 2 + 16} className="legend e">E-plane</text>
      <text x={size - 60} y={size / 2 + 16} className="legend h">H-plane</text>
    </svg>
  );
}

// ---------------------------------------------------------------- return loss

export function ReturnLoss({ fMinGHz, fMaxGHz }: { fMinGHz?: number; fMaxGHz?: number }) {
  const model = useLive((s) => s.model);
  const target = useLive((s) => s.targetGHz);
  const check = useLive((s) => s.check);
  // The model's range is kept only while it still holds the resonance; after a drag
  // moves the patch out of it, the chart follows the patch.
  const asked = fMinGHz !== undefined && fMaxGHz !== undefined && fMaxGHz > fMinGHz && model.f10GHz >= fMinGHz && model.f10GHz <= fMaxGHz;
  const lo = asked ? fMinGHz : model.f10GHz * 0.8;
  const hi = asked ? fMaxGHz : model.f10GHz * 1.2;
  const geometryNow = useLive((s) => geometryKey(s.geometry));
  const sw = useMemo(() => sweep(model, lo, hi, 241), [model, lo, hi]);
  const W = 420, H = 180, padL = 34, padB = 22, padT = 8, padR = 18;
  const yMin = -30;
  const x = (f: number) => padL + ((f - lo) / (hi - lo)) * (W - padL - padR);
  const y = (db: number) => padT + (Math.max(yMin, Math.min(0, db)) / yMin) * (H - padT - padB);
  const line = Array.from(sw.fGHz, (f, i) => `${x(f).toFixed(1)},${y(sw.s11Db[i]).toFixed(1)}`).join(' ');
  const solved = check.status === 'done' && check.geometryKey === geometryNow ? check.fGHz.map((f, i) => (f >= lo && f <= hi ? `${x(f).toFixed(1)},${y(check.s11Db[i]).toFixed(1)}` : null)).filter(Boolean).join(' ') : null;
  let minDb = 0, minF = lo;
  sw.s11Db.forEach((d, i) => { if (d < minDb) { minDb = d; minF = sw.fGHz[i]; } });
  return (
    <Panel title="Match at the probe (|S11|, 50 Ω)" note={`Deepest ${minDb.toFixed(1)} dB at ${minF.toFixed(3)} GHz.${solved ? ' Dashed: NobuRF solve.' : ''}`}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`Estimated return loss, deepest ${minDb.toFixed(1)} dB at ${minF.toFixed(3)} GHz`}>
        {[0, -10, -20, -30].map((d) => (
          <g key={d}><line x1={padL} x2={W - padR} y1={y(d)} y2={y(d)} className="grid" /><text x={padL - 6} y={y(d) + 4} className="axis" textAnchor="end">{d}</text></g>
        ))}
        {[lo, (lo + hi) / 2, hi].map((f) => <text key={f} x={x(f)} y={H - 6} className="axis" textAnchor="middle">{f.toFixed(2)}</text>)}
        {target && target >= lo && target <= hi && <line x1={x(target)} x2={x(target)} y1={padT} y2={H - padB} className="target" />}
        <polyline points={line} className="trace estimate" />
        {solved && <polyline points={solved} className="trace solved" />}
      </svg>
    </Panel>
  );
}

// ------------------------------------------------------------------- readout

export function Readout() {
  const model = useLive((s) => s.model);
  const target = useLive((s) => s.targetGHz);
  const ms = useLive((s) => s.lastEstimateMs);
  const ff = useMemo(() => farField(model, model.f10GHz, 24, 36), [model]);
  const g = model.geometry;
  const hOverLambda = (g.hMm * model.f10GHz * Math.sqrt(g.epsR)) / 299.792458;
  const rows: Array<[string, string]> = [
    ['Resonance (peak resistance)', `${model.f10GHz.toFixed(3)} GHz`],
    ['Best match (deepest |S11|)', `${bestMatchGHz(model).toFixed(3)} GHz`],
    ['Bandwidth (Q)', `about ${((100 / model.qTotal) * 0.707).toFixed(1)} % (Q ${model.qTotal.toFixed(0)})`],
    ['Peak directivity', `${ff.peakDbi.toFixed(1)} dBi`],
    ['Board thickness', `${hOverLambda.toFixed(3)} λ in the substrate`],
  ];
  if (target) rows.unshift(['Target', `${target.toFixed(3)} GHz (${(((model.f10GHz - target) / target) * 100).toFixed(1)} % off)`]);
  return (
    <Panel title="What the estimate says" note={estimateClaim(hOverLambda)}>
      <dl className="readout">
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="number">{v}</dd></div>)}
      </dl>
      {ms !== null && <p className="timing number">Redrawn in {ms.toFixed(0)} ms, no solver involved</p>}
    </Panel>
  );
}

// -------------------------------------------------------------- patch editor

const SLIDERS: Array<{ key: 'lMm' | 'wMm' | 'hMm' | 'epsR' | 'feedXMm'; label: string; min: number; max: number; step: number; unit: string }> = [
  { key: 'lMm', label: 'Length L', min: 4, max: 120, step: 0.1, unit: 'mm' },
  { key: 'wMm', label: 'Width W', min: 4, max: 160, step: 0.1, unit: 'mm' },
  { key: 'hMm', label: 'Substrate h', min: 0.2, max: 6.4, step: 0.01, unit: 'mm' },
  { key: 'epsR', label: 'Permittivity εr', min: 1, max: 12, step: 0.01, unit: '' },
  { key: 'feedXMm', label: 'Probe inset', min: 0.5, max: 60, step: 0.1, unit: 'mm' },
];

export function PatchEditor() {
  const g = useLive((s) => s.geometry);
  const model = useLive((s) => s.model);
  const target = useLive((s) => s.targetGHz);
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<null | 'l' | 'w' | 'feed'>(null);
  const span = Math.max(g.lMm, g.wMm) * 1.35;
  const S = 260, scale = S / span, cx = S / 2, cy = S / 2;
  const px = (mm: number) => cx + (mm - g.lMm / 2) * scale; // x along L, patch from 0 to L
  const py = (mm: number) => cy - mm * scale; // y offset from centerline
  const toMm = (e: ReactPointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * S, sy = ((e.clientY - r.top) / r.height) * S;
    return { x: (sx - cx) / scale + g.lMm / 2, y: (cy - sy) / scale };
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag) return;
    const p = toMm(e);
    // Dragging the far edge changes L about the near (x = 0) edge, so the view recenters.
    if (drag === 'l') live.setGeometry({ lMm: Math.max(2, p.x) });
    if (drag === 'w') live.setGeometry({ wMm: Math.max(2, 2 * Math.abs(p.y)) });
    if (drag === 'feed') live.setGeometry({ feedXMm: p.x, feedYMm: p.y });
  };
  const snap = target ? lengthForGHz(g, target) : null;
  return (
    <section className="panel editor">
      <header><h2>Patch</h2><span className="hint">Drag an edge or the probe</span></header>
      <svg ref={svg} viewBox={`0 0 ${S} ${S}`} className="editor-svg" onPointerMove={move} onPointerUp={() => setDrag(null)} onPointerLeave={() => setDrag(null)} role="group" aria-label="Patch top view">
        <rect x={px(0)} y={py(g.wMm / 2)} width={g.lMm * scale} height={g.wMm * scale} className="copper" />
        <line x1={px(0)} x2={px(0)} y1={py(g.wMm / 2)} y2={py(-g.wMm / 2)} className="radiating" />
        <line x1={px(g.lMm)} x2={px(g.lMm)} y1={py(g.wMm / 2)} y2={py(-g.wMm / 2)} className="radiating handle" onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); setDrag('l'); }} />
        <line x1={px(0)} x2={px(g.lMm)} y1={py(g.wMm / 2)} y2={py(g.wMm / 2)} className="side handle" onPointerDown={() => setDrag('w')} />
        <circle cx={px(g.feedXMm)} cy={py(g.feedYMm)} r={6} className="probe handle" onPointerDown={() => setDrag('feed')} />
        <text x={px(g.lMm / 2)} y={py(-g.wMm / 2) + 16} className="dim" textAnchor="middle">L {g.lMm.toFixed(1)} mm</text>
        <text x={px(g.lMm) + 10} y={cy} className="dim" transform={`rotate(90 ${px(g.lMm) + 10} ${cy})`} textAnchor="middle">W {g.wMm.toFixed(1)} mm</text>
      </svg>
      <div className="sliders">
        {SLIDERS.map((s) => (
          <label key={s.key}>
            <span>{s.label}</span>
            <input type="range" min={s.min} max={s.key === 'feedXMm' ? g.lMm / 2 : s.max} step={s.step} value={g[s.key]} onChange={(e) => live.setGeometry({ [s.key]: Number(e.target.value) })} />
            <output className="number">{g[s.key].toFixed(s.step < 0.1 ? 2 : 1)} {s.unit}</output>
          </label>
        ))}
      </div>
      <p className="editor-foot number">
        Estimated resonance <strong>{model.f10GHz.toFixed(3)} GHz</strong>
        {snap !== null && Math.abs(snap - g.lMm) > 0.05 && (
          <button type="button" className="link" onClick={() => live.setGeometry({ lMm: snap })}>Set L to {snap.toFixed(1)} mm for {target!.toFixed(2)} GHz</button>
        )}
      </p>
    </section>
  );
}
