import { withLegacyClock } from './clocks.ts'
import type { EventLog } from '#/events/log.ts'
import { WEB_CONNECTION_LIMIT } from '#/dev/connection-limit.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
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
import { registerMatchSweep } from '#/processing/match/sweep.service.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { registerAgents } from '#/agents/routes.ts'
import { registerProcessing } from '#/processing/routes.ts'
import { grantAgentWriter, grantProcessing } from '#/processing/grants.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { grantCapture } from '#/capture/grants.ts'
import { DEFAULT_POOL_CONNECTIONS, database } from '#/db/database.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output-storage.service.ts'
import { isolatedDatabase, seedAuthority } from './database.ts'
import { requestProcessingFixtureJson } from './processing-http.ts'
import { clientLevel } from './client-level.ts'
import { discardLog } from '#/events/log.ts'

export interface ProcessingFixtureAllocation {
  readonly databaseName: string
  readonly roleNames: readonly string[]
  readonly origin: string | null
}

export interface ProcessingFixtureOptions {
  profileId?: import('#/processing/model.ts').SelectedProcessingProfile
  autoStart?: boolean
  onAllocation?: (allocation: ProcessingFixtureAllocation) => void
  bootstrapFault?: 'close_socket'
}

export interface ProcessingWebOptions {
  live?: boolean
  /** Runs Match's sweep as `main.ts` does, with this InvenTree reader (none: unavailable). */
  matchSweep?: { reader: MatchReader | undefined; log: EventLog }
  port?: number
  assets?: string
  mediaStore?: BlobStore
  readOnlyInventoryActivity?: boolean
}

/** Owned synthetic roles and manual evidence only; no target/provider transport is constructed. */
export async function processingFixture(options: ProcessingFixtureOptions = {}) {
  const db = await isolatedDatabase()
  const runtimeRoles: string[] = []
  const connections: ReturnType<typeof database>[] = []
  let origin: string | null = null
  let stopWeb = async () => {}
  let disposal: Promise<void> | undefined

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
    disposal ??= disposeAllocated()
    return disposal
  }

  try {
    notifyAllocation()
    const identity = await seedAuthority(db.pool)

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
      profileId: ProcessingFixtureOptions['profileId']
      credentialRef: string
      apiKey: string
      /** The test-only switch; a test turns it on to seal `/7` for new leads. */
      syntheticRoute?: 'local' | 'bridge'
    } = {
      syntheticRoute: 'bridge',
      origin: 'http://127.0.0.1:1',
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
      channelSecret: `synthetic-channel-${randomUUID()}`,
      profileId: options.profileId,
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
      app = withLegacyClock(
        createServer,
        config,
        { mediaEnabled: web.mediaStore !== undefined, historyId },
        withLegacyClock(discardLog),
      )
      if (options.bootstrapFault === 'close_socket') {
        app.addHook('onSend', async (request, reply, payload) => {
          if (request.url === '/api/v1/bootstrap') {
            reply.raw.destroy()
          }
          return payload
        })
      }
      withLegacyClock(
        registerCapture,
        app,
        api.pool,
        config,
        undefined,
        undefined,
        matchCaptureHooks(config),
      )
      withLegacyClock(registerProcessing, app, api.pool, config, lockCaptureForEdit)
      if (web.matchSweep) {
        registerMatchSweep(
          app,
          api.url,
          config,
          web.matchSweep.reader,
          web.matchSweep.log,
          systemClock,
        )
      }
      registerAgents(app, api.pool, config)
      if (web.live) {
        withLegacyClock(registerLive, app, api.pool, config, historyId, withLegacyClock(discardLog))
      }
      if (web.mediaStore) {
        registerMediaRoutes(app, api.pool, config, web.mediaStore)
      }
      if (web.readOnlyInventoryActivity) {
        const inventory = withLegacyClock(
          manualService,
          db.pool,
          config,
          undefined,
          undefined,
          undefined,
          withLegacyClock(discardLog),
        )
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
      if (body !== undefined) {
        await claimLotGroups(writer.pool, config, lotClaimRuns(withLegacyClock(discardLog)))
      }
      return response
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
      start,
      stop,
      seedCapture,
      dispose,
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
