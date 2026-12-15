import '#/time/install.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { registerHeader } from './header/routes.ts'
import { scopedConnectionStatus, targetHealthReport } from './header/binding.service.ts'
import { headerWork } from './header/work.service.ts'
import { registerAgents } from './agents/routes.ts'
import {
  credentialCommandClient,
  type CredentialCommandClient,
} from './agents/credential-command-channel.ts'
import { commandLocks, type CommandLocks } from './agents/credential-commands.service.ts'
import { devListenPort } from './dev/listen.ts'
import { createServer, LISTEN_TEXT } from './api/server.ts'
import { registerLive } from './live/routes.ts'
import { LIVE_PROJECTION_APPLICATION } from './live/projection-gate.service.ts'
import { compatibleSchema } from './operations/compatibility.service.ts'
import { readHistoryId } from './operations/history-identity.service.ts'
import { registerReadiness } from './operations/readiness.ts'
import { applyTarget } from './operations/apply-target.service.ts'
import { catalogueCreationSwitch, cutoverPhase, devConfig, processingConfig } from './config.ts'
import { VM_AGENT_DRAIN_ENABLED } from './agents/drain-build.ts'
import {
  enterDrain,
  refuseFenceWithoutDrain,
  admitSwitchedChild,
} from './agents/vm-drain.service.ts'
import { webAccess } from './processing/session-policy.ts'
import { database } from './db/database.ts'
import type { Pool } from 'pg'
import { readMediaStoreIdentity } from './media/store-identity.service.ts'
import { registerCapture } from './capture/routes.ts'
import { lockCaptureForEdit } from './capture/capture.service.ts'
import { matchCaptureHooks } from './processing/match/match.service.ts'
import { registerMatchSweep } from './processing/match/sweep.service.ts'
import { systemClock } from './time/clock.ts'
import { matchReader } from './inventory/match-reads.ts'
import { registerProcessing } from './processing/routes.ts'
import { BlobStore } from './media/blob-store.service.ts'
import { registerMediaRoutes } from './media/routes.ts'
import { captureRead } from './capture/read.ts'
import { catalogueReader } from './capture/catalogue.ts'
import { registerManual } from './review/routes.ts'
import { catalogueDraftsDeployed, stageEffectsDeployed } from './review/authority.service.ts'
import { registerAttention } from './attention/routes.ts'
import { attentionReader } from './attention/reader.service.ts'
import { registerRecords } from './records/routes.ts'
import { recordsReader } from './records/reader.service.ts'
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
import {
  InvalidLogLevel,
  discardLog,
  processLog,
  processLogFromEnvironment,
  type EventLog,
} from './events/log.ts'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { exitAfterDrainDeadline } from '#/drain-deadline.ts'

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
    'vm_agent_drain_disabled',
    'invalid_vm_agent_drain',
    'unsupported_vm_agent_drain',
    'vm_agent_drain_database_required',
    'vm_agent_drain_incomplete',
    'vm_agent_drain_fence_unsupported',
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
    probe: (signal: AbortSignal) => transport.probe(binding, signal),
    serverVersion: (signal: AbortSignal) => transport.serverVersion(binding, signal),
    attachments: {
      metadata: (pk: string) => transport.readPartAttachmentMetadata(binding, pk),
      file: (input: { pk: string; partPk: string; path: string }) =>
        transport.readPartAttachmentFile(binding, input),
    },
  }
}

async function main(log: EventLog) {
  // Raw output's events are discarded in this process.
  rawOutputEvents.attach(discardLog(systemClock))
  const config = devConfig(process.env)
  // Checked at startup, so the switch outside the owned test fake refuses to start.
  const catalogueCreationTest = catalogueCreationSwitch(process.env, config)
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
    // Before anything is opened: the drain setting on a build without the drain refuses.
    const phase = cutoverPhase(process.env, VM_AGENT_DRAIN_ENABLED)
    if (phase && !db) {
      throw new Error('vm_agent_drain_database_required')
    }
    // Read-only refusals before either store is opened or claimed: a build without the drain
    // must leave an actor whose fence is set exactly as it found it.
    if (db && !(await compatibleSchema(db.pool))) {
      throw new Error('database_version_quarantined')
    }
    if (db) {
      await refuseFenceWithoutDrain(db.pool, config.actorId, VM_AGENT_DRAIN_ENABLED)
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
    // Before any route: a drain start fences the actor, a switched start admits only after it.
    if (db && phase === 'drain') {
      await enterDrain(db.pool, config.actorId, 'api')
    } else if (db && phase === 'switched') {
      await admitSwitchedChild(db.pool, config.actorId, 'api')
    }
    // A restore happens only while this process is stopped, so one read serves its lifetime.
    const historyId = db ? await readHistoryId(db.pool) : undefined
    server = createServer(
      config,
      {
        mediaEnabled: mediaStore !== undefined,
        noDatabase: db === undefined,
        historyId,
      },
      log,
      systemClock,
    )
    server.addHook('onClose', releaseStore)
    registerReadiness(
      server,
      db?.pool,
      config,
      mediaStore !== undefined,
      process.env.INTAKE_PROCESSING_PROFILE,
      process.env.INTAKE_DEPLOYMENT_ID,
    )
    if (db) {
      registerLive(server, projectionDb!.pool, config, historyId, log, systemClock)
      server.addHook('onClose', closeDatabase)
      // Only the read closure crosses the capture boundary. No browser-supplied origin/key.
      const readTarget = configureReadTarget(config, readOrigin, saved)
      const transport = readTarget?.transport
      const targetReads = transport
        ? bindReadOnlyTarget(transport, {
            targetId: config.targetId,
            contextId: config.targetContextId,
          })
        : undefined
      const read = targetReads ? captureRead(targetReads.read, log) : undefined
      const catalogue = targetReads
        ? catalogueReader({
            list: targetReads.list,
            read: targetReads.read,
            targetContextId: config.targetContextId,
            log,
            clock: systemClock,
          })
        : undefined
      const processing = processingConfig(config, process.env)
      registerCapture(
        server,
        db.pool,
        config,
        read,
        catalogue,
        matchCaptureHooks(processing),
        systemClock,
      )
      const runtime = {
        deploymentId: process.env.INTAKE_DEPLOYMENT_ID,
        readOrigin: process.env.INTAKE_READ_ORIGIN,
        mediaEnabled: mediaStore !== undefined,
      }
      const manualConfig = { ...config, ...runtime }
      const headerConfig = { ...manualConfig, ...processing }
      registerProcessing(server, db.pool, processing, lockCaptureForEdit, systemClock)
      // Match's searches run here, the process that holds the target-bound reader.
      const reader = targetReads
        ? matchReader({
            matchList: targetReads.matchList,
            read: targetReads.read,
            targetContextId: config.targetContextId,
          })
        : undefined
      registerMatchSweep(
        server,
        process.env.INTAKE_DATABASE_URL!,
        processing,
        reader,
        log,
        systemClock,
      )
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
        targetHealthReport(log),
        systemClock,
      )
      server.addHook('onReady', async () => connection.start())
      server.addHook('preClose', async () => connection.stop())
      registerHeader(
        server,
        config,
        connection,
        (batchId) => headerWork(db.pool, headerConfig, batchId, systemClock),
        systemClock,
      )
      registerInventoryCredential(server, {
        secretsDir: secretsDir,
        target: readTarget,
        fence: () => requireCurrentTargetContext(db.pool, config),
        changed: () => connection.reset(),
        log,
      })
      if (mediaStore) {
        // Region crops are cached privately beside, never inside, the blob store.
        registerMediaRoutes(
          server,
          db.pool,
          config,
          mediaStore,
          `${process.env.INTAKE_BLOB_ROOT!.replace(/\/+$/, '')}-region-crops`,
        )
      }
      const readRecords = recordsReader(db.pool, config, processing, runtime.mediaEnabled, {
        stageEffects: stageEffectsDeployed(manualConfig),
        catalogueCreation: catalogueDraftsDeployed(manualConfig, catalogueCreationTest),
      })
      registerAttention(
        server,
        config,
        // The attention reads write no records.
        attentionReader(
          db.pool,
          manualConfig,
          readRecords.withProcessing,
          discardLog(systemClock),
          systemClock,
        ),
      )
      registerRecords(
        server,
        config,
        readRecords,
        targetReads && {
          read: existingValuesReader({
            targetContextId: config.targetContextId,
            read: targetReads.read,
            clock: systemClock,
          }),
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
        { reader },
        log,
        systemClock,
      )
    }
    if (existsSync(FRONTEND_ASSETS)) {
      await registerFrontendAssets(server, FRONTEND_ASSETS, secretsDir)
    }
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        log.write('web_draining')
        exitAfterDrainDeadline(log)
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

/** The root logger, or a refusal already written when `INTAKE_LOG_LEVEL` names no level. */
function rootLog(): EventLog | undefined {
  try {
    return processLogFromEnvironment('web', process.env, systemClock)
  } catch (error) {
    // No minimum level exists yet; lifecycle records are written at any level.
    processLog({ role: 'web', level: 'error', clock: systemClock }).write('web_startup_refused', {
      code: startupFailureCode(error),
    })
    process.exitCode = 1
    return undefined
  }
}

const log = rootLog()
if (log) {
  main(log).catch((error: unknown) => {
    log.write('web_startup_refused', { code: startupFailureCode(error), error })
    process.exitCode = 1
  })
}
