/**
 * Takes for the demo video (dev server only). A run with the model keeps each
 * screen the model composed, in order; a later run can play those screens back
 * instead of calling the model, so every take has every beat and the same
 * timing. Production builds never load this: bench.tsx reaches it only under
 * import.meta.env.DEV.
 */
export type TakeTurn = { ask: string; answer: string };

const recorded: TakeTurn[] = [];
let queue: TakeTurn[] | null = null;

export const replay = {
  /** Keep a screen the model composed (only a model's, never a keyword screen). */
  record(ask: string, answer: string) { if (answer.trim()) recorded.push({ ask, answer }); },
  /** The screens kept so far in this page load. */
  take(): TakeTurn[] { return recorded.slice(); },
  /** Play these screens back in order, one per ask, instead of calling the model; null stops playing back. */
  play(take: TakeTurn[] | null) { queue = take ? take.slice() : null; recorded.length = 0; },
  /**
   * The next screen to play back, or null to ask the model. Given the ask, it plays the next screen only when that
   * screen answered the same kind of gesture (a move, a press, a reroute, a tap on the same part), so a beat added to
   * the video asks the model once and the screens after it stay in step. Both kinds are kept for the next take.
   */
  next(ask?: string): TakeTurn | null {
    const head = queue?.[0];
    if (!head || (ask !== undefined && kindOf(head.ask) !== kindOf(ask))) return null;
    queue!.shift();
    recorded.push(head);
    return head;
  },
};

/** "I just moved", "I just pressed", "I just rerouted", "Tell me about reg": the gesture an ask came from. */
export function kindOf(ask: string): string {
  return /^(I just \w+|Tell me about \S+)/.exec(ask)?.[1] ?? ask.split(/\s+/).slice(0, 4).join(' ');
}
