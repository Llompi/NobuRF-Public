/** Child process: run one adapter on one blinded case and write its ResultFile. */
import { writeFileSync } from 'node:fs';
import { FEM_ADAPTERS } from './adapters';
import { blind, loadReferences } from './references';

const [solver, caseId, outFile] = process.argv.slice(2);
const adapter = FEM_ADAPTERS.find((a) => a.solver === solver);
const ref = loadReferences().cases.find((c) => c.id === caseId);
if (!adapter || !ref || !adapter.caseIds.includes(caseId)) throw new Error(`no adapter ${solver} for case ${caseId}`);
const started = Date.now();
const result = await adapter.run(blind(ref));
writeFileSync(outFile, JSON.stringify({ ...result, wall_ms: Date.now() - started }, null, 1));
