import '#/time/install.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { cutoverPhase } from '#/config.ts'
import { VM_AGENT_DRAIN_ENABLED } from '#/agents/drain-build.ts'
import { EFFECTS_ACTIVATION_ENABLED } from '#/operations/effects-activation.service.ts'
import { migrateDevEffects } from './effects-migration.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { manualFixture } from '../../tests/support/manual.ts'
import type { Pool } from 'pg'
import { database } from '#/db/database.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output-storage.service.ts'
import {
  provisionStageRunnerConnections,
  raiseConnectionLimit,
  WEB_CONNECTION_LIMIT,
} from './connection-limit.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { grantProcessing, reportProcessingGrant } from '#/processing/grants.ts'
import type { EventLog } from '#/events/log.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { generatePassword, registerSecret, rolePasswordSql } from '#/redaction/secrets.ts'
import { grantMedia } from '#/media/grants.ts'
import { grantCaptureRead } from '#/capture/grants.ts'
import { grantProjection } from '#/operations/grants.ts'
import {
  assertStateServer,
  readDevState,
  schedulerUrl,
  type DevState,
  type FakeDevState,
  type LocalDevState,
} from './state.ts'
import { reownProcessingRows } from './scheduler-owner.ts'
import { developmentAdmin, serverIdentity } from './pg-identity.ts'
import { developmentTarget, type DevelopmentTarget } from './target.ts'
import { readonlyState } from './readonly-setup.ts'
import { readLocalInventree, readLocalWriter } from './local-inventree.ts'
import { removeLocalRunnerConfig, saveDevState, startLocalWriter } from './local-writer.ts'
import { setupRefusal } from './setup-refusal.ts'
import { ensureAgentWriter } from './agent-writer.ts'
import { bindRetainedRunner, grantRetainedRunner } from './retained-grants.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { grantCapture } from '#/capture/grants.ts'
import { grantManual } from '#/review/grants.ts'

function adminUrl() {
  return developmentAdmin(process.env)
}

async function newState(
  root: string,
  target: DevelopmentTarget,
  serverId: string,
  log: EventLog,
): Promise<DevState> {
  await writeFile(
    join(root, 'initializing'),
    'Retained first-setup marker. app.json records completed setup; inspect interrupted setup before retrying.\n',
    { flag: 'wx', mode: 0o600 },
  )
  const retained = join(root, 'retained')
  await mkdir(retained, { mode: 0o700 })
  const admin = await adminUrl()
  process.env.INTAKE_TEST_ADMIN_URL = admin.toString()
  process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE = 'owned-sandbox'
  if (target.kind !== 'fake') {
    const instanceId =
      target.kind === 'local-inventree'
        ? (await readLocalInventree(process.env)).instanceId
        : undefined
    const state = { ...(await readonlyState(root, target, instanceId, log)), serverId }
    await writeFile(join(root, 'app.json'), JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    return state
  }
  const fixture = await manualFixture({ media: true, effects: true, retainedRoot: retained })
  try {
    await fixture.stop()
    await grantProcessing(fixture.db.pool, fixture.api.name)
    await fixture.db.pool.query(`ALTER ROLE ${fixture.scheduler.name} CONNECTION LIMIT 12`)

    async function role(purpose: 'processing' | 'media' | 'fake') {
      const name = `intake_${randomUUID().replaceAll('-', '')}`
      const password = generatePassword()
      const limit = purpose === 'processing' ? PROCESSING_CONNECTION_LIMIT : 4
      await fixture.db.pool.query(
        `CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${limit}; ${rolePasswordSql(name, password)}`,
      )
      if (purpose === 'processing') {
        reportProcessingGrant(log, name, await grantProcessing(fixture.db.pool, name, 'runner'))
      }
      if (purpose === 'media') {
        await grantMedia(fixture.db.pool, name, 'decoder')
        await grantProjection(fixture.db.pool, name)
        await grantCaptureRead(fixture.db.pool, name)
        await fixture.db.pool.query(`GRANT UPDATE(revision) ON media_batch TO ${name}`)
      }
      if (purpose === 'fake') {
        const tables = await fixture.db.pool.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'fake\\_%' ESCAPE '\\'",
        )
        for (const table of tables.rows) {
          if (!/^fake_[a-z_]+$/.test(table.tablename)) {
            throw new Error('invalid_fake_table')
          }
          await fixture.db.pool.query(
            `GRANT SELECT,INSERT,UPDATE,DELETE ON ${table.tablename} TO ${name}`,
          )
        }
        const sequences = await fixture.db.pool.query<{ sequencename: string }>(
          "SELECT sequencename FROM pg_sequences WHERE schemaname='public' AND sequencename LIKE 'fake\\_%' ESCAPE '\\'",
        )
        for (const sequence of sequences.rows) {
          if (!/^fake_[a-z_]+$/.test(sequence.sequencename)) {
            throw new Error('invalid_fake_sequence')
          }
          await fixture.db.pool.query(
            `GRANT USAGE,SELECT ON SEQUENCE ${sequence.sequencename} TO ${name}`,
          )
        }
      }
      const url = new URL(fixture.api.url)
      url.username = name
      url.password = password
      return url.toString()
    }

    const state: FakeDevState = {
      version: 1,
      serverId,
      databaseName: fixture.db.name,
      identity: fixture.identity,
      apiUrl: fixture.api.url,
      processingUrl: await role('processing'),
      mediaUrl: await role('media'),
      fakeUrl: await role('fake'),
      runnerConfig: fixture.runnerConfig,
      runnerConfigPath: fixture.runnerConfigPath,
      blobRoot: join(retained, 'blobs'),
      channelSecret: registerSecret(randomBytes(32).toString('hex'), 'channel secret'),
    }
    await writeFile(join(root, 'app.json'), JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    return state
  } finally {
    await fixture.fake.close()
    await Promise.all([
      fixture.api.close(),
      fixture.runner.close(),
      fixture.apply.close(),
      fixture.scheduler.close(),
      fixture.db.close(),
    ])
  }
}

/**
 * A writable local start designates the stack and writes its runner's private configuration; a
 * read-only start removes that configuration, so no writer token stays on disk unused.
 */
async function localWriter(pool: Pool, root: string, state: LocalDevState) {
  if (process.env.INTAKE_INVENTREE_WRITABLE !== '1') {
    await removeLocalRunnerConfig(root)
    return
  }
  const publicOrigin = process.env.INTAKE_ORIGIN
  if (!publicOrigin) {
    throw new Error('public_origin_required')
  }
  const tokens = await readLocalWriter(process.env)
  registerSecret(tokens.writerToken, 'inventory token')
  registerSecret(tokens.readerToken, 'inventory token')
  await startLocalWriter(
    pool,
    root,
    state.databaseName,
    { ...tokens, publicOrigin },
    {
      read: async () => {
        const current = await readDevState(root)
        if (current.version !== 3 || current.databaseName !== state.databaseName) {
          throw new Error('local_dev_state_changed')
        }
        return current
      },
      save: (next) => saveDevState(root, next),
    },
  )
}

async function main(log: EventLog) {
  // Raw output's events are discarded in this process.
  rawOutputEvents.attach(discardLog(systemClock))
  // A launcher already running when this build arrived retains its earlier child environments.
  // Its reload must stop before setup creates state or activates effects for that earlier plan.
  const launch = process.env.INTAKE_DEV_STAGE_CUTOVER
  if (
    (launch !== '1' && launch !== 'reap') ||
    !process.env.INTAKE_PROCESSING_PROFILE ||
    !process.env.INTAKE_SYNTHETIC_ROUTE
  ) {
    throw new Error('development_cutover_restart_required')
  }
  const phase = cutoverPhase(process.env, VM_AGENT_DRAIN_ENABLED)
  const root = process.env.INTAKE_APP_STATE
  if (!root) {
    throw new Error('dev_state_required')
  }
  const target = developmentTarget(process.env)
  const serverId = await serverIdentity(process.env)
  try {
    await access(join(root, 'app.json'))
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
    await newState(root, target, serverId, log)
  }
  const state = await readDevState(root)
  assertStateServer(state, serverId)
  const instanceId =
    target.kind === 'local-inventree'
      ? (await readLocalInventree(process.env)).instanceId
      : undefined
  if (
    (state.version === 1 && target.kind !== 'fake') ||
    (state.version === 2 &&
      (target.kind !== 'read-only' ||
        state.target.origin !== target.origin ||
        state.target.credentialRef !== target.credentialRef)) ||
    (state.version === 3 && (target.kind !== 'local-inventree' || state.instanceId !== instanceId))
  ) {
    throw new Error('development_target_binding_changed')
  }
  const url = await adminUrl()
  url.pathname = `/${state.databaseName}`
  const db = database(url.toString())
  try {
    await migrate(db.pool)
    const apiRole = new URL(state.apiUrl).username
    const processingRole = new URL(state.processingUrl).username
    const mediaRole = new URL(state.mediaUrl).username
    await grantFoundation(db.pool, apiRole)
    await grantCapture(db.pool, apiRole)
    await grantManual(db.pool, apiRole, 'api')
    await grantRetainedRunner(db.pool, state)
    await grantMedia(db.pool, apiRole, 'api')
    await grantProcessing(db.pool, apiRole)
    await raiseConnectionLimit(db.pool, apiRole, WEB_CONNECTION_LIMIT)
    reportProcessingGrant(
      log,
      processingRole,
      await grantProcessing(db.pool, processingRole, 'runner'),
    )
    // A namespace made before the worker kept a raw output connection gets room for it here.
    await raiseConnectionLimit(db.pool, processingRole, PROCESSING_CONNECTION_LIMIT)
    await grantMedia(db.pool, mediaRole, 'decoder')
    await grantProjection(db.pool, mediaRole)
    await grantCaptureRead(db.pool, mediaRole)
    await db.pool.query(`GRANT UPDATE(revision) ON media_batch TO ${mediaRole}`)
    await ensureAgentWriter(db.pool, root, url.toString())
    if (
      state.version === 1 &&
      launch !== 'reap' &&
      phase !== 'drain' &&
      EFFECTS_ACTIVATION_ENABLED
    ) {
      await migrateDevEffects(db.pool, root, { enabled: true })
      await provisionStageRunnerConnections(db.pool, state.runnerConfig)
    }
    const refused = await bindRetainedRunner(db.pool, state)
    if (refused) {
      process.stderr.write(
        `The retained apply runner's claim location was not bound (${refused}); it won't write until a trusted bind names its gate.\n`,
      )
    }
    if (state.version === 3) {
      await localWriter(db.pool, root, state)
    }
  } finally {
    await db.close()
  }
  await reownProcessingRows(schedulerUrl(state))
  process.stdout.write(
    'Owned development state ready; data retained across application restarts.\n',
  )
}

runEntrypoint(
  'dev-setup',
  main,
  (error) => process.stderr.write(setupRefusal(error)),
  undefined,
  systemClock,
)
