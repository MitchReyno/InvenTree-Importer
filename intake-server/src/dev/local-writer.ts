import { createHash, randomUUID } from 'node:crypto'
import { lockLocalWriterSetup, unlockLocalWriterSetup } from './locks.repository.ts'
import { access, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Pool } from 'pg'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { selectDesignatedDeployment } from '#/execution/deployments.service.ts'
import { loadDesignation } from '#/execution/designation.service.ts'
import { designate } from '#/operations/designate.service.ts'
import { refreshApplyGrants } from '#/operations/retained-apply.service.ts'
import { grantManual } from '#/review/grants.ts'
import { generatePassword, rolePasswordSql } from '#/redaction/secrets.ts'
import type { ManualRunnerConfig } from '#/review/runner/runner.service.ts'
import { localRunnerConfigPath, type LocalDevState, type LocalWriterState } from './state.ts'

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

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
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

/** Removes what a write of `path` left behind when it stopped before its rename. */
async function removeTemporaries(path: string) {
  const prefix = `${basename(path)}.`
  const names = await readdir(dirname(path)).catch(() => [])
  for (const name of names) {
    if (name.startsWith(prefix) && name.endsWith('.tmp')) {
      await rm(join(dirname(path), name), { force: true })
    }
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

/**
 * Makes the local stack writable for this app state: designates it once, as an operator would
 * with `pnpm apply:designate`, gives it runner and apply roles once, and writes the runner's
 * private configuration with the current writer token on every start. The token goes nowhere
 * else. Returns the state with its `writer` block, which the caller keeps in app.json.
 */
export async function ensureLocalWriter(
  pool: Pool,
  root: string,
  state: LocalDevState,
  input: LocalWriterInput,
): Promise<LocalDevState> {
  const gateRoot = join(root, 'retained/gate')
  const designated = await designatedDeployment(pool, state.identity.target)
  if (designated) {
    await requireCurrentDesignation(pool, designated)
  }
  // A designation whose activation is missing is finished by designating again.
  if (!designated || !(await exists(join(gateRoot, 'activation.json')))) {
    await designate(
      pool,
      {
        targetId: state.identity.target,
        origin: LOCAL_DESIGNATED_ORIGIN,
        label: LOCAL_INVENTREE_LABEL,
        gateRoot,
        writerToken: input.writerToken,
        readerToken: input.readerToken,
      },
      input.send,
    )
  }
  const deploymentId = await designatedDeployment(pool, state.identity.target)
  if (!deploymentId) {
    throw new Error('local_designation_missing')
  }
  if (state.writer && state.writer.deploymentId !== deploymentId) {
    throw new Error('local_writer_deployment_changed')
  }
  const writer: LocalWriterState = state.writer ?? {
    runnerUrl: await runnerRole(pool, state.apiUrl, state.databaseName, 'runner'),
    applyUrl: await runnerRole(pool, state.apiUrl, state.databaseName, 'apply'),
    deploymentId,
    runnerConfigPath: localRunnerConfigPath(root),
  }
  await pool.query(
    `ALTER ROLE ${new URL(state.schedulerUrl).username} CONNECTION LIMIT ${SCHEDULER_CONNECTION_LIMIT}`,
  )
  const config: ManualRunnerConfig = {
    runnerDatabaseUrl: writer.runnerUrl,
    schedulerDatabaseUrl: state.schedulerUrl,
    applyDatabaseUrl: writer.applyUrl,
    gateRoot,
    deploymentId,
    profile: {
      kind: 'designated-inventree',
      targetId: state.identity.target,
      contextId: state.identity.context,
      origin: LOCAL_DESIGNATED_ORIGIN,
      credential: input.writerToken,
      protectedOrigins: [input.publicOrigin],
      effectsCapability: DESIGNATED_FIFTH_EFFECTS_CAPABILITY,
    },
    // Approved photos and files are uploaded from the app's own blob store.
    mediaBlobRoot: state.blobRoot,
  }
  // Grants follow migrations, so they are refreshed on every start, as the retained runner's are.
  await refreshApplyGrants(pool, config)
  await removeTemporaries(writer.runnerConfigPath)
  await writePrivate(writer.runnerConfigPath, JSON.stringify(config))
  return { ...state, writer }
}

/** A read-only start leaves no writer token on disk; the runner's roles and gate stay. */
export async function removeLocalRunnerConfig(root: string) {
  await rm(localRunnerConfigPath(root), { force: true })
  await removeTemporaries(localRunnerConfigPath(root))
}

/** Replaces app.json whole, keeping it private. */
export async function saveDevState(root: string, state: LocalDevState) {
  await writePrivate(join(root, 'app.json'), JSON.stringify(state))
}

/** app.json as setup reads and replaces it. */
export interface DevStateStore {
  read: () => Promise<LocalDevState>
  save: (state: LocalDevState) => Promise<void>
}

/**
 * Runs one setup's writer step for a namespace at a time. A supervisor takeover can leave an
 * earlier setup running; without this both could give the same role different passwords and
 * leave runner.json and app.json disagreeing. Each step reads app.json again under the lock, so
 * the later one reuses the roles the earlier one saved.
 */
export async function startLocalWriter(
  pool: Pool,
  root: string,
  databaseName: string,
  input: LocalWriterInput,
  store: DevStateStore,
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
      const writable = await ensureLocalWriter(pool, root, current, input)
      if (!current.writer) {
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
