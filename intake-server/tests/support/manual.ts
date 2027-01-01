import { settingsSave } from '@invimport/contracts/testing'
import { manualSignIn } from './manual-sign-in.ts'
import { WEB_CONNECTION_LIMIT } from '#/dev/connection-limit.ts'
import { registerLive } from '#/live/routes.ts'
import { registerProcessing } from '#/processing/routes.ts'
import { registerAttention } from '#/attention/routes.ts'
import { attentionReader } from '#/attention/reader.service.ts'
import { registerRecords } from '#/records/routes.ts'
import { recordsReader } from '#/records/reader.service.ts'
import {
  catalogueDraftsDeployed,
  existingPartChangesDeployed,
  stageEffectsDeployed,
  stockDetailsDeployed,
} from '#/review/authority.service.ts'
import { partHoldingsReader } from '#/records/holdings.ts'
import { existingValuesReader } from '#/records/existing.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import { grantAgentWriter, grantProcessing } from '#/processing/grants.ts'
import { registerAgents } from '#/agents/routes.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import {
  FOURTH_EFFECTS_BUILD,
  OWNED_FOURTH_EFFECTS_CAPABILITY,
  FIFTH_EFFECTS_BUILD,
  DESIGNATED_FIFTH_EFFECTS_CAPABILITY,
  OWNED_FIFTH_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { realpath } from 'node:fs/promises'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { grantMedia } from '#/media/grants.ts'
import type { DatasheetSources } from '#/media/fetch/datasheet-fetch.service.ts'
import { registerMediaRoutes } from '#/media/routes.ts'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HISTORY_HEADER } from '@invimport/contracts'
import type {
  CaptureEditDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { cloneFormedTemplate, isolatedDatabase, logTestRole, seedAuthority } from './database.ts'
import { inventoryFake } from '../fixtures/inventory-fake.ts'
import type { FakeBehaviour } from '../fixtures/inventree-1.5.0-shared.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '../fixtures/inventree-1.5.0-tokens.ts'
import { DEFAULT_POOL_CONNECTIONS, database } from '#/db/database.ts'
import { grantAccess } from '#/access/grants.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { grantCapture } from '#/capture/grants.ts'
import { grantManual } from '#/review/grants.ts'
import { durableExclusive } from '#/execution/ownership.service.ts'
import { createServer } from '#/api/server.ts'
import { readHistoryId } from '#/operations/history-identity.service.ts'
import { registerCapture } from '#/capture/routes.ts'
import { registerManual } from '#/review/routes.ts'
import { captureRead } from '#/capture/read.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader, type MatchReader } from '#/inventory/match-reads.ts'
import { orderReader } from '#/inventory/order-reads.ts'
import { orderSettings } from '#/review/purchase-order/order-settings.service.ts'
import { matchCaptureHooks } from '#/processing/match/match.service.ts'
import { insertDeploymentDesignation } from '#/execution/deployments.service.ts'
import { transaction } from '#/db/database.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { clientLevel } from './client-level.ts'
import type { Own } from '@invimport/test-kit/owned'

/** The effects deployment the options ask for: `/5`, as the app deploys, unless they ask for `/4`. */
function effectsDeployment(options: { fourth?: boolean; designated?: boolean }) {
  if (options.fourth) {
    return { capability: OWNED_FOURTH_EFFECTS_CAPABILITY, build: FOURTH_EFFECTS_BUILD } as const
  }
  const capability = options.designated
    ? DESIGNATED_FIFTH_EFFECTS_CAPABILITY
    : OWNED_FIFTH_EFFECTS_CAPABILITY
  return { capability, build: FIFTH_EFFECTS_BUILD } as const
}

export type ManualFixture = Awaited<ReturnType<typeof manualFixture>>

/** The batch `seedCapture` makes, as it was when its last edit was saved. */
interface SeededBatch {
  batch: CaptureSnapshotDto
  a: CaptureSnapshotDto['lots'][number]
  b: CaptureSnapshotDto['lots'][number]
  partId: string
}

/** A sealed database holding one seeded batch and its deployment, for `manualFixture` to clone. */
export interface SeededSource {
  databaseName: string
  identity: { actor: string; target: string; context: string }
  deployment: { id: string; epoch: string }
  seeded: SeededBatch
}

/** What a manual fixture serves and who it is for. */
export interface ManualFixtureOptions {
  media?: boolean
  /** Offers Fetch PDF over these, with `media`. */
  datasheets?: DatasheetSources
  /**
   * An `owned-fake-effects/4` deployment on build `bench-effects/4`, which preparation encodes
   * `bench-effects-plan/4` for, in place of `/5`'s.
   */
  fourth?: boolean
  /**
   * Names a designated server's capability, for what preparation says of one.
   * Nothing can be applied: only a designated profile may hold it.
   */
  designated?: boolean
  /**
   * Also serves synthetic Processing on the same disposable database, for connected journeys.
   * Preparation has no Match step without `match`.
   */
  processing?: boolean
  /** Serves the app in sign-in mode, with the owner signed in through a test issuer. */
  signIn?: boolean
  /**
   * Serves Match on the same database: Capture's Match hooks, and Match's reads over the fake for both
   * the sweep and preparation's validation. Implies `processing`. Without it, `/5`'s preparation
   * still reads the catalogue lists its new drafts could clash with, as `main.ts` lets it.
   */
  match?: boolean
  /**
   * Also gives the Examine lead and lot sessions their roles and agent settings, so a test can
   * form agent-made lots with `formedBatch` on this fixture. Implies `match`.
   */
  sessions?: boolean
  /** Wraps the Match reader preparation's validation uses, such as to act between its reads. */
  wrapMatchReader?: (reader: MatchReader) => MatchReader
  /** Lets a batch ask for a purchase order, which the app doesn't offer yet. */
  orders?: boolean
  retainedRoot?: string
  /**
   * Clones this database instead of seeding one, with its own roles, blob root, gate and fake.
   * The other options must be those it was sealed with.
   */
  source?: SeededSource
}

/** Only fresh synthetic roles/credentials and random isolated databases on the shared owned PG. */
export async function manualFixture(
  options: ManualFixtureOptions = {},
  /**
   * Registers each allocation's release as it is made, so a setup that fails partway is still
   * cleaned up. The owner releases everything; `dispose` is then refused.
   */
  own?: Own,
) {
  if (own) {
    return buildManualFixture(options, own, true)
  }
  if (options.retainedRoot) {
    // Its folder and database are kept whatever happens here.
    return buildManualFixture(options, () => {}, false)
  }
  const releases: (() => Promise<void>)[] = []
  try {
    return await buildManualFixture(options, (release) => releases.push(release), false)
  } catch (error) {
    // The caller gets no fixture to dispose, so what setup made is released here.
    throw await releasedAfter(error, releases.reverse())
  }
}

/** Runs every release, and gives the error to throw: `error`, with any release that failed too. */
async function releasedAfter(error: unknown, releases: readonly (() => Promise<void>)[]) {
  const failures: unknown[] = []
  for (const release of releases) {
    await release().catch((failure: unknown) => {
      failures.push(failure)
    })
  }
  return failures.length > 0
    ? new AggregateError([error, ...failures], 'manual_fixture_cleanup_failed')
    : error
}

async function buildManualFixture(
  options: ManualFixtureOptions,
  /** Takes each allocation's release as it is made. */
  release: Own,
  /** Whether the caller's owner releases everything, so `dispose` is refused. */
  owned: boolean,
) {
  if (options.sessions) {
    options = { ...options, match: true }
  }
  if (options.match) {
    options = { ...options, processing: true }
  }
  const { build, capability } = effectsDeployment(options)
  const { source } = options
  const db = source
    ? await cloneFormedTemplate(source.databaseName)
    : await isolatedDatabase(options.retainedRoot ? { retainedDev: true } : {})
  release(() => db.dispose())
  const identity = source
    ? { ...source.identity }
    : await seedAuthority(db.pool, options.designated ? { profile: 'designated-inventree' } : {})
  const root = options.retainedRoot
    ? await realpath(options.retainedRoot)
    : await realpath(await mkdtemp(join(tmpdir(), 'bench-manual-')))
  release(() => rm(root, { recursive: true, force: true }))
  const blobRoot = join(root, 'blobs')
  const store = options.media
    ? await BlobStore.initialize(blobRoot, await readMediaStoreIdentity(db.pool))
    : undefined
  const roles: string[] = []
  const connections: ReturnType<typeof database>[] = []
  async function dropRole(name: string) {
    await db.pool.query(`DROP OWNED BY ${name} CASCADE`)
    await db.pool.query(`DROP ROLE ${name}`)
  }
  const fakeBehaviour: FakeBehaviour = options.fourth ? 'inventree-1.5.0' : 'inventree-1.5.0-fifth'
  let fake = await inventoryFake(db.pool, 0, true, true, true, fakeBehaviour)
  release(() => fake.close())
  // The app reads through the fake's own origin, so nothing contacts the designated one.
  const origin = options.designated ? 'https://inventory.example' : fake.origin
  const deploymentId = source?.deployment.id ?? randomUUID()
  const epoch = source?.deployment.epoch ?? randomUUID()
  await transaction(db.pool, async (client) => {
    if (source) {
      // The cloned rows name the sealed fixture's fake. Nothing else in the database does.
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query('UPDATE executor_deployment SET origin = $2 WHERE id = $1', [
        deploymentId,
        origin,
      ])
      await client.query(
        'UPDATE executor_origin_target SET listener = executor_origin_listener($2) WHERE target_id = $1',
        [identity.target, origin],
      )
      return
    }
    await client.query('INSERT INTO executor_deployment VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [
      deploymentId,
      epoch,
      identity.target,
      identity.context,
      origin,
      'manual-owned-fake-1',
      build,
      capability,
    ])
    if (options.designated) {
      await insertDeploymentDesignation(client, {
        deploymentId,
        targetId: identity.target,
        contextId: identity.context,
        kind: 'external',
        label: 'Test server',
        origin,
        capability,
        writerUsername: 'intake-writer',
        writerUserId: '3',
        apiVersion: 570,
      })
    }
  })
  const gateRoot = join(root, 'gate')
  await mkdir(gateRoot, { mode: 0o700 })
  await mkdir(join(gateRoot, 'witnesses'), { mode: 0o700 })
  await durableExclusive(
    join(gateRoot, 'activation.json'),
    canonical({
      enabled: true,
      deploymentId,
      epoch,
      targetId: identity.target,
      contextId: identity.context,
      origin,
      continuity: 'manual-owned-fake-1',
      build,
      capability,
    }),
  )
  // The api role carries this fixture's pool and a `main.ts` web child at once.
  async function role(
    purpose: 'api' | 'runner' | 'apply' | 'scheduler' | 'processing' | 'agent_writer',
  ) {
    const name = `intake_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    roles.push(name)
    logTestRole(name)
    await db.pool.query(
      `CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${purpose === 'api' ? DEFAULT_POOL_CONNECTIONS + WEB_CONNECTION_LIMIT : 6}`,
    )
    release(() => dropRole(name))
    if (purpose === 'api') {
      await grantFoundation(db.pool, name)
      await grantAccess(db.pool, name)
      await grantCapture(db.pool, name)
      // What the web's reads take without Processing served: a batch's jobs and questions, Match's
      // included, and its lead's sealed input, which says whether the Match gate applies.
      await db.pool.query(
        `GRANT SELECT ON processing_job,processing_question,processing_attempt,processing_input,
           processing_match,processing_match_question TO ${name}`,
      )
      if (options.media) {
        await grantMedia(db.pool, name, 'api')
      }
      // Preparing a `/5` plan reads who gave each value, as every deployment's API role may.
      if (options.processing || !options.fourth) {
        await grantProcessing(db.pool, name, 'api')
      }
    }
    if (purpose === 'processing') {
      await grantProcessing(db.pool, name, 'runner')
    } else if (purpose === 'agent_writer') {
      await grantAgentWriter(db.pool, name)
    } else if (purpose === 'scheduler') {
      await db.pool.query(`GRANT CREATE ON DATABASE ${db.name} TO ${name}`)
    } else {
      await grantManual(db.pool, name, purpose)
    }
    const url = new URL(db.url)
    url.username = name
    url.password = password
    const connection = database(url.toString())
    connections.push(connection)
    release(() => connection.close())
    return { name, url: url.toString(), ...connection }
  }
  const api = await role('api')
  const runner = await role('runner')
  const apply = await role('apply')
  const scheduler = await role('scheduler')
  const processingRunner = options.processing ? await role('processing') : undefined
  const writer = options.sessions ? await role('agent_writer') : undefined
  const profile: TargetProfile = {
    kind: 'owned-disposable' as const,
    targetId: identity.target,
    contextId: identity.context,
    origin,
    protectedOrigins: ['https://protected.invalid'],
    // The runner holds the writer token and the web the reader's, as the fake checks.
    credential: FAKE_WRITER_TOKEN,
    effectsCapability: capability,
  }
  const runnerConfig: ManualRunnerConfig = {
    runnerDatabaseUrl: runner.url,
    schedulerDatabaseUrl: scheduler.url,
    applyDatabaseUrl: apply.url,
    gateRoot,
    deploymentId,
    profile,
    ...(options.media ? { mediaBlobRoot: blobRoot } : {}),
  }
  const runnerConfigPath = join(root, 'runner.json')
  await writeFile(runnerConfigPath, JSON.stringify(runnerConfig), { mode: 0o600 })
  const config = {
    origin: 'http://127.0.0.1:1',
    actorId: identity.actor,
    targetId: identity.target,
    targetContextId: identity.context,
    credentialRef: 'owned_manual_fixture',
    apiKey: FAKE_READER_TOKEN,
    deploymentId,
    readOrigin: origin,
    ...(options.media ? { mediaEnabled: true } : {}),
    ...(options.processing ? { channelSecret: `synthetic-channel-${randomUUID()}` } : {}),
    profileId: 'synthetic-session/1' as const,
  }
  const transport = inventoryTransport({
    ...profile,
    origin: fake.origin,
    kind: 'protected-read-only',
    credential: FAKE_READER_TOKEN,
  })
  const read = captureRead((operation) =>
    transport.read({ targetId: identity.target, contextId: identity.context }, operation),
  )
  const targetBinding = { targetId: identity.target, contextId: identity.context }
  const matchReads = matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(targetBinding, operation, timeoutMs),
    read: (operation) => transport.read(targetBinding, operation),
    targetContextId: identity.context,
  })
  const orderReads = orderReader({
    matchList: (operation, timeoutMs) => transport.matchList(targetBinding, operation, timeoutMs),
    read: (operation) => transport.read(targetBinding, operation),
    readOrders: (operation, timeoutMs) => transport.readOrders(targetBinding, operation, timeoutMs),
  })
  const signIn = options.signIn ? await manualSignIn(config, api.pool) : undefined
  release(async () => signIn?.issuer.close())
  /** Every route the app registered, for tests that walk them. */
  const routes: { method: string; url: string }[] = []
  let app: ReturnType<typeof createServer> | undefined
  let token = ''
  let historyId = ''
  async function start() {
    // Read as the web role, as `main.ts` does.
    historyId = await readHistoryId(api.pool)
    const served = signIn?.serve()
    app = createServer(config, { mediaEnabled: Boolean(store), historyId }, served?.gate)
    routes.length = 0
    app.addHook('onRoute', ({ method, url }) => {
      routes.push(...[method].flat().map((name) => ({ method: name, url })))
    })
    served?.register(app)
    registerLive(app, api.pool, config, historyId)
    registerCapture(app, api.pool, config, read, undefined, {
      ...(options.match ? matchCaptureHooks(config as never) : { afterEdit: async () => {} }),
      ...(options.orders ? { orderSettings: orderSettings(api.pool, config, orderReads) } : {}),
    })
    registerManual(
      app,
      api.pool,
      config,
      read,
      {
        metadata: (pk) =>
          transport.readPartAttachmentMetadata(
            { targetId: identity.target, contextId: identity.context },
            pk,
          ),
        file: (input) =>
          transport.readPartAttachmentFile(
            { targetId: identity.target, contextId: identity.context },
            input,
          ),
      },
      // TODO(#1455): no real server lacks a profile. Without one, preparation has no Match step.
      (options.match ? config : { ...config, channelSecret: '', profileId: undefined }) as never,
      { reader: (options.wrapMatchReader ?? ((value) => value))(matchReads), orders: orderReads },
      served?.gate.requireFreshAccess,
    )
    if (store) {
      registerMediaRoutes(app, api.pool, config, store, undefined, options.datasheets)
    }
    const readRecords = recordsReader(
      api.pool,
      config,
      options.processing ? (config as never) : undefined,
      Boolean(store),
      {
        stageEffects: stageEffectsDeployed(config),
        stockDetails: stockDetailsDeployed(config),
        catalogueCreation: catalogueDraftsDeployed(config),
        existingPartChanges: existingPartChangesDeployed(config),
      },
    )
    registerRecords(app, config, readRecords, {
      read: existingValuesReader({
        targetContextId: identity.context,
        read: (operation) =>
          transport.read({ targetId: identity.target, contextId: identity.context }, operation),
      }),
      part: partHoldingsReader(matchReads),
      fence: () => requireCurrentTargetContext(api.pool, config),
    })
    if (options.sessions) {
      registerAgents(app, api.pool, config as never)
    }
    if (options.processing) {
      registerProcessing(app, api.pool, config as never, lockCaptureForEdit)
      registerAttention(app, config, attentionReader(api.pool, config, readRecords.withProcessing))
    }
    config.origin = await app.listen({ host: '127.0.0.1', port: 0 })
    await authenticate()
  }
  async function authenticate() {
    await signIn?.signIn()
    const headers = signIn?.headers() ?? {}
    token = (await (await fetch(`${config.origin}/api/v1/bootstrap`, { headers })).json())
      .csrf_token
  }
  async function stop() {
    await app?.close()
    app = undefined
  }
  async function http(
    path: string,
    body?: unknown,
    key = randomUUID(),
    /** Headers in place of a current build's, such as an older read level. */
    levels: Record<string, string | undefined> = clientLevel,
  ) {
    const response = await fetch(`${config.origin}/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: config.origin,
        ...signIn?.headers(),
        ...Object.fromEntries(
          Object.entries(levels).filter((entry): entry is [string, string] => !!entry[1]),
        ),
        [HISTORY_HEADER]: historyId,
        'x-intake-csrf': token,
        'idempotency-key': key,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, value: await response.json() }
  }
  release(() => stop())
  await start()

  /** A seeded batch as tests use it: its latest snapshot, and edits that keep that up to date. */
  function seededCapture({ batch: saved, a, b, partId }: SeededBatch) {
    let batch = saved
    return {
      get batch() {
        return batch
      },
      a,
      b,
      partId,
      async edit(change: CaptureEditDto['change']) {
        batch = await editCapture(batch, change)
      },
    }
  }

  async function editCapture(batch: CaptureSnapshotDto, change: CaptureEditDto['change']) {
    const result = await http(`/batches/${batch.id}/edits`, {
      expected_revision: batch.revision,
      change,
    })
    if (result.status !== 200) {
      throw new Error(`manual_fixture_edit_failed:${JSON.stringify(result.value)}`)
    }
    return result.value as CaptureSnapshotDto
  }

  let usersClosed: Promise<void> | undefined
  let sealed = false
  /** Closes everything that uses the database, once. The roles and the files stay. */
  function closeUsers() {
    usersClosed ??= closeEveryUser()
    return usersClosed
  }

  async function closeEveryUser() {
    await stop()
    await signIn?.issuer.close()
    await fake.close()
    for (const connection of connections) {
      await connection.close()
    }
  }

  return {
    db,
    store,
    identity,
    root,
    gateRoot,
    config,
    api,
    runner,
    apply,
    scheduler,
    runnerConfig,
    runnerConfigPath,
    processingRunner,
    /** The lead session's `agent_writer` role, with `sessions`. */
    writer,
    /** Match's reads over the fake, as the API's sweep uses them. */
    matchReader: matchReads,
    http,
    routes,
    /** Present with `signIn`. */
    signIn,
    csrfToken: () => token,
    start,
    stop,
    authenticate,
    get fake() {
      return fake
    },
    async restartFake() {
      const port = fake.port
      await fake.close()
      fake = await inventoryFake(db.pool, port, true, true, true, fakeBehaviour)
    },
    async seedCapture() {
      const created = await http('/batches', {
        title: 'Two physical packets',
        note: 'Human counted A=17 and B=23. Keep original contributions separate.',
      })
      if (created.status !== 201) {
        throw new Error(`manual_fixture_create_failed:${JSON.stringify(created.value)}`)
      }
      let batch = created.value as CaptureSnapshotDto
      async function edit(change: CaptureEditDto['change']) {
        batch = await editCapture(batch, change)
      }
      await edit({ kind: 'add_part', label: 'Shared existing resistor' })
      const partId = batch.parts[0].id
      await edit({
        kind: 'add_lot',
        label: 'Packet A',
        note: '17 counted pieces.',
        part_subject_id: partId,
      })
      await edit({
        kind: 'add_lot',
        label: 'Packet B',
        note: '23 counted pieces.',
        part_subject_id: partId,
      })
      const a = batch.lots.find((value) => value.label === 'Packet A')!
      const b = batch.lots.find((value) => value.label === 'Packet B')!
      async function observe(model: 'part' | 'location', pk: string) {
        const result = await http(`/batches/${batch.id}/observations`, { model, pk })
        if (result.status !== 201) {
          throw new Error('manual_fixture_observation_failed')
        }
        const observation = result.value as CaptureObservationDto
        return {
          mode: 'set' as const,
          value: {
            observation_id: observation.id,
            target_context_id: observation.target_context_id,
            model,
            pk: observation.pk,
          },
        }
      }
      await edit({ kind: 'part', id: partId, choice: await observe('part', '29') })
      await edit(settingsSave(batch, { default_location: await observe('location', '43') }))
      await edit({ kind: 'lot', id: a.id, quantity: { mode: 'set', value: '17' } })
      await edit({
        kind: 'lot',
        id: b.id,
        quantity: { mode: 'set', value: '23' },
        location: await observe('location', '48'),
      })
      return seededCapture({ batch, a, b, partId })
    },
    /** The batch the source was sealed with. */
    clonedCapture() {
      if (!source) {
        throw new Error('manual_fixture_has_no_source')
      }
      return seededCapture(structuredClone(source.seeded))
    },
    /**
     * Keeps the database, with no sessions, under `databaseName` for later fixtures to clone. Its
     * roles go with it, and this fixture is then finished.
     */
    async seal(databaseName: string, { batch, a, b, partId }: SeededBatch): Promise<SeededSource> {
      if (owned) {
        throw new Error('manual_fixture_released_by_owner')
      }
      await closeUsers()
      await db.retainAsTemplate(databaseName, roles)
      sealed = true
      await rm(root, { recursive: true, force: true })
      return {
        databaseName,
        identity,
        deployment: { id: deploymentId, epoch },
        seeded: structuredClone({ batch, a, b, partId }),
      }
    },
    async dispose() {
      if (owned) {
        throw new Error('manual_fixture_released_by_owner')
      }
      await closeUsers()
      // A sealed database is no longer this fixture's: the process that sealed it drops it.
      if (!sealed) {
        try {
          for (const name of [...roles].reverse()) {
            await dropRole(name)
          }
        } finally {
          // A seal that failed has closed the pool the roles are dropped through.
          await db.dispose()
        }
      }
      await rm(root, { recursive: true, force: true })
    },
  }
}
