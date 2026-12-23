import { WEB_CONNECTION_LIMIT } from '#/dev/connection-limit.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { systemClock } from '#/time/clock.ts'
import { registerLive } from '#/live/routes.ts'
import fastifyStatic from '@fastify/static'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { HISTORY_HEADER, schemas } from '@invimport/contracts'
import { registerMediaRoutes } from '#/media/routes.ts'
import { grantMedia } from '#/media/grants.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { manualService } from '#/review/manual.service.ts'
import { randomUUID } from 'node:crypto'
import type { CaptureEditDto, CaptureSnapshotDto } from '@invimport/contracts'
import { createServer } from '#/api/server.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'
import { registerCapture } from '#/capture/routes.ts'
import { matchCaptureHooks } from '#/processing/match/match.service.ts'
import { fieldQuestionHooks } from '#/processing/field-questions.service.ts'
import { registerMatchSweep } from '#/processing/match/sweep.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { registerAgents } from '#/agents/routes.ts'
import { registerProcessing } from '#/processing/routes.ts'
import { grantAgentWriter, grantProcessing } from '#/processing/grants.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { grantCapture } from '#/capture/grants.ts'
import { DEFAULT_POOL_CONNECTIONS, database } from '#/db/database.ts'
import { PROCESSING_CONNECTION_LIMIT } from '../../src/agents/raw-output/storage.service.ts'
import { cloneFormedTemplate, isolatedDatabase, seedAuthority } from './database.ts'
import { requestProcessingFixtureJson } from './processing-http.ts'
import { clientLevel } from './client-level.ts'
import type { SessionProfileId } from '#/processing/sessions/session-policy.ts'

export interface ProcessingFixtureAllocation {
  readonly databaseName: string
  readonly roleNames: readonly string[]
  readonly origin: string | null
}

export interface FormedBatchSource {
  /** A sealed database with no sessions. The fixture clones it and creates its own roles. */
  databaseName: string
  identity: { actor: string; target: string; context: string }
  config: {
    actorId: string
    targetId: string
    targetContextId: string
    channelSecret: string
    profileId: SessionProfileId
    credentialRef: string
    apiKey: string
    syntheticRoute?: 'local' | 'bridge'
  }
}

export interface ProcessingFixtureOptions {
  profileId?: SessionProfileId
  autoStart?: boolean
  onAllocation?: (allocation: ProcessingFixtureAllocation) => void
  bootstrapFault?: 'close_socket'
  /** Clone this sealed batch instead of migrating and seeding a new one. */
  source?: FormedBatchSource
}

export interface ProcessingWebOptions {
  live?: boolean
  /** Runs Match's sweep as `main.ts` does, with this InvenTree reader (none: unavailable). */
  matchSweep?: { reader: MatchReader | undefined }
  port?: number
  assets?: string
  mediaStore?: BlobStore
  readOnlyInventoryActivity?: boolean
}

/** Owned synthetic roles and manual evidence only; no target/provider transport is constructed. */
export async function processingFixture(options: ProcessingFixtureOptions = {}) {
  const db = options.source
    ? await cloneFormedTemplate(options.source.databaseName)
    : await isolatedDatabase()
  const runtimeRoles: string[] = []
  const connections: ReturnType<typeof database>[] = []
  let origin: string | null = null
  let stopWeb = async () => {}
  let disposal: Promise<void> | undefined
  let retained = false

  function notifyAllocation() {
    options.onAllocation?.(
      Object.freeze({
        databaseName: db.name,
        roleNames: Object.freeze([...runtimeRoles]),
        origin,
      }),
    )
  }

  async function disposeAllocated() {
    const failures: unknown[] = []
    try {
      await stopWeb()
    } catch (error) {
      failures.push(error)
    }
    const closedConnections = await Promise.allSettled(
      connections.map((connection) => connection.close()),
    )
    for (const result of closedConnections) {
      if (result.status === 'rejected') {
        failures.push(result.reason)
      }
    }
    for (const name of [...runtimeRoles].reverse()) {
      try {
        await db.pool.query(`DROP OWNED BY ${name} CASCADE`)
        await db.pool.query(`DROP ROLE ${name}`)
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      await db.dispose()
    } catch (error) {
      failures.push(error)
    }
    if (failures.length) {
      throw new AggregateError(failures, 'processing_fixture_cleanup_failed')
    }
  }

  function dispose(): Promise<void> {
    if (retained) {
      return Promise.resolve()
    }
    disposal ??= disposeAllocated()
    return disposal
  }

  /**
   * Keeps this database, renamed and with no sessions, for a later fixture to clone. The roles stay
   * with it: dropping them revokes its grants, and `DROP OWNED` removes objects the lead created.
   * The clone creates and grants its own roles.
   */
  async function retainAsTemplate(templateName: string) {
    if (retained || disposal) {
      throw new Error('processing_fixture_already_closed')
    }
    await stopWeb()
    for (const connection of connections) {
      await connection.close()
    }
    // The sealed database keeps these roles. Dropping them revokes the grants the copy needs
    // until its own roles are granted, and DROP OWNED would remove objects the lead created.
    // Each copy grants its own roles. These are dropped with the sealed database.
    await db.retainAsTemplate(templateName, runtimeRoles)
    runtimeRoles.length = 0
    retained = true
  }

  try {
    notifyAllocation()
    const identity = options.source ? { ...options.source.identity } : await seedAuthority(db.pool)

    async function createRole(purpose: 'api' | 'runner' | 'scheduler' | 'agent_writer') {
      const name = `intake_${randomUUID().replaceAll('-', '')}`
      const password = randomUUID()
      // The runner role, as dev setup makes it, also has the worker's raw output connection. The
      // api role carries this fixture's pool and either its app's Match sweep or a `main.ts` child.
      const limit =
        purpose === 'runner'
          ? PROCESSING_CONNECTION_LIMIT
          : purpose === 'api'
            ? DEFAULT_POOL_CONNECTIONS + WEB_CONNECTION_LIMIT
            : DEFAULT_POOL_CONNECTIONS
      await db.pool.query(
        `CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${limit}`,
      )
      runtimeRoles.push(name)
      notifyAllocation()
      if (purpose === 'api') {
        await grantFoundation(db.pool, name)
        await grantCapture(db.pool, name)
        await grantProcessing(db.pool, name, 'api')
      } else if (purpose === 'runner') {
        await grantProcessing(db.pool, name, 'runner')
      } else if (purpose === 'agent_writer') {
        await grantAgentWriter(db.pool, name)
      } else {
        await db.pool.query(`GRANT CREATE ON DATABASE ${db.name} TO ${name}`)
      }

      const url = new URL(db.url)
      url.username = name
      url.password = password
      const connection = database(url.toString())
      connections.push(connection)
      return { name, url: url.toString(), ...connection }
    }

    const api = await createRole('api')
    const runner = await createRole('runner')
    const scheduler = await createRole('scheduler')
    const writer = await createRole('agent_writer')
    const config: {
      origin: string
      actorId: string
      targetId: string
      targetContextId: string
      channelSecret: string
      profileId: SessionProfileId
      credentialRef: string
      apiKey: string
      /** The test-only switch; a test turns it on to seal `/7` for new leads. */
      syntheticRoute?: 'local' | 'bridge'
    } = options.source
      ? { ...options.source.config, origin: 'http://127.0.0.1:1' }
      : {
          syntheticRoute: 'bridge',
          origin: 'http://127.0.0.1:1',
          actorId: identity.actor,
          targetId: identity.target,
          targetContextId: identity.context,
          channelSecret: `synthetic-channel-${randomUUID()}`,
          profileId: options.profileId ?? 'synthetic-session/1',
          credentialRef: 'processing_fixture',
          apiKey: 'synthetic-unused-no-target-transport',
        }
    let app: ReturnType<typeof createServer> | undefined
    let csrfToken = ''
    let historyId = ''

    async function start(web: ProcessingWebOptions = {}) {
      if (app) {
        throw new Error('processing_fixture_already_started')
      }
      if (web.assets) {
        await access(join(web.assets, 'index.html'))
      }
      if (web.mediaStore) {
        await grantMedia(db.pool, api.name, 'api')
      }
      // Read as the web role, as `main.ts` does.
      historyId = await readHistoryId(api.pool)
      app = createServer(config, {
        mediaEnabled: web.mediaStore !== undefined,
        historyId,
      })
      if (options.bootstrapFault === 'close_socket') {
        app.addHook('onSend', async (request, reply, payload) => {
          if (request.url === '/api/v1/bootstrap') {
            reply.raw.destroy()
          }
          return payload
        })
      }
      registerCapture(app, api.pool, config, undefined, undefined, {
        ...matchCaptureHooks(config),
        ...fieldQuestionHooks(config),
      })
      registerProcessing(app, api.pool, config, lockCaptureForEdit)
      if (web.matchSweep) {
        registerMatchSweep(app, api.url, config, web.matchSweep.reader, systemClock)
      }
      registerAgents(app, api.pool, config)
      if (web.live) {
        registerLive(app, api.pool, config, historyId)
      }
      if (web.mediaStore) {
        registerMediaRoutes(app, api.pool, config, web.mediaStore)
      }
      if (web.readOnlyInventoryActivity) {
        const inventory = manualService(db.pool, config, undefined, undefined, undefined)
        app.get('/api/v1/activity', { schema: { response: { 200: schemas.ManualActivity } } }, () =>
          inventory.activity(),
        )
      }
      if (web.assets) {
        await app.register(fastifyStatic, {
          root: web.assets,
          index: 'index.html',
          dotfiles: 'deny',
        })
      }
      config.origin = await app.listen({ host: '127.0.0.1', port: web.port ?? 0 })
      origin = config.origin
      notifyAllocation()
      const bootstrap = await requestProcessingFixtureJson(config.origin, '/bootstrap')
      csrfToken = bootstrap.value.csrf_token
    }

    async function stop() {
      await app?.close()
      app = undefined
    }

    /** `level` stands in for another browser build's client-level header; `undefined` omits a header. */
    let claimAfterCommands = true

    async function http(
      path: string,
      body?: unknown,
      key = randomUUID(),
      level: Record<string, string | undefined> = clientLevel,
    ) {
      const headers: Record<string, string> = {
        origin: config.origin,
        [HISTORY_HEADER]: historyId,
        'x-intake-csrf': csrfToken,
        'idempotency-key': key,
        'content-type': 'application/json',
      }
      for (const [name, value] of Object.entries(level)) {
        if (value === undefined) {
          delete headers[name]
        } else {
          headers[name] = value
        }
      }
      const response = await requestProcessingFixtureJson(config.origin, path, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      // A command that queued `/7` lots leaves them unclaimed; the session worker's claim, which
      // runs every pass, groups them before the test looks.
      if (body !== undefined && claimAfterCommands) {
        await claimLotGroups(writer.pool, config, lotClaimRuns(), UNPACED)
      }
      return response
    }

    /** Runs `work` with no claim after its commands, so it reads what a command itself left. */
    async function beforeClaim<T>(work: () => Promise<T>): Promise<T> {
      claimAfterCommands = false
      try {
        return await work()
      } finally {
        claimAfterCommands = true
      }
    }

    async function seedCapture() {
      const created = await http('/batches', {
        title: 'Synthetic manual processing',
        note: 'Keep the two physical packets separate.',
      })
      if (created.status !== 201) {
        throw new Error('processing_fixture_capture_failed')
      }
      let batch = created.value as CaptureSnapshotDto

      async function edit(change: CaptureEditDto['change']) {
        const response = await http(`/batches/${batch.id}/edits`, {
          expected_revision: batch.revision,
          change,
        })
        if (response.status !== 200) {
          throw new Error(`processing_fixture_edit_failed:${response.status}`)
        }
        batch = response.value
      }

      await edit({
        kind: 'add_lot',
        label: 'Packet A',
        note: 'Label says approximately 20. Human count unresolved.',
        part_subject_id: null,
      })
      await edit({
        kind: 'add_lot',
        label: 'Packet B',
        note: 'Human counted 23.',
        part_subject_id: null,
      })
      const packetA = batch.lots.find((lot) => lot.label === 'Packet A')!
      const packetB = batch.lots.find((lot) => lot.label === 'Packet B')!
      await edit({ kind: 'lot', id: packetB.id, quantity: { mode: 'set', value: '23' } })
      return {
        get batch() {
          return batch
        },
        packetA,
        packetB,
        edit,
      }
    }

    stopWeb = stop
    if (options.autoStart !== false) {
      await start()
    }
    return {
      db,
      identity,
      api,
      runner,
      writer,
      scheduler,
      config,
      http,
      beforeClaim,
      start,
      stop,
      seedCapture,
      dispose,
      retainAsTemplate,
    }
  } catch (cause) {
    try {
      await dispose()
    } catch (cleanupError) {
      throw new AggregateError([cause, cleanupError], 'processing_fixture_initialization_failed', {
        cause,
      })
    }
    throw cause
  }
}
