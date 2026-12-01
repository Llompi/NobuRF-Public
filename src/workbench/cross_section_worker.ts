/// <reference lib="webworker" />
/**
 * Runs one 2D cross-section solve per message (cross_section.ts), off the
 * page's thread. Cancel by terminating the worker (cross_section_view.ts): the
 * solver never yields, so a message could not reach it mid-run.
 */
import { parseProject } from '../project/schema';
import { solveCrossSection, type CrossSectionReport, type CrossSectionStep, type CutChoice, type SectionPicture } from './cross_section';

export interface CrossSectionRequest {
  projectText: string;
  cut: Extract<CutChoice, { ok: true }>;
  pictureWidthPx: number;
}

export type CrossSectionReply =
  | { type: 'step'; step: CrossSectionStep }
  | { type: 'done'; report: CrossSectionReport; picture: SectionPicture; solveMs: number }
  | { type: 'error'; message: string };

const post = (reply: CrossSectionReply, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(reply, transfer);

self.onmessage = (event: MessageEvent<CrossSectionRequest>) => {
  const started = performance.now();
  try {
    const project = parseProject(JSON.parse(event.data.projectText));
    const { report, picture } = solveCrossSection(project, event.data.cut, event.data.pictureWidthPx, (step) => post({ type: 'step', step }));
    post({ type: 'done', report, picture, solveMs: performance.now() - started }, [picture.magnitude.buffer as ArrayBuffer]);
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
