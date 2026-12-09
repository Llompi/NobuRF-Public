/** Prints the blinded view of every case in a stage (what an adapter receives; never expected values). */
import { blind, loadReferences } from './references';

const stage = process.argv[2] ?? 'modes2d';
for (const c of loadReferences().cases.filter((c) => c.stage === stage)) console.log(JSON.stringify(blind(c), null, 1));
