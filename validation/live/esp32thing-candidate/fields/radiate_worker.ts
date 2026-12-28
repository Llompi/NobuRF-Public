// One chunk of export_fields.ts's points outside the Huygens box, radiated by the box currents (near_field.ts).
import { parentPort, workerData } from 'node:worker_threads';
import { radiatedField, type BoxSources } from '../../../../src/engine/near_field';

const { sources, pointsMm } = workerData as { sources: BoxSources; pointsMm: Float64Array };
const out = radiatedField(sources, pointsMm);
parentPort!.postMessage(out, [out.buffer as ArrayBuffer]);
