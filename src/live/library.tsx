/**
 * The OpenUI component library for NobuRF Live. The model answers each ask by
 * choosing and arranging these, in OpenUI Lang; OpenUI's Renderer draws them.
 * The model sets the starting patch and picks the views; the views then run on
 * the closed-form estimate, live, while the person drags.
 */
import { useEffect } from 'react';
import { createLibrary, defineComponent } from '@openuidev/react-lang';
import { z } from 'zod/v4';
import { live, seedGeometry } from './store';
import { CurrentMap, FarField, NearField, PatchEditor, Readout, ReturnLoss } from './views';
import { CheckWithNobuRF } from './check';

const Patch = defineComponent({
  name: 'Patch',
  description: 'The editable rectangular probe-fed patch the whole screen is about. Exactly one per answer, first. Give the substrate and the target frequency; leave the sizes out and the app sizes the patch for the target with its estimate and places the probe for 50 ohm. Give lengthMm, widthMm, feedInsetMm (mm) only to keep or set a specific patch, e.g. the one on screen.',
  props: z.object({
    epsR: z.number(),
    heightMm: z.number(),
    targetGHz: z.number().optional(),
    tanDelta: z.number().optional(),
    lengthMm: z.number().optional(),
    widthMm: z.number().optional(),
    feedInsetMm: z.number().optional(),
  }),
  component: ({ props }) => {
    const { epsR, heightMm, targetGHz, lengthMm, widthMm, feedInsetMm, tanDelta } = props;
    useEffect(() => {
      if (![epsR, heightMm].every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) return;
      const target = typeof targetGHz === 'number' && targetGHz > 0 ? targetGHz : null;
      live.setTarget(target);
      live.setGeometry(seedGeometry({ epsR, hMm: heightMm, tanDelta, targetGHz: target, lMm: lengthMm, wMm: widthMm, feedXMm: feedInsetMm }, live.get().geometry));
    }, [epsR, heightMm, targetGHz, lengthMm, widthMm, feedInsetMm, tanDelta]);
    return <PatchEditor />;
  },
});

const CurrentMapC = defineComponent({
  name: 'CurrentMap',
  description: 'Heat map of the estimated surface current on the patch, with flow arrows. For "where does the current flow", hot spots, where to cut a slot.',
  props: z.object({}),
  component: () => <CurrentMap />,
});

const NearFieldC = defineComponent({
  name: 'NearField',
  description: 'Map of the estimated electric field under the patch: which edges radiate and their phase. For near-field, fringing, radiating-edge questions.',
  props: z.object({}),
  component: () => <NearField />,
});

const FarFieldC = defineComponent({
  name: 'FarField',
  description: 'Estimated radiation pattern. view "3d" is a rotating lobe; "cuts" shows E-plane and H-plane cuts.',
  props: z.object({ view: z.enum(['3d', 'cuts']).optional() }),
  component: ({ props }) => <FarField view={props.view} />,
});

const ReturnLossC = defineComponent({
  name: 'ReturnLoss',
  description: 'Estimated |S11| at the probe over a band, with the target marked. For match, bandwidth and "where does it resonate".',
  props: z.object({ fMinGHz: z.number().optional(), fMaxGHz: z.number().optional() }),
  component: ({ props }) => <ReturnLoss fMinGHz={props.fMinGHz} fMaxGHz={props.fMaxGHz} />,
});

const ReadoutC = defineComponent({
  name: 'Readout',
  description: 'Key estimated numbers (resonance, bandwidth, directivity, board thickness) with the honest accuracy note.',
  props: z.object({}),
  component: () => <Readout />,
});

const Note = defineComponent({
  name: 'Note',
  description: 'One or two short sentences: what to try next and which way it should move things, worded as a suggestion to check ("should", "try"). Never state a number as solved or measured.',
  props: z.object({ text: z.string() }),
  component: ({ props }) => <p className="note">{props.text}</p>,
});

const Check = defineComponent({
  name: 'CheckWithNobuRF',
  description: 'Button that runs the full NobuRF field solve on this patch in the background and shows how far the estimate was off. Every answer ends with it.',
  props: z.object({}),
  component: () => <CheckWithNobuRF />,
});

const VIEW = z.union([Patch.ref, CurrentMapC.ref, NearFieldC.ref, FarFieldC.ref, ReturnLossC.ref, ReadoutC.ref, Note.ref, Check.ref]);

const Row = defineComponent({
  name: 'Row',
  description: 'Places two or three views side by side.',
  props: z.object({ children: z.array(VIEW) }),
  component: ({ props, renderNode }) => <div className="row">{renderNode(props.children)}</div>,
});

const Studio = defineComponent({
  name: 'Studio',
  description: 'The screen. title names the design in a few words (no period). children: the Patch first, then the views that answer the ask.',
  props: z.object({ title: z.string(), children: z.array(z.union([Row.ref, VIEW])) }),
  component: ({ props, renderNode }) => (
    <article className="studio">
      <h1 className="studio-title">{props.title}</h1>
      <div className="studio-body">{renderNode(props.children)}</div>
    </article>
  ),
});

export const liveLibrary = createLibrary({
  root: 'Studio',
  components: [Studio, Row, Patch, CurrentMapC, NearFieldC, FarFieldC, ReturnLossC, ReadoutC, Note, Check],
  componentGroups: [
    { name: 'Screen', components: ['Studio', 'Row'] },
    { name: 'Design', components: ['Patch', 'CheckWithNobuRF'], notes: ['- Every answer has exactly one Patch, first, and ends with CheckWithNobuRF.', '- For a new design give only epsR, heightMm and targetGHz: do not compute sizes yourself.', '- When the ask changes the patch on screen (its sizes come with the ask), repeat those sizes and change only what was asked.'] },
    { name: 'Views', components: ['CurrentMap', 'NearField', 'FarField', 'ReturnLoss', 'Readout', 'Note'], notes: ['- Show only the views the ask needs, usually two to four. Every view is an estimate; say so in words only through Note, never claim solved accuracy.'] },
  ],
});

export const LIVE_PROMPT_OPTIONS = {
  preamble: 'You are NobuRF Live. A person describes a microstrip patch antenna they want or a question about one. Answer with a screen, not prose: a Studio holding one Patch and the views that answer the ask. Common substrates: FR-4 epsR 4.4 tanDelta 0.02 h 1.6 mm; Rogers RO4003C epsR 3.55 tanDelta 0.0027; RT/duroid 5880 epsR 2.2 tanDelta 0.0009. If the person asks to change the current patch, keep its other sizes. Physics for Notes (TM10 mode, L is the resonant length): surface current is strongest along the middle of the patch, halfway between the two radiating edges, and close to zero at those edges; the field under the patch is strongest at the two radiating edges, with opposite signs, and zero along the middle; moving the probe from an edge toward the middle lowers the input resistance. A Note is a short suggestion in US English, with no dashes as punctuation.',
  examples: [
    'root = Studio("2.4 GHz patch on FR-4", [p, r1, n, k])\np = Patch(4.4, 1.6, 2.4, 0.02)\nr1 = Row([c, s])\nc = CurrentMap()\ns = ReturnLoss(2.1, 2.7)\nn = Note("Try dragging L longer: the resonance should move down. The probe inset sets the match.")\nk = CheckWithNobuRF()',
  ],
};
