import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import type { SignInMode } from '#/access/start.ts'
import { registerCatalogueLookups } from '#/agents/catalogue-lookup/serve.service.ts'
import type { CredentialCommandClient } from '#/agents/credentials/credential-command-channel.ts'
import type { CommandLocks } from '#/agents/credentials/credential-commands.service.ts'
import { registerAgents } from '#/agents/routes.ts'
import { attentionReader } from '#/attention/reader.service.ts'
import { registerAttention } from '#/attention/routes.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { registerCapture } from '#/capture/routes.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import type { DevConfig } from '#/config.ts'
import { scopedConnectionStatus, targetHealthReport } from '#/header/binding.service.ts'
import { registerHeader } from '#/header/routes.ts'
import { headerWork } from '#/header/work.service.ts'
import { registerInventoryCredential } from '#/inventory/credential-routes.ts'
import type { ReadTarget } from '#/inventory/read-target.ts'
import { registerLive } from '#/live/routes.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import type { DatasheetSources } from '#/media/fetch/datasheet-fetch.service.ts'
import { registerMediaRoutes } from '#/media/routes.ts'
import { applyTarget } from '#/operations/apply-target.service.ts'
import { registerReadiness } from '#/operations/readiness.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { fieldQuestionHooks } from '#/processing/field-questions.service.ts'
import { matchCaptureHooks } from '#/processing/match/match.service.ts'
import { registerMatchSweep } from '#/processing/match/sweep.service.ts'
import { registerProcessing } from '#/processing/routes.ts'
import { unreadableBatches } from '#/processing/unreadable-batches.ts'
import { existingValuesReader } from '#/records/existing.ts'
import { partHoldingsReader } from '#/records/holdings.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { registerRecords } from '#/records/routes.ts'
import {
  catalogueDraftsDeployed,
  existingPartChangesDeployed,
  stageEffectsDeployed,
  stockDetailsDeployed,
} from '#/review/authority.service.ts'
import { orderSettings } from '#/review/purchase-order/order-settings.service.ts'
import { registerManual } from '#/review/routes.ts'
import type { Clock } from '#/time/clock.ts'
import type { TargetReads } from './target-reads.ts'

/**
 * What the routes stand on. An absent part leaves its routes out, or has them say so. Each is
 * given, `undefined` when absent, so a new part doesn't compile until every caller decides on it.
 */
export interface WebParts {
  config: DevConfig
  processing: ProcessingConfig
  /** Without one, only readiness is served. */
  database: WebDatabase | undefined
  signIn: SignInMode | undefined
  /** The deployment approvals write through; none for a read-only target. */
  deploymentId: string | undefined
  readOrigin: string | undefined
  /** Without one, the media routes are left out. */
  media: WebMedia | undefined
  /** InvenTree's reads. Each absent one is answered as unavailable. */
  reads: Partial<TargetReads>
  /** Lets Settings replace the read token. */
  readToken: { secretsDir: string | undefined; target: ReadTarget | undefined } | undefined
  /** Lets Settings send the worker credential commands. */
  credentials: { worker: CredentialCommandClient; locks: CommandLocks } | undefined
  /** Starts the process's own polling and searching once the server is ready. */
  background: { databaseUrl: string; clock: Clock } | undefined
  /** Lets a batch ask for a purchase order, which the app doesn't offer yet. */
  orders: boolean
}

/** The pools the routes read through. `main.ts` says why each is its own. */
export interface WebDatabase {
  pool: Pool
  projection: Pool
  health: Pool
  historyId: string | undefined
}

export interface WebMedia {
  store: BlobStore
  /** Private cache of region crops, never inside the blob store. */
  cropCacheDir?: string
  datasheets?: DatasheetSources
}

/** Registers everything the web process serves over `createServer`, in `main.ts` and in tests. */
export async function registerWeb(app: FastifyInstance, parts: WebParts) {
  const { config, processing, database, signIn, deploymentId, readOrigin, media, reads } = parts
  const mediaEnabled = media !== undefined
  registerReadiness(
    app,
    database?.pool,
    config,
    mediaEnabled,
    processing.profileId,
    deploymentId,
    signIn?.ready,
  )
  if (!database) {
    return
  }

  const { pool } = database
  const manualConfig = { ...config, deploymentId, readOrigin, mediaEnabled }

  const requireContext = () => requireCurrentTargetContext(pool, config)

  registerLive(app, database.projection, config, database.historyId)
  signIn?.register(app)
  registerCapture(app, pool, config, reads.capture, reads.catalogue, {
    ...matchCaptureHooks(processing),
    ...fieldQuestionHooks(processing),
    ...(parts.orders ? { orderSettings: orderSettings(pool, config, reads.orders) } : {}),
  })
  const readRecords = recordsReader(pool, config, processing, mediaEnabled, {
    stageEffects: stageEffectsDeployed(manualConfig),
    stockDetails: stockDetailsDeployed(manualConfig),
    catalogueCreation: catalogueDraftsDeployed(manualConfig),
    existingPartChanges: existingPartChangesDeployed(manualConfig),
  })
  registerProcessing(app, pool, processing, lockCaptureForEdit, readRecords.subjectsOf)
  registerAgents(app, pool, processing, undefined, parts.credentials)

  // Fixed for this process: the deployment it was started with and its designation.
  const writes = await applyTarget(pool, deploymentId, config.targetId)
  const connection = scopedConnectionStatus(
    database.health,
    { ...config, applyTarget: writes },
    readOrigin,
    reads.probe,
    reads.serverVersion,
    parts.readToken?.target?.holder,
    targetHealthReport(),
  )
  if (parts.background) {
    const { databaseUrl, clock } = parts.background
    registerCatalogueLookups(app, pool, config, reads.lookups, clock)
    // Match's searches run here, the process that holds the target-bound reader.
    registerMatchSweep(app, databaseUrl, processing, reads.match, clock)
    app.addHook('onReady', async () => connection.start())
    app.addHook('preClose', async () => connection.stop())
  }

  const fieldQuestions = fieldQuestionMemory()
  const unreadable = unreadableBatches()
  registerHeader(app, config, connection, (batchId) =>
    headerWork(pool, { ...manualConfig, ...processing }, batchId, fieldQuestions, unreadable),
  )
  registerInventoryCredential(app, {
    secretsDir: parts.readToken?.secretsDir,
    target: parts.readToken?.target,
    fence: requireContext,
    changed: () => connection.reset(),
  })
  if (media) {
    registerMediaRoutes(app, pool, config, media.store, media.cropCacheDir, media.datasheets)
  }

  // The attention reads write no records.
  const readAttention = attentionReader(pool, manualConfig, readRecords.withProcessing)
  registerAttention(app, config, readAttention)
  registerRecords(
    app,
    config,
    readRecords,
    reads.record &&
      reads.match && {
        read: existingValuesReader({
          targetContextId: config.targetContextId,
          read: reads.record,
        }),
        part: partHoldingsReader(reads.match),
        fence: requireContext,
      },
  )
  registerManual(
    app,
    pool,
    manualConfig,
    reads.capture,
    reads.attachments,
    processing,
    { reader: reads.match, orders: reads.orders },
    signIn?.gate.requireFreshAccess,
    fieldQuestions,
    unreadable,
  )
}
