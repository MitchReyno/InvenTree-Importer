import '#/time/install.ts'
import { registerHeader } from './header/routes.ts'
import { scopedConnectionStatus, targetHealthReport } from './header/binding.service.ts'
import { fieldQuestionMemory } from './processing/field-question-memory.ts'
import { unreadableBatches } from './processing/unreadable-batches.ts'
import { headerWork } from './header/work.service.ts'
import { registerAgents } from './agents/routes.ts'
import {
  credentialCommandClient,
  type CredentialCommandClient,
} from './agents/credentials/credential-command-channel.ts'
import {
  commandLocks,
  type CommandLocks,
} from './agents/credentials/credential-commands.service.ts'
import { devListenPort } from './dev/listen.ts'
import { accessSettings } from './access/settings.ts'
import { signInMode } from './access/start.ts'
import { createServer, LISTEN_TEXT } from './api/server.ts'
import { registerLive } from './live/routes.ts'
import { LIVE_PROJECTION_APPLICATION } from './live/projection-gate.service.ts'
import { compatibleSchema } from './operations/compatibility.service.ts'
import { readHistoryId } from './operations/history-identity.service.ts'
import { registerReadiness } from './operations/readiness.ts'
import { applyTarget } from './operations/apply-target.service.ts'
import { devConfig, processingConfig } from './config.ts'
import { webAccess } from './processing/sessions/session-policy.ts'
import { database } from './db/database.ts'
import type { Pool } from 'pg'
import { readMediaStoreIdentity } from './media/blobs/store-identity.service.ts'
import { registerCapture } from './capture/routes.ts'
import { lockCaptureForEdit } from './capture/capture.service.ts'
import { matchCaptureHooks } from './processing/match/match.service.ts'
import { fieldQuestionHooks } from './processing/field-questions.service.ts'
import { registerCatalogueLookups } from './agents/catalogue-lookup/serve.service.ts'
import { lookupReaders } from './agents/catalogue-lookup/readers.service.ts'
import { registerMatchSweep } from './processing/match/sweep.service.ts'
import { clock } from './time/clock.ts'
import { matchReader } from './inventory/match-reads.ts'
import { orderReader } from './inventory/order-reads.ts'
import type { OrderRead } from './inventory/order-requests.ts'
import { registerProcessing } from './processing/routes.ts'
import { BlobStore } from './media/blobs/blob-store.service.ts'
import { registerMediaRoutes } from './media/routes.ts'
import { pdfFetcher } from './media/fetch/source-fetch.ts'
import { protectedOrigins } from './media/fetch/source-policy.ts'
import { currentDatasheetUrl } from './processing/research-datasheet.service.ts'
import { captureRead } from './capture/read.ts'
import { catalogueReader } from './capture/catalogue.ts'
import { registerManual } from './review/routes.ts'
import {
  catalogueDraftsDeployed,
  existingPartChangesDeployed,
  stageEffectsDeployed,
  stockDetailsDeployed,
} from './review/authority.service.ts'
import { orderSettings } from './review/purchase-order/order-settings.service.ts'
import { registerAttention } from './attention/routes.ts'
import { attentionReader } from './attention/reader.service.ts'
import { registerRecords } from './records/routes.ts'
import { recordsReader } from './records/reader.service.ts'
import { partHoldingsReader } from '#/records/holdings.ts'
import { existingValuesReader } from './records/existing.ts'
import { requireCurrentTargetContext } from './capture/target-context.service.ts'
import {
  inventoryTransport,
  type ListOperation,
  type MatchListOperation,
  type ReadOperation,
  type TargetBinding,
} from './inventory/transport.ts'
import {
  claimStore,
  loadSavedCredential,
  openSecretsDir,
  requireUnpublished,
} from './inventory/credential-store.ts'
import { registerFrontendAssets } from './api/frontend-assets.ts'
import { configureReadTarget, readTargetBinding } from './inventory/read-target.ts'
import { registerInventoryCredential } from './inventory/credential-routes.ts'
import { IntakeError } from './errors/intake-error.ts'
import { writeMarker } from './events/interface-lines.ts'
import { InvalidLogLevel, configureLog, configureLogFromEnvironment } from './events/log.ts'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { exitAfterDrainDeadline } from '#/drain-deadline.ts'
import { log } from '#/events/log.ts'

/** The built browser app, served as static files; secrets must never live under it. */
const FRONTEND_ASSETS = fileURLToPath(new URL('../../frontend/dist/', import.meta.url))
const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** Explicit opt-in only; never discovers a default directory or initializes without a DB. */
async function configuredMediaStore(env: NodeJS.ProcessEnv, pool?: Pool) {
  const root = env.INTAKE_BLOB_ROOT
  if (root === undefined) {
    return undefined
  }
  if (!pool) {
    throw new Error('media_database_required')
  }
  if (root.length === 0) {
    throw new Error('media_root_required')
  }

  const storeId = await readMediaStoreIdentity(pool)
  return BlobStore.initialize(root, storeId)
}

/** Startup refused with a fixed code; the error that refused it is its cause. */
class WebStartupRefused extends IntakeError {
  readonly code: string

  constructor(code: string, cause: unknown) {
    super(code, { cause })
    this.code = code
  }
}

function startupFailureCode(error: unknown) {
  if (error instanceof WebStartupRefused || error instanceof InvalidLogLevel) {
    return error.code
  }
  const safe = [
    'media_database_required',
    'media_root_required',
    'media_store_identity_mismatch',
    'database_version_quarantined',
    'secret_file_permissions',
    'secret_file_invalid',
    'invalid_secrets_directory',
    'secret_store_in_use',
    'unsupported_synthetic_route',
    'invalid_access_mode',
    'invalid_sign_in_issuer',
    'invalid_sign_in_client',
    'retired_setting_INTAKE_OWNER_USER_ID',
    'invalid_public_origin',
    'unsupported_processing_profile',
  ]
  return error instanceof Error && safe.includes(error.message)
    ? error.message
    : 'web_startup_refused'
}

/** Fixes this process's target on the read-only transport. Callers receive closures, not the transport. */
function bindReadOnlyTarget(
  transport: ReturnType<typeof inventoryTransport>,
  binding: TargetBinding,
) {
  return {
    read: (operation: ReadOperation) => transport.read(binding, operation),
    list: (operation: ListOperation, timeoutMs: number) =>
      transport.list(binding, operation, timeoutMs),
    matchList: (operation: MatchListOperation, timeoutMs: number) =>
      transport.matchList(binding, operation, timeoutMs),
    readOrders: (operation: OrderRead, timeoutMs: number) =>
      transport.readOrders(binding, operation, timeoutMs),
    probe: (signal: AbortSignal) => transport.probe(binding, signal),
    serverVersion: (signal: AbortSignal) => transport.serverVersion(binding, signal),
    attachments: {
      metadata: (pk: string) => transport.readPartAttachmentMetadata(binding, pk),
      file: (input: { pk: string; partPk: string; path: string }) =>
        transport.readPartAttachmentFile(binding, input),
    },
  }
}

async function main(configure: typeof processingConfig) {
  const config = devConfig(process.env)
  const access = accessSettings(process.env, config)
  const processing = configure(config, process.env)
  // Six of the API's eight connections (`WEB_CONNECTION_LIMIT`): two for HTTP, one for live
  // projections and, below, one for status fences, so neither a stalled projection nor a fence
  // waits behind the other's work; then one for credential command replies and one holding their
  // in-flight locks. The Match sweep's pool holds the other two.
  const db = process.env.INTAKE_DATABASE_URL
    ? database(process.env.INTAKE_DATABASE_URL, 2)
    : undefined
  const projectionDb = process.env.INTAKE_DATABASE_URL
    ? database(process.env.INTAKE_DATABASE_URL, 1, LIVE_PROJECTION_APPLICATION)
    : undefined
  let healthDb: ReturnType<typeof database> | undefined
  let commandReplyDb: ReturnType<typeof database> | undefined
  let commandLockDb: ReturnType<typeof database> | undefined
  let credentials: { worker: CredentialCommandClient; locks: CommandLocks } | undefined
  let closed = false

  const closeDatabase = async () => {
    if (!closed) {
      closed = true
      await credentials?.worker.close()
      await credentials?.locks.close()
      await Promise.all([
        db?.close(),
        projectionDb?.close(),
        healthDb?.close(),
        commandReplyDb?.close(),
        commandLockDb?.close(),
      ])
    }
  }

  // Releases this process's claim on the secrets directory; nothing to release until claimed.
  let releaseStore: () => Promise<void> = async () => undefined

  let server: ReturnType<typeof createServer> | undefined
  try {
    // A read-only refusal, before either store is opened or claimed.
    if (db && !(await compatibleSchema(db.pool))) {
      throw new Error('database_version_quarantined')
    }
    // A saved replacement other users could reach refuses startup, with or without a database.
    const readOrigin = process.env.INTAKE_READ_ORIGIN
    // Opened component by component, nothing followed unchecked; every later step uses its path.
    const secretsDir = await openSecretsDir(config.secretsDir)
    // The checkout too: the frontend dev server may serve any file in it.
    await requireUnpublished(secretsDir, [FRONTEND_ASSETS, REPOSITORY_ROOT])
    releaseStore = await claimStore(secretsDir)
    const saved = await loadSavedCredential(secretsDir, readTargetBinding(config, readOrigin))
    const mediaStore = await configuredMediaStore(process.env, db?.pool)
    // A restore happens only while this process is stopped, so one read serves its lifetime.
    const historyId = db ? await readHistoryId(db.pool) : undefined
    const signIn = await signInMode(access, config, {
      pool: db?.pool,
      secretsDir,
      deploymentId: process.env.INTAKE_DEPLOYMENT_ID,
    })
    server = createServer(
      config,
      {
        mediaEnabled: mediaStore !== undefined,
        noDatabase: db === undefined,
        historyId,
      },
      signIn?.gate,
    )
    server.addHook('onClose', releaseStore)
    registerReadiness(
      server,
      db?.pool,
      config,
      mediaStore !== undefined,
      process.env.INTAKE_PROCESSING_PROFILE,
      process.env.INTAKE_DEPLOYMENT_ID,
      signIn?.ready,
    )
    if (db) {
      registerLive(server, projectionDb!.pool, config, historyId)
      server.addHook('onClose', closeDatabase)
      signIn?.register(server)
      // Only the read closure crosses the capture boundary. No browser-supplied origin/key.
      const readTarget = configureReadTarget(config, readOrigin, saved)
      const transport = readTarget?.transport
      const targetReads = transport
        ? bindReadOnlyTarget(transport, {
            targetId: config.targetId,
            contextId: config.targetContextId,
          })
        : undefined
      const read = targetReads ? captureRead(targetReads.read) : undefined
      const catalogue = targetReads
        ? catalogueReader({
            list: targetReads.list,
            read: targetReads.read,
            targetContextId: config.targetContextId,
          })
        : undefined
      const lookups = targetReads
        ? lookupReaders({
            list: targetReads.list,
            matchList: targetReads.matchList,
            read: targetReads.read,
            targetContextId: config.targetContextId,
          })
        : undefined
      registerCatalogueLookups(server, db.pool, config, lookups, clock)
      const orders = targetReads && orderReader(targetReads)
      registerCapture(server, db.pool, config, read, catalogue, {
        ...matchCaptureHooks(processing),
        ...fieldQuestionHooks(processing),
        orderSettings: orderSettings(db.pool, config, orders),
      })
      const runtime = {
        deploymentId: process.env.INTAKE_DEPLOYMENT_ID,
        readOrigin: process.env.INTAKE_READ_ORIGIN,
        mediaEnabled: mediaStore !== undefined,
      }
      const manualConfig = { ...config, ...runtime }
      const headerConfig = { ...manualConfig, ...processing }
      registerProcessing(server, db.pool, processing, lockCaptureForEdit)
      // Match's searches run here, the process that holds the target-bound reader.
      const reader = targetReads
        ? matchReader({
            matchList: targetReads.matchList,
            read: targetReads.read,
            targetContextId: config.targetContextId,
          })
        : undefined
      registerMatchSweep(server, process.env.INTAKE_DATABASE_URL!, processing, reader, clock)
      commandReplyDb = database(process.env.INTAKE_DATABASE_URL!, 1)
      commandLockDb = database(process.env.INTAKE_DATABASE_URL!, 1)
      credentials = {
        worker: credentialCommandClient(commandReplyDb.pool, db.pool, processing),
        locks: commandLocks(commandLockDb.pool),
      }
      registerAgents(server, db.pool, processing, undefined, credentials)
      healthDb = database(process.env.INTAKE_DATABASE_URL!, 1)
      // Fixed for this process: the deployment it was started with and its designation.
      const writes = await applyTarget(db.pool, runtime.deploymentId, config.targetId)
      const connection = scopedConnectionStatus(
        healthDb.pool,
        { ...config, applyTarget: writes },
        runtime.readOrigin,
        targetReads?.probe,
        targetReads?.serverVersion,
        readTarget?.holder,
        targetHealthReport(),
      )
      server.addHook('onReady', async () => connection.start())
      server.addHook('preClose', async () => connection.stop())
      const fieldQuestions = fieldQuestionMemory()
      const unreadable = unreadableBatches()
      registerHeader(server, config, connection, (batchId) =>
        headerWork(db.pool, headerConfig, batchId, fieldQuestions, unreadable),
      )
      registerInventoryCredential(server, {
        secretsDir: secretsDir,
        target: readTarget,
        fence: () => requireCurrentTargetContext(db.pool, config),
        changed: () => connection.reset(),
      })
      if (mediaStore) {
        // Region crops are cached privately beside, never inside, the blob store.
        registerMediaRoutes(
          server,
          db.pool,
          config,
          mediaStore,
          `${process.env.INTAKE_BLOB_ROOT!.replace(/\/+$/, '')}-region-crops`,
          processing && {
            researchUrl: currentDatasheetUrl,
            fetch: pdfFetcher(protectedOrigins(process.env, config.origin)),
          },
        )
      }
      const readRecords = recordsReader(db.pool, config, processing, runtime.mediaEnabled, {
        stageEffects: stageEffectsDeployed(manualConfig),
        stockDetails: stockDetailsDeployed(manualConfig),
        catalogueCreation: catalogueDraftsDeployed(manualConfig),
        existingPartChanges: existingPartChangesDeployed(manualConfig),
      })
      registerAttention(
        server,
        config,
        // The attention reads write no records.
        attentionReader(db.pool, manualConfig, readRecords.withProcessing),
      )
      registerRecords(
        server,
        config,
        readRecords,
        targetReads &&
          reader && {
            read: existingValuesReader({
              targetContextId: config.targetContextId,
              read: targetReads.read,
            }),
            part: partHoldingsReader(reader),
            fence: () => requireCurrentTargetContext(db.pool, config),
          },
      )
      registerManual(
        server,
        db.pool,
        manualConfig,
        read,
        targetReads?.attachments,
        processing,
        { reader, orders },
        signIn?.gate.requireFreshAccess,
        fieldQuestions,
        unreadable,
      )
    }
    if (existsSync(FRONTEND_ASSETS)) {
      await registerFrontendAssets(server, FRONTEND_ASSETS, secretsDir)
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        log.info({ event: 'web_draining' })
        exitAfterDrainDeadline()
        void server!.close()
      })
    }
    await server.listen({
      host: '127.0.0.1',
      port: devListenPort(config.origin, process.env),
      ...LISTEN_TEXT,
    })
    // The launcher waits for this exact line on stdout. Every value is fixed text, so it is a
    // marker, never redacted.
    writeMarker(
      'stdout',
      JSON.stringify({
        event: 'web_ready',
        mode: 'restricted_local',
        web: webAccess(process.env.INTAKE_PROCESSING_PROFILE),
      }),
    )
  } catch (error) {
    // Best-effort teardown of a start that already failed; that failure is the one reported.
    await server?.close().catch(() => undefined)
    await releaseStore().catch(() => undefined)
    await closeDatabase()
    throw new WebStartupRefused(startupFailureCode(error), error)
  }
}

/** Configures the logger; false, with the refusal written, when `INTAKE_LOG_LEVEL` names no level. */
function logConfigured() {
  try {
    configureLogFromEnvironment('web', process.env)
    return true
  } catch (error) {
    // No minimum level exists yet, so the refusal is written under the strictest one.
    configureLog({ role: 'web', level: 'error' })
    log.error({ event: 'web_startup_refused', code: startupFailureCode(error) })
    process.exitCode = 1
    return false
  }
}

/** Starts the web process. Only a test's own entry module passes anything. */
export function startWeb(configure = processingConfig) {
  if (!logConfigured()) {
    return
  }
  main(configure).catch((error: unknown) => {
    log.error({ event: 'web_startup_refused', code: startupFailureCode(error), error })
    process.exitCode = 1
  })
}

if (import.meta.main) {
  startWeb()
}
