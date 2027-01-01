import { createHash, randomUUID } from 'node:crypto'
import { lockLocalWriterSetup, unlockLocalWriterSetup } from './locks.repository.ts'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { selectDesignatedDeployment } from '#/execution/deployments.service.ts'
import { loadDesignation } from '#/execution/designation.service.ts'
import { designate, DesignationRefusal } from '#/operations/designate.service.ts'
import { refreshApplyGrants } from '#/operations/retained-apply.service.ts'
import { grantManual } from '#/review/grants.ts'
import { generatePassword, rolePasswordSql } from '#/redaction/secrets.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import type {
  LocalDevState,
  LocalWriterState,
  ReadOnlyDevState,
  WritableDevState,
} from './state.ts'
import {
  activationExists,
  localGateRoot,
  localRunnerConfigPath,
  removeTemporaries,
} from './writer-files.ts'

/** The label approvals name the local stack by. */
export const LOCAL_INVENTREE_LABEL = 'Local development InvenTree'

/** The runner's connections: its own pool and DBOS's, which shares the scheduler role. */
const SCHEDULER_CONNECTION_LIMIT = 12

export interface LocalWriterInput {
  writerToken: string
  readerToken: string
  /** The app's own origin, which the runner must never write to. */
  publicOrigin: string
  /** The transport's send seam, for tests; designation otherwise reads the local stack. */
  send?: typeof fetch
}

/** Writes a private file whole: a reader sees the old file or the new one, never a part. */
async function writePrivate(path: string, text: string) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

/** The namespace's runner or apply role name, fixed by its database. */
export function localRoleName(databaseName: string, purpose: 'runner' | 'apply') {
  const digest = createHash('sha256').update(`${databaseName}\0${purpose}`).digest('hex')
  return `intake_local_${purpose}_${digest.slice(0, 32)}`
}

/**
 * The namespace's runner or apply role, named by its database so a start that stopped before
 * app.json kept the role takes the same one again, with a fresh password, rather than a new one.
 */
async function runnerRole(
  pool: Pool,
  databaseUrl: string,
  databaseName: string,
  purpose: 'runner' | 'apply',
) {
  const name = localRoleName(databaseName, purpose)
  const password = generatePassword()
  const found = await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [name])
  const verb = found.rowCount ? 'ALTER' : 'CREATE'
  // One simple query, so the role never stands without its new password.
  await pool.query(
    `${verb} ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 6; ${rolePasswordSql(name, password)}`,
  )
  await grantManual(pool, name, purpose)
  const url = new URL(databaseUrl)
  url.username = name
  url.password = password
  return url.toString()
}

async function designatedDeployment(pool: Pool, targetId: string) {
  const rows = await selectDesignatedDeployment(pool, targetId)
  return rows.rows[0]?.deployment_id
}

/** A stack designated on an earlier effects version is never moved to this one: it is wiped. */
async function requireCurrentDesignation(pool: Pool, deploymentId: string) {
  const designation = await loadDesignation(pool, deploymentId)
  if (designation?.capability !== DESIGNATED_FIFTH_EFFECTS_CAPABILITY) {
    throw new Error('designation_exists')
  }
}

/** The runner's roles and paths for a designated deployment, kept from the state that has them. */
async function writerState(
  pool: Pool,
  root: string,
  state: WritableDevState,
  deploymentId: string,
): Promise<LocalWriterState> {
  if (state.writer && state.writer.deploymentId !== deploymentId) {
    throw new Error('local_writer_deployment_changed')
  }
  return (
    state.writer ?? {
      runnerUrl: await runnerRole(pool, state.apiUrl, state.databaseName, 'runner'),
      applyUrl: await runnerRole(pool, state.apiUrl, state.databaseName, 'apply'),
      deploymentId,
      runnerConfigPath: localRunnerConfigPath(root),
    }
  )
}

/**
 * Refreshes what the runner needs on every start: its grants and its private configuration, with
 * the current writer token. The token goes nowhere else.
 */
async function writeRunnerConfig(
  pool: Pool,
  root: string,
  state: WritableDevState,
  writer: LocalWriterState,
  { writerToken, publicOrigin }: { writerToken: string; publicOrigin: string },
) {
  await pool.query(
    `ALTER ROLE ${new URL(state.schedulerUrl).username} CONNECTION LIMIT ${SCHEDULER_CONNECTION_LIMIT}`,
  )
  const config: ManualRunnerConfig = {
    runnerDatabaseUrl: writer.runnerUrl,
    schedulerDatabaseUrl: state.schedulerUrl,
    applyDatabaseUrl: writer.applyUrl,
    gateRoot: localGateRoot(root),
    deploymentId: writer.deploymentId,
    profile: {
      kind: 'designated-inventree',
      targetId: state.identity.target,
      contextId: state.identity.context,
      origin: state.target.origin,
      credential: writerToken,
      protectedOrigins: [publicOrigin],
      effectsCapability: DESIGNATED_FIFTH_EFFECTS_CAPABILITY,
    },
    // Approved photos and files are uploaded from the app's own blob store.
    mediaBlobRoot: state.blobRoot,
  }
  // Grants follow migrations, so they are refreshed on every start, as the retained runner's are.
  await refreshApplyGrants(pool, config)
  await removeTemporaries(writer.runnerConfigPath)
  await writePrivate(writer.runnerConfigPath, JSON.stringify(config))
}

/**
 * Makes the local stack writable for this app state: designates it once, as an operator would
 * with `pnpm apply:designate`, gives it runner and apply roles once, and writes the runner's
 * private configuration on every start. Returns the state with its `writer` block, which the
 * caller keeps in app.json.
 */
export async function ensureLocalWriter(
  pool: Pool,
  root: string,
  state: LocalDevState,
  input: LocalWriterInput,
): Promise<LocalDevState> {
  const designated = await designatedDeployment(pool, state.identity.target)
  if (designated) {
    await requireCurrentDesignation(pool, designated)
  }
  // A designation whose activation is missing is finished by designating again.
  if (!designated || !(await activationExists(root))) {
    await designate(
      pool,
      {
        targetId: state.identity.target,
        origin: LOCAL_DESIGNATED_ORIGIN,
        label: LOCAL_INVENTREE_LABEL,
        gateRoot: localGateRoot(root),
        writerToken: input.writerToken,
        readerToken: input.readerToken,
      },
      input.send,
    )
  }
  const deploymentId = await requireDeployment(pool, state)
  const writer = await writerState(pool, root, state, deploymentId)
  await writeRunnerConfig(pool, root, state, writer, input)
  return { ...state, writer }
}

async function requireDeployment(pool: Pool, state: WritableDevState) {
  const deploymentId = await designatedDeployment(pool, state.identity.target)
  if (!deploymentId) {
    throw new Error('local_designation_missing')
  }
  return deploymentId
}

export interface LiveDesignationInput {
  /** The server's address, retyped by the operator. */
  confirmOrigin: string
  label: string
  writerToken: string
  readerToken: string
  /** The transport's send seam, for tests. */
  send?: typeof fetch
}

/**
 * Designates a live app's server, or finishes a designation that stopped part-way. It writes no
 * runner configuration: only a live start does. Returns the state with its `writer` block, which
 * the caller saves last.
 */
export async function designateLiveWriter(
  pool: Pool,
  root: string,
  state: ReadOnlyDevState,
  input: LiveDesignationInput,
): Promise<ReadOnlyDevState> {
  if (!state.target.live || state.writer) {
    throw new Error('live_app_designation_refused')
  }
  if (input.confirmOrigin !== state.target.origin) {
    throw new DesignationRefusal('designation_not_confirmed')
  }
  const designated = await designatedDeployment(pool, state.identity.target)
  if (designated && (await activationExists(root))) {
    // Only the runner's roles are missing. The same name keeps this the same designation.
    const recorded = await loadDesignation(pool, designated)
    if (recorded?.label !== input.label) {
      throw new DesignationRefusal('designation_exists')
    }
    await requireCurrentDesignation(pool, designated)
  } else {
    await designate(
      pool,
      {
        targetId: state.identity.target,
        origin: state.target.origin,
        confirmOrigin: input.confirmOrigin,
        label: input.label,
        gateRoot: localGateRoot(root),
        writerToken: input.writerToken,
        readerToken: input.readerToken,
      },
      input.send,
    )
  }
  const deploymentId = await requireDeployment(pool, state)
  return { ...state, writer: await writerState(pool, root, state, deploymentId) }
}

/**
 * A live start's writer step: the runner's grants and configuration for the server already
 * designated. It never designates, so it asks the server nothing.
 */
export async function refreshLiveWriter(
  pool: Pool,
  root: string,
  state: ReadOnlyDevState,
  input: { writerToken: string; publicOrigin: string },
) {
  if (!state.target.live || !state.writer) {
    throw new Error('live_app_not_designated')
  }
  const deploymentId = await requireDeployment(pool, state)
  const writer = await writerState(pool, root, state, deploymentId)
  await requireCurrentDesignation(pool, deploymentId)
  await writeRunnerConfig(pool, root, state, writer, input)
}

/** Replaces app.json whole, keeping it private. */
export async function saveDevState(root: string, state: WritableDevState) {
  await writePrivate(join(root, 'app.json'), JSON.stringify(state))
}

/** app.json as setup reads and replaces it. */
export interface DevStateStore<State extends WritableDevState> {
  read: () => Promise<State>
  save: (state: State) => Promise<void>
}

/**
 * Runs one setup's writer step for a namespace at a time. A supervisor takeover can leave an
 * earlier setup running; without this both could give the same role different passwords and
 * leave runner.json and app.json disagreeing. Each step reads app.json again under the lock, so
 * the later one reuses the roles the earlier one saved.
 */
export async function withWriterSetup<State extends WritableDevState>(
  pool: Pool,
  databaseName: string,
  store: DevStateStore<State>,
  step: (state: State) => Promise<State | void>,
  { lockTimeoutMs = 30_000 }: { lockTimeoutMs?: number } = {},
) {
  const client = await pool.connect()
  const key = `local-writer:${databaseName}`
  let unreleased: Error | undefined
  try {
    await client.query(`SET lock_timeout = ${Math.trunc(lockTimeoutMs)}`)
    try {
      await lockLocalWriterSetup(client, key)
    } catch (error) {
      if ((error as { code?: string }).code === '55P03') {
        throw new Error('local_writer_setup_busy', { cause: error })
      }
      throw error
    }
    try {
      const current = await store.read()
      const writable = await step(current)
      if (writable && !current.writer) {
        await store.save(writable)
      }
    } finally {
      // A lock that can't be released goes with its connection, which ends its session.
      await unlockLocalWriterSetup(client, key).catch((error: unknown) => {
        unreleased = error instanceof Error ? error : new Error('advisory_unlock_failed')
      })
    }
  } finally {
    if (!unreleased) {
      await client.query('RESET lock_timeout').catch(() => undefined)
    }
    client.release(unreleased)
  }
}

/** The local stack's writer step, one setup at a time. */
export function startLocalWriter(
  pool: Pool,
  root: string,
  databaseName: string,
  input: LocalWriterInput,
  store: DevStateStore<LocalDevState>,
  options?: { lockTimeoutMs?: number },
) {
  return withWriterSetup(
    pool,
    databaseName,
    store,
    (state) => ensureLocalWriter(pool, root, state, input),
    options,
  )
}
