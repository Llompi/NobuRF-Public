/**
 * The unit buttons on the note of a solid whose file names no unit: the unit it was read in, and a button for each
 * unit it can be read in again, while its reading is on the bench.
 */
import { useState } from 'react';
import { unitWords, type PickableUnit } from './meshes';
import type { Opened } from './open_file';
import { useDevice } from './state';

/**
 * For a solid whose file names no unit: the unit it was read in and a button for each other unit, while its reading is
 * still on the bench, and one for the unit guessed where the guess chose how it stands, which reads it as a file naming
 * that unit is read. A press reads the file again in that unit; Z takes it back. A picked unit is said in the note's
 * report, so not again here.
 */
export function SolidUnitPicks({ solidUnit, onRead }: { solidUnit: NonNullable<Opened['solidUnit']>; onRead: (unit: PickableUnit) => Promise<void> }) {
  const device = useDevice((s) => s.device);
  const [reading, setReading] = useState(false);
  if (device !== solidUnit.device) return null;
  const { readIn, picked, canReadIn } = solidUnit.reading;
  const pick = (unit: PickableUnit) => { setReading(true); void onRead(unit).finally(() => setReading(false)); };
  const pickButton = (unit: PickableUnit, words: string) => (
    <button key={unit} type="button" role="radio" aria-checked={false} disabled={reading} onClick={() => pick(unit)}>{words}</button>
  );
  const readInAsIfNamed = canReadIn.find((unit) => unit === readIn);
  return (
    <section className="import-unit" aria-label="Unit">
      <p>{picked ? '' : `Read in ${unitWords(readIn)}, a guess: its file names no unit. `}Read it in:</p>
      <div className="pi-modes" role="radiogroup" aria-label="Read it in">
        <button type="button" role="radio" aria-checked className="on" disabled>{capitalized(unitWords(readIn))}</button>
        {canReadIn.filter((unit) => unit !== readIn).map((unit) => pickButton(unit, capitalized(unitWords(unit))))}
        {readInAsIfNamed && pickButton(readInAsIfNamed, `${capitalized(unitWords(readInAsIfNamed))}, as if its file named it`)}
      </div>
    </section>
  );
}
const capitalized = (words: string) => `${words[0].toUpperCase()}${words.slice(1)}`;

/**
 * Whether, once the bench changed, the note of the solid reading on the bench takes the place of the note shown: where
 * the note shown is a solid's with unit buttons, for another reading (a unit picked, then Z back to the guess), so the
 * note says what is on the bench again, with its buttons. A note dismissed, or of anything else, stays as it is.
 */
export const solidNoteReplaces = (shown: { solidUnit?: Opened['solidUnit'] } | null, onBench: Opened | null): boolean =>
  onBench?.solidUnit !== undefined && shown?.solidUnit !== undefined && shown.solidUnit.device !== onBench.solidUnit.device;
