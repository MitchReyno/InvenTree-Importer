import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { WEB_CONNECTION_LIMIT } from '#/dev/connection-limit.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output/storage.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { systemClock } from '#/time/clock.ts'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { HISTORY_HEADER } from '@invimport/contracts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { randomUUID } from 'node:crypto'
import type { CaptureEditDto, CaptureSnapshotDto } from '@invimport/contracts'
import { createServer } from '#/api/server.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'
import type { PartReader } from '#/inventory/match-reads.ts'
import { grantAgentWriter } from '#/processing/grants.ts'
import { DEFAULT_POOL_CONNECTIONS, database } from '#/db/database.ts'
import { cloneFormedTemplate, isolatedDatabase, seedAuthority } from './database.ts'
import { requestProcessingFixtureJson } from './processing-http.ts'
import { clientLevel } from './client-level.ts'
import type { SessionProfileId } from '#/processing/sessions/session-policy.ts'
import { registerFrontendAssets } from '#/api/frontend-assets.ts'
import { createLogin, grantLogin } from '#/dev/logins.ts'
import { registerWeb } from '#/web-routes.ts'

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
  /** Runs Match's sweep, and the web's other background work, over this reader (none: unavailable). */
  matchSweep?: { reader: PartReader | undefined }
  port?: number
  assets?: string
  mediaStore?: BlobStore
}

/** Each role carries this fixture's own pool, and what a process that a test starts holds with it. */
const CONNECTION_LIMITS = {
  // The app's Match sweep, or a `main.ts` child.
  api: DEFAULT_POOL_CONNECTIONS + WEB_CONNECTION_LIMIT,
  // A session worker, with its raw output connection.
  runner: DEFAULT_POOL_CONNECTIONS + PROCESSING_CONNECTION_LIMIT,
  // A session worker's own pool, and DBOS's.
  scheduler: 2 * DEFAULT_POOL_CONNECTIONS,
  // A session worker's writer pool.
  agent_writer: 2 * DEFAULT_POOL_CONNECTIONS,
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
      const { name, url } = await createLogin(db.pool, db.url, CONNECTION_LIMITS[purpose])
      runtimeRoles.push(name)
      notifyAllocation()
      if (purpose === 'agent_writer') {
        await grantAgentWriter(db.pool, name)
      } else {
        await grantLogin(db.pool, name, purpose === 'runner' ? 'processing' : purpose)
      }
      const connection = database(url)
      connections.push(connection)
      return { name, url, ...connection }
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
    } = options.source
      ? { ...options.source.config, origin: 'http://127.0.0.1:1' }
      : {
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
      await registerWeb(app, {
        config,
        processing: config,
        database: { pool: api.pool, projection: api.pool, health: api.pool, historyId },
        signIn: undefined,
        deploymentId: undefined,
        readOrigin: undefined,
        media: web.mediaStore && { store: web.mediaStore },
        reads: { match: web.matchSweep?.reader },
        readToken: undefined,
        credentials: undefined,
        background: web.matchSweep && { databaseUrl: api.url, clock: systemClock },
        orders: false,
      })
      if (web.assets) {
        await registerFrontendAssets(app, web.assets, undefined)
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
      // A command that queued lots leaves them unclaimed; the session worker's claim, which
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

/** A processing fixture the test releases when it ends. */
export async function ownedProcessingFixture(t: TestHooks) {
  const fixture = await processingFixture()
  testCleanup(t).after(() => fixture.dispose())
  return fixture
}
