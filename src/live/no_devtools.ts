/**
 * Stands in for @openuidev/devtools. In development, @openuidev/react-lang auto-mounts that widget, which fetches
 * its bundle from cdn.jsdelivr.net on page load. NobuRF Live makes no outside request, so vite.config.ts points
 * the package here: the widget never mounts and nothing is fetched.
 */
export function OpenUIDevtools(): null { return null; }
export const mountOpenUIDevtoolsFromCdn = (): (() => void) => () => {};
