const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { createServer: createHttpServer } = require('node:http')
const { createServer } = require('node:net')
const { join, resolve } = require('node:path')
const { CREDENTIAL_PORTS } = require('../dev/vm.cjs')

const repository = resolve(__dirname, '../..')

async function freePort() {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise((done) => reservation.close(done))
  return port
}

/** Starts a process, collecting its output; the caller stops it whatever happens next. */
function start(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  child.output = ''
  child.stdout.on('data', (value) => (child.output += String(value)))
  child.stderr.on('data', (value) => (child.output += String(value)))
  return child
}

/** Resolves once a line of the child's output passes `isReady`, within `limitMs`. */
async function ready(child, isReady, limitMs = 45_000) {
  const deadline = Date.now() + limitMs
  while (!child.output.split('\n').some(isReady)) {
    assert.equal(child.exitCode, null, `process exited before readiness:\n${child.output}`)
    assert(Date.now() < deadline, `readiness timeout:\n${child.output}`)
    await new Promise((done) => setTimeout(done, 50))
  }
}

/** Stops the child with SIGTERM, then SIGKILL if it hasn't exited within 5 s. */
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return
  }
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const settled = await Promise.race([
    exited.then(() => true),
    new Promise((done) => setTimeout(() => done(false), 5000)),
  ])
  if (!settled) {
    child.kill('SIGKILL')
    await exited
  }
}

function isWebReady(line) {
  try {
    return JSON.parse(line).event === 'web_ready'
  } catch {
    return false
  }
}

test(
  'a child that never becomes ready and ignores SIGTERM is still stopped',
  { timeout: 30_000 },
  async () => {
    const child = start(process.execPath, [
      '-e',
      "process.on('SIGTERM', () => {}); console.log('started'); setInterval(() => {}, 1000)",
    ])
    try {
      await ready(child, (line) => line === 'started')
      await assert.rejects(
        ready(child, (line) => line === 'never', 300),
        /readiness timeout/,
      )
    } finally {
      await stop(child)
    }
    assert.equal(child.signalCode, 'SIGKILL')
  },
)

test(
  'the no-database web API behind the dev UI, runner proxy on, marks its bootstrap as having no history and proxies runner calls',
  { timeout: 120_000 },
  async (t) => {
    const [apiPort, uiPort] = [await freePort(), await freePort()]
    const origin = `http://127.0.0.1:${uiPort}`
    // A stand-in for the runner's Claude credential endpoint, counting what reaches it.
    const runnerCalls = []
    const runner = createHttpServer((req, res) => {
      runnerCalls.push(`${req.method} ${req.url}`)
      res.writeHead(204).end()
    })
    runner.listen(CREDENTIAL_PORTS.claude, '127.0.0.1')
    try {
      await once(runner, 'listening')
    } catch (error) {
      // A running development VM forwards this port; the proxy target can't be stood in for.
      if (error.code === 'EADDRINUSE') {
        t.skip(`the runner credential port ${CREDENTIAL_PORTS.claude} is in use`)
        return
      }
      throw error
    }
    let api
    let ui
    try {
      api = start(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
        cwd: join(repository, 'intake-server'),
        env: {
          PATH: process.env.PATH,
          INTAKE_ORIGIN: origin,
          INTAKE_DEV_LISTEN_PORT: String(apiPort),
          INTAKE_ACTOR_ID: '00000000-0000-4000-8000-000000000009',
          INTAKE_CREDENTIAL_REF: 'dev-ui-fixture',
          INTAKE_DEV_API_KEY: 'fake-process-only',
        },
      })
      await ready(api, isWebReady)
      ui = start(process.execPath, [join(repository, 'tooling/dev/ui.cjs')], {
        env: {
          PATH: process.env.PATH,
          INTAKE_DEV_PUBLIC_PORT: String(uiPort),
          INTAKE_DEV_API_PORT: String(apiPort),
          INTAKE_PERSONAL_MANAGEMENT: '1',
        },
      })
      await ready(ui, (line) => line === 'DEV_UI_READY')
      const response = await fetch(`${origin}/api/v1/bootstrap`, {
        signal: AbortSignal.timeout(5000),
      })
      assert.equal(response.status, 200)
      // The header the app latches its no-database write block on survives the dev proxy.
      assert.equal(response.headers.get('x-intake-history'), 'none')
      const body = await response.json()
      assert.equal('history_id' in body, false)
      assert.equal(body.mutation_enabled, false)

      // The runner route is proxied, so only the app's gate keeps its mutations from the runner.
      const proxied = await fetch(`${origin}/personal-runner/claude`, {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      })
      assert.equal(proxied.status, 204)
      assert.deepEqual(runnerCalls, ['POST /personal-runner/claude'])
    } finally {
      await stop(ui)
      await stop(api)
      await new Promise((done) => runner.close(done))
    }
  },
)
