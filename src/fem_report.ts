/**
 * The files a driven FEM solve writes (`noburf fem` and the browser page):
 * a Touchstone v1 file of the swept S matrix and fem_result.json. Platform
 * free, so a solve in a browser tab produces the same files as the CLI.
 */
import { touchstoneLines } from './engine/touchstone';
import type { ScatteringResult } from './engine/port_dft';
import type { Project } from './project/schema';
import { resolveProject } from './project/resolve';
import type { FemProjectResult } from './fem/project_driven';

/** The swept S matrix as the FDTD path's ScatteringResult (unexcited columns null). */
export function femScattering(result: FemProjectResult, excited: number[]): ScatteringResult {
  const n = result.portIds.length;
  const grid = result.sweep.grid;
  const re: Array<Array<Float64Array | null>> = Array.from({ length: n }, () => Array.from({ length: n }, () => null));
  const im: Array<Array<Float64Array | null>> = Array.from({ length: n }, () => Array.from({ length: n }, () => null));
  for (let j = 0; j < n; j++) excited.forEach((i, k) => {
    re[j][i] = Float64Array.from(grid, (_, g) => result.sweep.gridValues[g][j * excited.length + k][0]);
    im[j][i] = Float64Array.from(grid, (_, g) => result.sweep.gridValues[g][j * excited.length + k][1]);
  });
  return { fGHz: Float64Array.from(grid, (f) => f / 1e9), re, im, method: excited.length === n ? 'full' : 'matched_loads' } as ScatteringResult;
}

export interface FemRun {
  order: 1 | 2;
  threads: number;
  factorDevice: string;
  seconds: number;
}

export interface FemReport {
  /** The Touchstone file, when every port was excited. */
  touchstone: { fileName: string; text: string } | null;
  /** fem_result.json's content. */
  json: Record<string, unknown>;
  /** Why the result may be off: the mesh or the sweep did not converge (also written into the Touchstone header) (tests/fem_project_checks.test.ts). */
  warnings: string[];
}

/**
 * Why the Touchstone file cannot be written, or null: with every port excited it holds the whole S matrix,
 * whose v1 header states one reference impedance. Checked before solving, so a run is not thrown away.
 */
export function touchstoneImpedanceProblem(project: Project): string | null {
  if (resolveProject(project).excite.length !== project.ports.length) return null;
  const impedances = [...new Set(project.ports.map((p) => p.reference_impedance_ohm))];
  return impedances.length > 1 ? `the ports have different reference impedances (${impedances.join(', ')} ohm), and the Touchstone file states one; give every port the same reference_impedance_ohm` : null;
}

export function femReport(project: Project, result: FemProjectResult, run: FemRun): FemReport {
  const excited = result.excite;
  const n = project.ports.length;
  const impedanceProblem = touchstoneImpedanceProblem(project);
  if (impedanceProblem) throw new Error(`fem: ${impedanceProblem}`);
  const header = [
    `! NobuRF ${project.name}: driven FEM (${run.order === 2 ? 'second' : 'first'}-order tetrahedral edge elements)`,
    `! ${n === 1 ? `port "${project.ports[0].id}"` : `ports ${project.ports.map((p, k) => `${k + 1} "${p.id}"`).join(', ')}`}`,
  ];
  const warnings: string[] = [];
  if (!result.converged) warnings.push(...result.notes.filter((note) => note.startsWith('not converged')).map((note) => `mesh ${note}`));
  if (!result.sweep.converged) {
    warnings.push(`the frequency sweep did not converge (last change ${result.sweep.lastChange.toExponential(2)} after ${result.sweep.samples.length} solves): values between solved frequencies are uncertain`);
  }
  for (const warning of warnings) header.push(`! WARNING: ${warning}`);
  header.push(`# GHz S RI R ${project.ports[0].reference_impedance_ohm}`);
  const touchstone = excited.length === n
    ? { fileName: n === 1 ? 's11.s1p' : `sparams.s${n}p`, text: [...header, ...touchstoneLines(femScattering(result, excited))].join('\n') + '\n' }
    : null;
  const json = {
    solver: 'fem-driven',
    element_order: run.order,
    threads: run.threads,
    factor_device: run.factorDevice,
    project: project.name,
    seconds: run.seconds,
    converged: result.converged,
    // Where convergence was checked on the final mesh, and how far S moved there since the mesh before.
    checks: result.checks.map((c) => ({ f_ghz: c.fHz / 1e9, delta_s: c.deltaS })),
    passes: result.passes.map(({ pass, unknowns, tets, deltaS, checks, ms }) => ({ pass, unknowns, tets, delta_s: deltaS, checks: checks.map((c) => ({ f_ghz: c.fHz / 1e9, delta_s: c.deltaS })), seconds: ms / 1000 })),
    sweep: { seconds: result.sweep.seconds, factorizations: result.sweep.reuse.factorizations, reused_solves: result.sweep.reuse.reusedSolves, gmres_iterations: result.sweep.reuse.iterations, solves: result.sweep.samples.length, solved_ghz: result.sweep.samples.map((s) => s.fHz / 1e9), last_change: result.sweep.lastChange, converged: result.sweep.converged },
    mesh: result.mesh,
    ports: result.portIds,
    notes: result.notes,
  };
  return { touchstone, json, warnings };
}
