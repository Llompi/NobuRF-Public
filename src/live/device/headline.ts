/** The headline's place words, so a board in your own case or open air is never called the starter box. */
const WHERE_THE_BOARD_SITS = { starter_box: 'in the starter box', open_air: 'in open air', own_case: 'in your case' } as const;

/**
 * The Device view headline: what the board is (a demo board's name, or null for your own), where it really sits (the
 * demo's sample case named as one, never as yours) and whether a fan blows on it.
 */
export const deviceHeadline = (demoName: string | null, surroundings: keyof typeof WHERE_THE_BOARD_SITS, { sampleCase = false, fan = false } = {}): string =>
  `${demoName ?? 'Your board'} ${surroundings === 'own_case' && sampleCase ? 'in a sample case' : WHERE_THE_BOARD_SITS[surroundings]}${fan ? ' with a fan' : ''}`;
