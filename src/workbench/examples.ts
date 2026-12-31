/** The Examples menu: a few named starters first, then every other bundled project by its path. */

export const DEFAULT_EXAMPLE = 'patch-5g8-far-field.json';

/** Starters, by path under examples/. The opening example's lowest S11 must land on the frequency in its title (tests/workbench_examples.test.ts). */
export const STARTERS: ReadonlyArray<{ path: string; title: string }> = [
  { path: DEFAULT_EXAMPLE, title: '5.8 GHz patch antenna' },
  { path: 'patch-pair-5g8-steered.json', title: 'Two patches, steered beam' },
  { path: 'diff-pair-detour.json', title: 'Differential pair with a detour' },
  { path: 'fem/wide-section-line.json', title: 'Line with a wide section' },
  { path: 'textbook/balanis-4.6-half-wave-dipole.json', title: 'Half-wave dipole' },
];

interface MenuGroup {
  label: string;
  options: Array<{ path: string; title: string }>;
}

/** Heat and stress setups sit beside their board's project file and aren't projects themselves. */
const isSetup = (path: string) => /\.(heat|stress)\.json$/.test(path);

/** `paths` are the bundled files, relative to examples/. */
export function examplesMenu(paths: readonly string[]): MenuGroup[] {
  return [
    { label: 'Start here', options: [...STARTERS] },
    { label: 'More files', options: paths.filter((p) => !STARTERS.some((s) => s.path === p) && !isSetup(p)).sort().map((path) => ({ path, title: path })) },
  ];
}
