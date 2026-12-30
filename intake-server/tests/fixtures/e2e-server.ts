import '#/time/install.ts'
import { randomUUID } from 'node:crypto'
import { appendFileSync, writeFileSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { CaptureObservationDto } from '@invimport/contracts'
import { settingsSave } from '@invimport/contracts/testing'
import { settlesWithin } from '@invimport/test-kit/owned'
import { transaction } from '#/db/database.ts'
import { processMediaCommand } from '#/media/worker.service.ts'
import { insertLotFlag } from '#/processing/flags/lot-flags.repository.ts'
import { manualProcess } from '../support/manual-process.ts'
import { installHostDecoder } from '../support/host-decoder.ts'
import { leadSession } from '../support/sessions.ts'
import { startupOwner } from '../support/startup-owner.ts'

// Raw output's events are discarded in this process.

// The end-to-end layer's server: the built UI and API on one origin, a real database, the owned
// inventory fake, the manual runner and a media consumer on the host test decoder. Playwright's
// `webServer` starts it fresh and stops it with SIGTERM to its process group. The web and runner
// children run in their own groups, so that signal reaches only this process, which then stops
// them. See e2e/README.md.

/** How long shutdown waits for the acquisition in flight before releasing what exists. */
const ACQUISITION_DEADLINE_MS = 15_000
/** How long a child gets after each signal; two children stop well inside Playwright's timeout. */
const CHILD_GRACE_MS = 8_000
/** How often the media consumer looks for a queued decode. */
const MEDIA_POLL_MS = 250
/** How often the fixture checks that the process that started it is still there. */
const PARENT_POLL_MS = 500

const appPort = requiredPort('E2E_APP_PORT')
const readyPort = requiredPort('E2E_READY_PORT')
/** The process that started the fixture, given at launch: one already gone would read as PID 1. */
const parent = Number(process.env.E2E_PARENT_PID)
if (!Number.isInteger(parent) || parent < 2) {
  throw new Error('e2e_parent_required')
}
/** Test-only: where the teardown test reads which children this run started. */
const stateFile = process.env.INTAKE_E2E_STATE
/** Where `e2e/scripts/journeys.cjs` reads whether the fixture stopped cleanly. */
const stopReport = process.env.E2E_STOP_REPORT
/** Test-only faults for the teardown test. */
const fault = process.env.INTAKE_E2E_FAULT ?? ''

const owner = startupOwner()
// A parent that is gone may have taken the read end of the output pipe with it; cleanup goes on.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => {})
}
type Stop = NodeJS.Signals | 'parent-gone'
// Installed before anything is allocated, so a stop at any point reaches the owner. A parent that
// dies without signalling (a runner killed by Ctrl-C, or crashed) leaves the fixture reparented.
const signalled = new Promise<Stop>((resolve) => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => resolve(signal))
  }
  const check = () => {
    if (process.ppid !== parent) {
      say('the process that started the fixture is gone')
      resolve('parent-gone')
    }
  }
  check()
  const watch = setInterval(check, PARENT_POLL_MS)
  watch.unref()
})
const STOPS = new Set<unknown>(['SIGTERM', 'SIGINT', 'parent-gone'])

function requiredPort(name: string) {
  const port = Number(process.env[name])
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`e2e_port_required: ${name}`)
  }
  return port
}

function record(entry: Record<string, unknown>) {
  // Test-only: the readiness record's write failing after its listener is registered.
  if (fault === 'held-write' && 'held' in entry) {
    throw new Error('e2e_fault_held_write')
  }
  if (stateFile) {
    appendFileSync(stateFile, `${JSON.stringify(entry)}\n`)
  }
}

function say(line: string) {
  process.stdout.write(`e2e fixture: ${line}\n`)
}

/** Fails before anything is allocated when another server holds the app port. */
async function requirePortFree(port: number) {
  const probe = createNetServer()
  probe.listen(port, '127.0.0.1')
  try {
    await once(probe, 'listening')
  } catch (error) {
    throw new Error(`e2e_port_taken: ${port}`, { cause: error })
  }
  await new Promise<void>((resolve) => probe.close(() => resolve()))
}

/** Holds a step until shutdown begins, for the teardown test's interrupted startups. */
async function holdFor(name: string) {
  if (fault === name) {
    say(`held at ${name}`)
    await owner.stopRequested
  }
}

/** Test-only: a listener that takes the app port after the probe, answering every request. */
async function squatAppPort() {
  const squatter = createHttpServer((request, response) => {
    record({ squatted: `${request.method} ${request.url}` })
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  })
  squatter.listen(appPort, '127.0.0.1')
  await once(squatter, 'listening')
  owner.own(async () => {
    squatter.closeAllConnections()
    await new Promise<void>((resolve) => squatter.close(() => resolve()))
  })
}

/** The apply runner, so the stop can check it drained and exited by itself. */
let runner: ChildProcess | undefined

// Every allocation runs inside `owner.acquire`, which refuses to start once shutdown has begun.
async function start() {
  record({ fixture: process.pid })
  // Test-only: a release that fails last, after everything else is released.
  if (fault === 'release') {
    owner.own(() => Promise.reject(new Error('e2e_fault_release')))
  }
  await owner.acquire(holdReadiness)
  await requirePortFree(appPort)
  if (fault === 'app-port-squatted') {
    await owner.acquire(squatAppPort)
  }
  const fixture = await owner.acquire(async () => {
    const own = owner.own
    let first = true
    // Test-only: a setup failure inside `manualFixture` once its database exists.
    const faulty: typeof own = (release) => {
      own(release)
      if (first && fault === 'after-database') {
        first = false
        throw new Error('e2e_fault_after_database')
      }
      first = false
    }
    const made = await manualProcess(
      appPort,
      // As `pnpm dev`'s mock is, so a batch can ask for a purchase order.
      { media: true, fifth: true, separateGroup: true },
      faulty,
      CHILD_GRACE_MS,
    )
    await holdFor('acquisition')
    return made
  })
  await owner.acquire(() => fixture.startWeb())
  record({ child: fixture.webChild?.pid })
  await holdFor('before-ready')
  const capture = await owner.acquire(() => fixture.seedCapture())
  await owner.acquire(() => flagProblem(fixture, capture))
  const ordered = await owner.acquire(() => seedSupplied(fixture))
  await owner.acquire(() => fixture.startRunner())
  runner = fixture.runnerChild
  record({ child: runner?.pid })
  const decoder = await owner.acquire(async () => {
    const installed = await installHostDecoder()
    owner.own(() => installed.restore())
    return installed
  })
  await owner.acquire(async () => startMediaConsumer(fixture, decoder))
  seeds = { review_batch_id: capture.batch.id, order_batch_id: ordered.batch.id }
  say(`ready at ${fixture.config.origin}`)
}

/** A batch bought from a supplier that sells its Part, with no purchase order asked for yet. */
async function seedSupplied(fixture: Awaited<ReturnType<typeof manualProcess>>) {
  const supplier = { pk: 72, name: 'Mouser', is_manufacturer: false, is_supplier: true }
  await fixture.fake.seedCatalogue({ companies: [supplier] })
  const part = { pk: 7101, part: 29, supplier: supplier.pk, supplier_name: supplier.name }
  await fixture.fake.seedMatch({
    categories: [{ pk: 90, name: 'Passives' }],
    parts: [{ pk: 29, name: 'Existing Part 29', ipn: 'RES-0029', category: 90, image: null }],
    supplierParts: [{ ...part, sku: 'M-29' }],
  })
  // As the development InvenTree is seeded, so an order stays open for the lots still to come.
  await fixture.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  const capture = await fixture.seedCapture()
  const { status, value } = await fixture.http(`/batches/${capture.batch.id}/observations`, {
    model: 'company',
    pk: String(supplier.pk),
  })
  if (status !== 201) {
    throw new Error(`e2e_supplier_unread: ${JSON.stringify(value)}`)
  }
  const { id: observation_id, target_context_id, pk } = value as CaptureObservationDto
  const reference = { observation_id, target_context_id, model: 'company' as const, pk }
  const saved = settingsSave(capture.batch)
  const bought = { absent: false, selection: { mode: 'existing' as const, reference } }
  await capture.edit({ ...saved, intent: { ...saved.intent, supplier: bought } })
  return capture
}

/**
 * A problem the Examine lead flagged on Packet A, as its `flag` tool stores one; no agent runs
 * here.
 */
async function flagProblem(
  fixture: Awaited<ReturnType<typeof manualProcess>>,
  capture: Awaited<ReturnType<Awaited<ReturnType<typeof manualProcess>>['seedCapture']>>,
) {
  const session = await leadSession(fixture, { batch: capture.batch, packetA: capture.a })
  await transaction(fixture.db.pool, (client) =>
    insertLotFlag(client, {
      id: randomUUID(),
      batchId: capture.batch.id,
      lotId: capture.a.id,
      jobId: session.job,
      attemptId: session.attempt,
      kind: 'problem',
      fields: ['quantity'],
      text: 'The label says 20 pieces, but 17 were counted.',
      state: 'open',
    }),
  )
}

/** Decodes queued media one command at a time until shutdown, as the media worker would. */
function startMediaConsumer(
  fixture: Awaited<ReturnType<typeof manualProcess>>,
  decoder: Awaited<ReturnType<typeof installHostDecoder>>,
) {
  const store = fixture.store
  if (!store) {
    throw new Error('e2e_media_store_missing')
  }
  let stopped = false
  const consuming = (async () => {
    while (!stopped) {
      const decoded = await processMediaCommand(
        fixture.db.pool,
        store,
        fixture.config,
        decoder.image,
        {},
      ).catch((error: unknown) => {
        say(`media decode failed: ${String(error)}`)
        return false
      })
      if (!decoded) {
        await delay(MEDIA_POLL_MS)
      }
    }
  })()
  owner.own(async () => {
    stopped = true
    if (await settlesWithin(consuming, CHILD_GRACE_MS)) {
      return
    }
    // A decode can outlast the grace; ending the decoder early fails it, so the loop can stop.
    await decoder.restore()
    if (!(await settlesWithin(consuming, CHILD_GRACE_MS))) {
      throw new Error('e2e_media_consumer_not_stopped')
    }
  })
}

/** The seeds the journeys read, once the fixture is ready. */
let seeds: Record<string, string> | undefined

/**
 * Holds the readiness port, where the journeys read their seeds, from the first step, answering 503
 * until `seeds` is set. Another run's fixture cannot bind it and fails before it allocates anything.
 */
async function holdReadiness() {
  const server: Server = createHttpServer((request, response) => {
    if (request.url !== '/ready') {
      response.writeHead(404).end()
    } else if (!seeds) {
      response.writeHead(503).end()
    } else {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(seeds))
    }
  })
  server.listen(readyPort, '127.0.0.1')
  try {
    await once(server, 'listening')
  } catch (error) {
    throw new Error(`e2e_port_taken: ${readyPort}`, { cause: error })
  }
  // Registered before the record, so a failed write cannot leave the port held.
  try {
    owner.own(async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })
  } finally {
    record({ held: readyPort })
  }
}

async function main() {
  if (stopReport) {
    writeFileSync(stopReport, 'started\n')
    // Only an exit is the end: a process killed after stopping never writes it.
    process.on('exit', (code) => appendFileSync(stopReport, `exited ${code}\n`))
  }
  if (process.ppid !== parent) {
    // Its launcher is already gone: nothing is started, not even the seeds port.
    return
  }
  const startup = start()
  // A failed startup still releases what it made; a signal waits for the step in flight.
  const outcome = await Promise.race([
    startup.then(
      () => 'ready' as const,
      (error: unknown) => error,
    ),
    signalled.then((signal) => signal),
  ])
  if (outcome === 'ready') {
    await signalled
  } else if (!STOPS.has(outcome)) {
    say(`startup failed: ${outcome instanceof Error ? outcome.message : String(outcome)}`)
    process.exitCode = 1
  }
  startup.catch(() => {})
  // Test-only: hold the stop so a second interrupt can land while the database is still held.
  if (fault === 'slow-stop') {
    say('stopping slowly')
    await delay(8000)
  }
  const problems = await owner.shutdown(ACQUISITION_DEADLINE_MS)
  // The release signals the runner; a runner killed before it drained may leave its apply child
  // using the dropped database.
  if (runner && (runner.signalCode !== null || runner.exitCode !== 0)) {
    problems.push(new Error(`e2e_runner_not_drained:${runner.signalCode ?? runner.exitCode}`))
  }
  for (const problem of problems) {
    say(`shutdown problem: ${problem instanceof Error ? problem.message : String(problem)}`)
    process.exitCode = 1
  }
  say('stopped')
  if (stopReport) {
    appendFileSync(stopReport, `stopped ${process.exitCode ?? 0}\n`)
  }
  // Test-only: a handle left open after every release, so the process never exits.
  if (fault === 'linger') {
    setInterval(() => {}, 1000)
  }
}

await main()
