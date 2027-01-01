import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Connect, Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

const frontend = fileURLToPath(new URL('.', import.meta.url))

/** The server's secret files, and the temporary file each is written through. */
const CREDENTIAL_FILE =
  /^(?:inventory-read-token|sign-in-client-secret|session-key|\.(?:inventory-read-token|sign-in-client-secret|session-key)\..+)$/

/** The file a dev-server request names: `/@fs/` paths are absolute, others are under the root. */
function requestedFile(url: string | undefined) {
  let path
  try {
    path = decodeURIComponent((url ?? '').split('?')[0])
  } catch {
    return undefined
  }
  return path.startsWith('/@fs/') ? path.slice('/@fs'.length) : join(frontend, path)
}

/**
 * Refuses any dev-server request whose file, after following links, is the saved read token,
 * whatever name the request used. The deny list below only sees the requested name.
 */
/** The paths Vite's static handler (sirv) tries for a request, bare and with its extensions. */
function staticCandidates(file: string) {
  const index = join(file, 'index')
  return ['', '.html', '.htm'].flatMap((extension) => [file + extension, index + extension])
}

/** Whether a path, after following links, is a secret file; a missing path is not. */
function isCredential(path: string) {
  try {
    return CREDENTIAL_FILE.test(basename(realpathSync(path)))
  } catch {
    return false
  }
}

function credentialFileGuard(): Plugin {
  const refuseCredential: Connect.NextHandleFunction = (request, response, next) => {
    const file = requestedFile(request.url)
    // Every file Vite's static handler may answer this path with, as it tries them.
    const candidates = file ? staticCandidates(file) : []
    if (candidates.some(isCredential)) {
      response.statusCode = 403
      response.end()
      return
    }
    next()
  }

  return {
    name: 'credential-file-guard',
    configureServer(server) {
      server.middlewares.use(refuseCredential)
      // Again after the HTML fallback has rewritten the URL, before the page is served.
      return () => {
        server.middlewares.use(refuseCredential)
      }
    },
  }
}

/** Vite's development client, which opens a hot-reload socket the page must not open. */
const VITE_CLIENT = '/@vite/client'

/** The import a served CSS module makes to style the page through Vite's client. */
const CSS_CLIENT_IMPORT =
  /^import \{ updateStyle as __vite__updateStyle, removeStyle as __vite__removeStyle \} from "\/@vite\/client"$/m

/** The served CSS module's hot-reload calls, which only Vite's client can answer. */
const CSS_HOT_CALLS = /^import\.meta\.hot\.(?:accept|prune)\(.*\)$/gm

/** Styles the page as Vite's client would, by the module's id, without the client. */
const STYLE_INJECTOR = [
  'const __vite__updateStyle = (id, css) => {',
  '  let style = document.querySelector(`style[data-vite-dev-id="${CSS.escape(id)}"]`)',
  '  if (!style) {',
  "    style = document.createElement('style')",
  "    style.setAttribute('type', 'text/css')",
  "    style.setAttribute('data-vite-dev-id', id)",
  '    document.head.appendChild(style)',
  '  }',
  '  style.textContent = css',
  '}',
  'const __vite__removeStyle = () => {}',
].join('\n')

const CLIENT_SCRIPT = /<script type="module" src="\/@vite\/client"><\/script>/g
/** The client's own first import, which installs `define` values; it opens nothing. */
const ENV_SCRIPT = '<script type="module" src="/@vite/env"></script>'

/**
 * Keeps Vite's development client out of the page, so the development UI opens no socket but the
 * intake API's live one. `server.hmr: false` does not stop Vite injecting it: its HTML hook
 * always adds the script, and each served CSS module imports it and calls `import.meta.hot`.
 * This runs after both, before import analysis, and a request for the client is refused, so an
 * import it missed fails to load rather than running. The page loads `/@vite/env` in the client's
 * place, as the client would, so `define` values such as `__APP_BUILD__` still exist.
 */
function withoutViteClient(): Plugin {
  const refuseClient: Connect.NextHandleFunction = (request, response, next) => {
    const path = (request.url ?? '').split('?')[0]
    if (path === VITE_CLIENT) {
      response.statusCode = 404
      response.end()
      return
    }
    next()
  }

  return {
    name: 'without-vite-client',
    apply: 'serve',
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use(refuseClient)
    },
    transformIndexHtml: {
      order: 'post',
      handler: (html) => html.replace(CLIENT_SCRIPT, ENV_SCRIPT),
    },
    transform(code, id) {
      // Only what the browser loads; Vitest and server-side modules never run the client.
      if (this.environment.config.consumer !== 'client' || process.env.VITEST) {
        return null
      }
      const next = code.replace(CSS_CLIENT_IMPORT, STYLE_INJECTOR).replace(CSS_HOT_CALLS, '')
      if (next.includes(VITE_CLIENT) || next.includes('import.meta.hot')) {
        this.error(`${id} still uses Vite's development client`)
      }
      return next === code ? null : { code: next, map: null }
    },
  }
}

/** The commit and build time; stored snapshots from another build are never shown. */
function buildIdentity() {
  let commit = 'unknown'
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: frontend,
      encoding: 'utf8',
    }).trim()
  } catch {
    // A source tree without git still gets a per-build time.
  }
  return `${commit}-${new Date().toISOString()}`
}

const DOM_SETUP = './src/test-setup.ts'
const PLACEMENT_GUARD = '../tooling/test-placement/vitest-guard.mjs'
const RUNNER = '../tooling/test-placement/vitest-runner.mjs'
// Installs the guard's patches at worker start, before jsdom saves references to them.
const GUARD_PRELOAD = [
  '--import',
  new URL('../tooling/test-placement/install.mjs', import.meta.url).href,
]

export default defineConfig({
  define: { __APP_BUILD__: JSON.stringify(buildIdentity()) },
  plugins: [credentialFileGuard(), withoutViteClient(), react()],
  // The app has no public files; without a public directory nothing is served or copied from one.
  publicDir: false,
  // `#/` names this package's src, matching the intake server's subpath imports.
  resolve: { alias: [{ find: /^#\//, replacement: join(frontend, 'src') + '/' }] },
  envDir: false,
  // Vite's modulepreload polyfill fetches modules from script; native module loads remain.
  build: { modulePreload: { polyfill: false } },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    // No hot reload: the page opens no socket but the intake API's. Reload to see a change.
    hmr: false,
    watch: { ignored: ['**/.amp/**', '**/*.md', '**/*.test.*', '**/*.spec.*', '**/dist/**'] },
    fs: {
      // Vite's own defaults, which a deny list replaces, plus the saved InvenTree read token,
      // so a secrets directory inside the workspace is never served through /@fs.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key,p12,pfx,cer,der}',
        '.npmrc',
        '.yarnrc.yml',
        '**/.git/**',
        '**/inventory-read-token',
        '**/.inventory-read-token.*',
      ],
    },
  },
  preview: { host: '127.0.0.1' },
  test: {
    // Only stops a hung case or hook, as in tooling/test-placement/node-projects.cjs. A seeded case
    // does ten times its ci work in the deep profile.
    testTimeout: process.env.TEST_PROFILE === 'deep' ? 300_000 : 120_000,
    hookTimeout: 120_000,
    // A run measures coverage when TEST_COVERAGE_DIR names the directory its report goes in, as
    // tooling/test-coverage/config.cjs does for the Node packages. Every source file counts,
    // including those no test loads. The globs are the frontend's in
    // tooling/test-obligations/inventory.cjs, which a tooling test holds equal: the image that
    // builds the UI holds no tooling to import either from.
    coverage: {
      provider: 'v8',
      enabled: Boolean(process.env.TEST_COVERAGE_DIR),
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/**/*.d.ts',
        'src/test/**',
        'src/**/fixtures/**',
        'src/test-setup.ts',
        'src/theme/generated/**',
      ],
      reporter: ['lcovonly'],
      ...(process.env.TEST_COVERAGE_DIR ? { reportsDirectory: process.env.TEST_COVERAGE_DIR } : {}),
      // The directory comes from the environment, so Vitest is never left to empty it.
      clean: false,
      // A failing run still reports what its passing tests ran.
      reportOnFailure: true,
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, 'src/**/*.dom.test.ts', 'src/**/*.policy.test.ts'],
          environment: 'node',
          // Pure logic with no DOM: a fresh environment per file cost several times the tests' own time.
          isolate: false,
          setupFiles: [PLACEMENT_GUARD],
          execArgv: GUARD_PRELOAD,
          runner: RUNNER,
        },
      },
      {
        extends: true,
        test: {
          name: 'unit-dom',
          include: ['src/**/*.dom.test.ts'],
          environment: 'jsdom',
          setupFiles: [DOM_SETUP, PLACEMENT_GUARD],
          execArgv: GUARD_PRELOAD,
          runner: RUNNER,
        },
      },
      {
        extends: true,
        test: {
          name: 'component',
          include: ['src/**/*.test.tsx'],
          exclude: [...configDefaults.exclude, 'src/**/*.feature.test.tsx'],
          environment: 'jsdom',
          setupFiles: [DOM_SETUP],
          runner: RUNNER,
        },
      },
      {
        extends: true,
        test: {
          name: 'feature',
          include: ['src/**/*.feature.test.tsx'],
          environment: 'jsdom',
          setupFiles: [DOM_SETUP],
          runner: RUNNER,
        },
      },
      {
        extends: true,
        test: {
          name: 'policy',
          include: ['src/**/*.policy.test.ts'],
          environment: 'node',
          setupFiles: [PLACEMENT_GUARD],
          execArgv: GUARD_PRELOAD,
          runner: RUNNER,
        },
      },
      {
        extends: true,
        test: {
          name: 'scripts',
          include: ['scripts/**/*.test.mjs'],
          environment: 'node',
          // Restoration and the one-at-a-time rule; the placement guard is not loaded here.
          runner: RUNNER,
        },
      },
    ],
  },
})
