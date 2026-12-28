import type { ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const BRIDGE = `http://localhost:${process.env.BRIDGE_PORT ?? 8787}`;

/**
 * Cross-origin isolation (COOP + COEP credentialless), so the workbench's FEM
 * solve and the large FEM page can share memory with their workers
 * (SharedArrayBuffer), as site/_headers does for /app/ in production. The
 * other pages are left out: they talk to the local bridge and need nothing
 * shared. Dev and preview servers only.
 */
const isolateFemPage = {
  name: 'isolate-fem-page',
  // Block bodies: Vite calls a function these hooks return as a later hook.
  configureServer(server: { middlewares: { use(handler: Middleware): void } }) { server.middlewares.use(isolate); },
  configurePreviewServer(server: { middlewares: { use(handler: Middleware): void } }) { server.middlewares.use(isolate); },
};
type Middleware = (request: { url?: string }, response: { setHeader(name: string, value: string): void }, next: () => void) => void;
function isolate(...[request, response, next]: Parameters<Middleware>): void {
  const path = (request.url ?? '/').split('?')[0];
  const otherPage = path === '/' || (path.endsWith('.html') && path !== '/fem-large.html' && path !== '/workbench.html' && path !== '/live.html');
  if (!otherPage) {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // As site/_headers sends for /app/: credentialless, so a cross-origin resource without CORP still loads.
    response.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  }
  next();
}

/** POST /api/live for NobuRF Live, with the model key from the dev server's environment (server/live_model.ts). */
const liveModel = {
  name: 'live-model',
  configureServer(server: { ssrLoadModule(url: string): Promise<Record<string, unknown>>; middlewares: { use(path: string, handler: (req: never, res: never) => void): void } }) {
    server.middlewares.use('/api/live', (req, res) => {
      // Any failure (the module not loading, an error the handler did not expect) ends the request with an error
      // and a log line, instead of an unhandled rejection that leaves the page waiting.
      server.ssrLoadModule('/server/live_model.ts')
        .then((m) => (m.handleLive as (a: never, b: never) => Promise<void>)(req, res))
        .catch((e: unknown) => {
          console.error(`[live] /api/live failed: ${(e as Error)?.message ?? e}`);
          const response = res as ServerResponse;
          if (response.writableEnded || response.destroyed) return;
          if (response.headersSent) response.destroy();
          else { response.statusCode = 500; response.end('live endpoint failed'); }
        });
    });
  },
};

export default defineConfig({
  plugins: [isolateFemPage, liveModel],
  // @openuidev/react-lang auto-mounts its devtools widget in development, which loads it from cdn.jsdelivr.net.
  // The site makes no outside request (and says so), so the widget is replaced by an empty one.
  resolve: { alias: { '@openuidev/devtools': fileURLToPath(new URL('./src/live/no_devtools.ts', import.meta.url)) } },
  server: {
    port: 5173,
    // The browser talks to the bridge through Vite, so the page works from a
    // single origin (handy when recording or tunnelling the demo).
    proxy: {
      '/api': { target: BRIDGE, changeOrigin: true },
      '/sim-client': { target: BRIDGE.replace('http', 'ws'), ws: true },
    },
  },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // MIT and BSD require keeping the notices of bundled libraries (three.js); Vite writes them here.
    license: { fileName: 'third-party-licenses.md' },
    rollupOptions: { input: { main: 'index.html', race: 'race.html', selftest: 'selftest.html', workbench: 'workbench.html', codesign: 'codesign.html', femLarge: 'fem-large.html', live: 'live.html' } },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
  },
} as never);
