import { randomUUID } from 'node:crypto'
import { access, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { DESIGNATED_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { designate } from '#/operations/designate.ts'
import { refreshApplyGrants } from '#/operations/retained-apply.ts'
import { grantManual } from '#/review/grants.ts'
import type { ManualRunnerConfig } from '#/review/runner.ts'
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

async function runnerRole(pool: Pool, databaseUrl: string, purpose: 'runner' | 'apply') {
  const name = `intake_${randomUUID().replaceAll('-', '')}`
  const password = randomUUID()
  await pool.query(
    `CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 6`,
  )
  await grantManual(pool, name, purpose)
  const url = new URL(databaseUrl)
  url.username = name
  url.password = password
  return url.toString()
}

async function designatedDeployment(pool: Pool, targetId: string) {
  const rows = await pool.query<{ deployment_id: string }>(
    'SELECT deployment_id FROM deployment_designation WHERE target_id=$1',
    [targetId],
  )
  return rows.rows[0]?.deployment_id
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
    runnerUrl: await runnerRole(pool, state.apiUrl, 'runner'),
    applyUrl: await runnerRole(pool, state.apiUrl, 'apply'),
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
      effectsCapability: DESIGNATED_EFFECTS_CAPABILITY,
    },
    // `/4` uploads approved photos from the app's own blob store.
    mediaBlobRoot: state.blobRoot,
  }
  // Grants follow migrations, so they are refreshed on every start, as the retained runner's are.
  await refreshApplyGrants(pool, config)
  await writePrivate(writer.runnerConfigPath, JSON.stringify(config))
  return { ...state, writer }
}

/** A read-only start leaves no writer token on disk; the runner's roles and gate stay. */
export async function removeLocalRunnerConfig(root: string) {
  await rm(localRunnerConfigPath(root), { force: true })
}

/** Replaces app.json whole, keeping it private. */
export async function saveDevState(root: string, state: LocalDevState) {
  await writePrivate(join(root, 'app.json'), JSON.stringify(state))
}
