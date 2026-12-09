/**
 * Registry of FEM solver adapters. Each build thread adds one entry: the
 * adapter gets a blinded case (geometry, materials and the inputs it must
 * report, never the expected values), runs its solver at the default mesh and,
 * where it can, at three or more refinement levels with a constant ratio, and
 * returns a ResultFile. The runner calls every (adapter, case) pair in its own
 * process so that cases run in parallel.
 */
import type { ResultFile } from '../../src/verify/fem_grade';
import { drivenGuideAdapters } from './adapter_driven3d';
import { modes2dAdapter } from './modes2d_adapter';
import { brickEigenAdapter } from './noburf_brick_eigen';
import { tetEigenAdapters } from './noburf_tet_eigen';

export interface BlindCase {
  id: string;
  stage: string;
  problem: Record<string, unknown>;
  /** What to report: quantity names, units and the inputs (frequencies, ka) each needs. */
  report: { name: string; units?: string; kind?: string; f_GHz?: number; sweep?: Record<string, unknown>[]; count_hint?: number }[];
}

export interface FemAdapter {
  solver: string;
  caseIds: string[];
  run(blind: BlindCase): Promise<ResultFile>;
}

export const FEM_ADAPTERS: FemAdapter[] = [modes2dAdapter, brickEigenAdapter, ...tetEigenAdapters, ...drivenGuideAdapters];
