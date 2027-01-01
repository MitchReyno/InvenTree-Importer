import '#/time/install.ts'
import { credentialCommandClient } from './agents/credentials/credential-command-channel.ts'
import { commandLocks } from './agents/credentials/credential-commands.service.ts'
import { devListenPort } from './dev/listen.ts'
import { accessSettings } from './access/settings.ts'
import { signInMode } from './access/start.ts'
import { createServer, LISTEN_TEXT } from './api/server.ts'
import { LIVE_PROJECTION_APPLICATION } from './live/projection-gate.service.ts'
import { compatibleSchema } from './operations/compatibility.service.ts'
import { readHistoryId } from './operations/history-identity.service.ts'
import { devConfig, processingConfig } from './config.ts'
import type { ProcessingConfig } from './processing/attempts/attempts.service.ts'
import { targetReads } from './target-reads.ts'
import { registerWeb } from './web-routes.ts'
import { webAccess } from './processing/sessions/session-policy.ts'
import { database } from './db/database.ts'
import { HTTP_CONNECTIONS } from './db/web-connections.ts'
import type { Pool } from 'pg'
import { readMediaStoreIdentity } from './media/blobs/store-identity.service.ts'
import { clock } from './time/clock.ts'
import { BlobStore } from './media/blobs/blob-store.service.ts'
import { pdfFetcher } from './media/fetch/source-fetch.ts'
import { protectedOrigins } from './media/fetch/source-policy.ts'
import { currentDatasheetUrl } from './processing/research-datasheet.service.ts'
import {
  claimStore,
  loadSavedCredential,
  openSecretsDir,
  requireUnpublished,
} from './inventory/credential-store.ts'
import { registerFrontendAssets } from './api/frontend-assets.ts'
import { configureReadTarget, readTargetBinding } from './inventory/read-target.ts'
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

/** The database connections the web process holds, and the credential commands two of them carry. */
function webDatabase(url: string, processing: ProcessingConfig) {
  // All of the API's connections (`WEB_CONNECTION_LIMIT`) but two: those for HTTP, one for live
  // projections and one for status fences, so neither a stalled projection nor a fence waits
  // behind the other's work; then one for credential command replies and one holding their
  // in-flight locks. The Match sweep's pool holds the other two.
  const db = database(url, HTTP_CONNECTIONS)
  const projection = database(url, 1, LIVE_PROJECTION_APPLICATION)
  const health = database(url, 1)
  const commandReply = database(url, 1)
  const commandLock = database(url, 1)
  const credentials = {
    worker: credentialCommandClient(commandReply.pool, db.pool, processing),
    locks: commandLocks(commandLock.pool),
  }
  let closed = false

  async function close() {
    if (closed) {
      return
    }
    closed = true
    await credentials.worker.close()
    await credentials.locks.close()
    await Promise.all(
      [db, projection, health, commandReply, commandLock].map((connection) => connection.close()),
    )
  }

  return {
    url,
    pool: db.pool,
    projection: projection.pool,
    health: health.pool,
    credentials,
    close,
  }
}

async function main(configure: typeof processingConfig) {
  const config = devConfig(process.env)
  const access = accessSettings(process.env, config)
  const processing = configure(config, process.env)
  const databaseUrl = process.env.INTAKE_DATABASE_URL
  const db = databaseUrl ? webDatabase(databaseUrl, processing) : undefined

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
    // Close hooks run last first, so the pools outlive everything registered after this.
    server.addHook('onClose', async () => db?.close())
    // Only reads cross this boundary. No browser-supplied origin/key.
    const readTarget = db ? configureReadTarget(config, readOrigin, saved) : undefined
    const reads = readTarget
      ? targetReads(readTarget.transport, {
          targetId: config.targetId,
          contextId: config.targetContextId,
        })
      : {}
    await registerWeb(server, {
      config,
      processing,
      database: db && {
        pool: db.pool,
        projection: db.projection,
        health: db.health,
        historyId,
      },
      signIn,
      deploymentId: process.env.INTAKE_DEPLOYMENT_ID,
      readOrigin,
      media: mediaStore && {
        store: mediaStore,
        // Region crops are cached privately beside, never inside, the blob store.
        cropCacheDir: `${process.env.INTAKE_BLOB_ROOT!.replace(/\/+$/, '')}-region-crops`,
        datasheets: {
          researchUrl: currentDatasheetUrl,
          fetch: pdfFetcher(protectedOrigins(process.env, config.origin)),
        },
      },
      reads,
      readToken: { secretsDir, target: readTarget },
      credentials: db?.credentials,
      background: db && { databaseUrl: db.url, clock },
      orders: false,
    })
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
    await db?.close()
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
