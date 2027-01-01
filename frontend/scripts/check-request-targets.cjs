#!/usr/bin/env node
// Request-target check: loads the development page and the production bundle in headless
// Chrome and fails when script sends a request, or opens a socket, outside the page origin's
// `/api/v1`. It watches the browser's network events, so a request a bundler injects is counted
// as well as one in `src`, and a socket the server refuses still counts as an attempt.
//
// Usage: node scripts/check-request-targets.cjs
// Starts its own Vite servers and builds the bundle into a temporary folder. The production page
// loads with modulepreload reported unsupported, so a preload polyfill would show its fetches.
// The browser's API requests are answered by the contract-checked fake server
// (`src/test/request-targets-api.ts`), so each route mounts and loads its own code; a route
// that does not show its heading fails the check before its requests are judged.
// Needs Node 22+ and Chrome (see chrome.cjs).
const { spawn } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const {
  connect,
  delay,
  evaluate,
  findChrome,
  freePort,
  launchChrome,
  pageSocket,
  stop,
  waitFor,
} = require('./chrome.cjs')

const FRONTEND = join(__dirname, '..')
const VITE = join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js')
/**
 * How long a route may take to show its own page. The dev server compiles each module on its first
 * request, so a slow machine needs far longer than `SETTLE_MS`; speed is not what this checks.
 */
const SHOW_LIMIT_MS = 60_000
/** How long a shown page may keep loading modules and starting requests before it is judged. */
const SETTLE_MS = 4000
/**
 * The routes loaded on each page, so lazily loaded route chunks are fetched as well, each with
 * an element only its own code renders. The app routes by hash; a distinct query makes each a
 * fresh document load.
 */
const ROUTES = [
  { path: '/', shows: headed('New batch') },
  {
    // Only the loaded settings form renders this control; a failed read shows the subsections only.
    path: '/?load=settings#settings/agents',
    shows: `Boolean(document.querySelector('[role="group"][aria-label="Default provider"]'))`,
  },
  {
    path: '/?load=agents#agents',
    shows: `Boolean(document.querySelector('[aria-label="Summary"]'))`,
  },
]
const API_MODULE = '/src/test/request-targets-api.ts'
/** Request types the browser gives a load made from script rather than markup. */
const SCRIPTED_TYPES = new Set(['Fetch', 'XHR', 'EventSource', 'Ping'])
const VITE_CLIENT = '/@vite/client'
/** Whether the served theme tokens styled the page, which a broken CSS module would not. */
const STYLED_BY_TOKENS = `[...document.querySelectorAll('style[data-vite-dev-id]')].some(
  (style) => style.dataset.viteDevId.endsWith('/tokens.css') && style.textContent.includes('--'),
)`

/** Makes the browser report no modulepreload support, as an older browser would. */
const WITHOUT_MODULEPRELOAD = `(() => {
  const supports = DOMTokenList.prototype.supports
  DOMTokenList.prototype.supports = function (token) {
    return token === 'modulepreload' ? false : supports.call(this, token)
  }
})()`

/** An expression true when the page shows a heading with this text. */
function headed(text) {
  return `[...document.querySelectorAll('h1, h2, h3')].some((h) => h.textContent.trim() === ${JSON.stringify(text)})`
}

/** Whether a URL is the page origin under `/api/v1`, in the page's scheme or its socket's. */
function isIntakeTarget(url, origin) {
  const target = new URL(url)
  const page = new URL(origin)
  const socketScheme = page.protocol === 'https:' ? 'wss:' : 'ws:'
  const sameHost = target.host === page.host && target.username === '' && target.password === ''
  const scheme = target.protocol === page.protocol || target.protocol === socketScheme
  return sameHost && scheme && target.pathname.startsWith('/api/v1/')
}

/**
 * The network events a page load must not have: a scripted request or socket to another target,
 * or any request for Vite's development client.
 */
function offendingRequests(events, origin) {
  const offending = []
  for (const event of events) {
    if (event.kind === 'socket' && !isIntakeTarget(event.url, origin)) {
      offending.push(`WebSocket ${event.url}`)
    } else if (event.kind === 'request' && new URL(event.url).pathname === VITE_CLIENT) {
      offending.push(`${event.type} ${event.url}`)
    } else if (
      event.kind === 'request' &&
      SCRIPTED_TYPES.has(event.type) &&
      !isIntakeTarget(event.url, origin)
    ) {
      offending.push(`${event.type} ${event.url}`)
    }
  }
  return offending
}

// eslint-disable-next-line no-control-regex -- matches terminal colour codes
const ANSI = /\u001b\[[0-9;]*m/g

function run(args, what) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [VITE, ...args], { cwd: FRONTEND, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${what} failed`))))
  })
}

async function serve(args, port) {
  const server = spawn(process.execPath, [VITE, ...args, '--port', String(port), '--strictPort'], {
    cwd: FRONTEND,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const origin = `http://127.0.0.1:${port}`
  // Only this Vite's own line says it holds the port; before it, another server could answer.
  let bound = false
  let tail = ''
  server.stdout.on('data', (bytes) => {
    tail = (tail + bytes.toString()).replace(ANSI, '').slice(-512)
    bound ||= tail.includes(`Local:   ${origin}/`)
  })
  try {
    await waitFor(
      () => {
        if (server.exitCode !== null || server.signalCode !== null) {
          throw new Error(`Vite (${args[0] ?? 'dev'}) exited before it was ready`)
        }
        return (
          bound &&
          fetch(origin).then(
            (response) => response.ok,
            () => false,
          )
        )
      },
      60000,
      `Vite (${args[0] ?? 'dev'})`,
    )
  } catch (error) {
    await stop(server)
    throw error
  }
  return { server, origin }
}

/** Answers each API request the page sends on its own origin from the synthetic server. */
async function answerApi(cdp, origin, api) {
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    const answer = isIntakeTarget(request.url, origin)
      ? api
          .fetch(request.url, {
            method: request.method,
            headers: request.headers,
            body: request.postData,
          })
          .then(async (response) => {
            const body = Buffer.from(await response.arrayBuffer()).toString('base64')
            const responseHeaders = [...response.headers].map(([name, value]) => ({ name, value }))
            return cdp.send('Fetch.fulfillRequest', {
              requestId,
              responseCode: response.status,
              responseHeaders,
              body,
            })
          })
      : cdp.send('Fetch.continueRequest', { requestId })
    answer.catch((error) => {
      console.error(`synthetic API: ${request.method} ${request.url}: ${error.message}`)
      cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {})
    })
  })
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
}

/** Loads a route, lets it settle once it shows, and returns whether its own page is there. */
async function loadRoute(cdp, url, shows) {
  await cdp.send('Page.navigate', { url })
  const deadline = Date.now() + SHOW_LIMIT_MS
  while (!(await evaluate(cdp, shows))) {
    if (Date.now() >= deadline) {
      return false
    }
    await delay(150)
  }
  await delay(SETTLE_MS)
  return evaluate(cdp, shows)
}

/** Loads each route on `origin` and returns the page's network events and the routes that never mounted. */
async function recordLoads(cdp, origin, { setup, api }) {
  const events = []
  const unmounted = []
  cdp.on('Network.requestWillBeSent', ({ request, type }) => {
    events.push({ kind: 'request', url: request.url, type })
  })
  cdp.on('Network.webSocketCreated', ({ url }) => {
    events.push({ kind: 'socket', url })
  })
  await cdp.send('Network.enable')
  await cdp.send('Page.enable')
  await answerApi(cdp, origin, api)
  if (setup) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: setup })
  }
  for (const route of ROUTES) {
    if (!(await loadRoute(cdp, origin + route.path, route.shows))) {
      unmounted.push(route.path)
    }
  }
  return { events, unmounted }
}

async function checkPage(binary, origin, { setup, styledBy, api }) {
  const profile = mkdtempSync(join(tmpdir(), 'request-targets-'))
  const chrome = launchChrome(binary, profile)
  try {
    const cdp = await connect(await pageSocket(profile))
    try {
      const { events, unmounted } = await recordLoads(cdp, origin, { setup, api })
      const offending = offendingRequests(events, origin)
      for (const route of unmounted) {
        offending.push(`the route's own page did not show at ${route}`)
      }
      // A route can mount around a refused read: what the fake refused, or found the page send,
      // fails the check. Requests cut off by the next navigation are not the fake's problems.
      api.abandon()
      try {
        api.check()
      } catch (error) {
        offending.push(error.message)
      }
      if (styledBy && !(await evaluate(cdp, styledBy))) {
        offending.push('the page’s CSS modules did not style it')
      }
      return { events, offending }
    } finally {
      cdp.close()
    }
  } finally {
    await stop(chrome)
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

function report(name, { events, offending }) {
  const loads = events.filter((event) => event.kind === 'request').length
  if (offending.length === 0) {
    console.log(`${name}: ${loads} loads, none outside the intake API`)
    return true
  }
  console.error(`${name}: ${offending.length} outside the intake API`)
  for (const line of offending) console.error(`  ${line}`)
  return false
}

/** Loads the synthetic API module through Vite, which compiles it with the app's aliases. */
async function loadApi() {
  const { createServer } = await import('vite')
  const vite = await createServer({
    root: FRONTEND,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  })
  try {
    return (await vite.ssrLoadModule(API_MODULE)).requestTargetsApi
  } finally {
    await vite.close()
  }
}

async function main() {
  const binary = findChrome()
  const requestTargetsApi = await loadApi()
  const outDir = mkdtempSync(join(tmpdir(), 'request-targets-build-'))
  const running = []
  try {
    const dev = await serve([], await freePort())
    running.push(dev.server)
    const devOk = report(
      'Development page',
      await checkPage(binary, dev.origin, {
        styledBy: STYLED_BY_TOKENS,
        api: requestTargetsApi(),
      }),
    )

    await run(['build', '--outDir', outDir, '--emptyOutDir'], 'Production build')
    const preview = await serve(['preview', '--outDir', outDir], await freePort())
    running.push(preview.server)
    const previewOk = report(
      'Production bundle without modulepreload',
      await checkPage(binary, preview.origin, {
        setup: WITHOUT_MODULEPRELOAD,
        api: requestTargetsApi(),
      }),
    )
    return devOk && previewOk ? 0 : 1
  } finally {
    await Promise.all(running.map(stop))
    rmSync(outDir, { recursive: true, force: true })
  }
}

module.exports = { isIntakeTarget, loadRoute, offendingRequests }

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(error.message)
      process.exitCode = 2
    },
  )
}
