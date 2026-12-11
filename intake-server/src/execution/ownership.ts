import { randomUUID } from 'node:crypto'
import {
  link,
  lstat,
  open,
  readFile,
  readdir,
  mkdir,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Client, type Pool } from 'pg'
import { canonical, strictJson } from '@invimport/contracts/json'
import { id } from './plan.ts'
import type { ExecutablePlan } from './media-plan.ts'
import { checkDeployment } from './authority.ts'
import { requireCutoverWriter, requireWriterClaimLocation } from './cutover-policy.ts'

async function privatePath(path: string, directory: boolean) {
  const stat = await lstat(path)
  if (
    stat.isSymbolicLink() ||
    stat.isDirectory() !== directory ||
    (!directory && !stat.isFile()) ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077
  ) {
    throw new Error('private_executor_state_required')
  }
}

// TODO(#607): writes in place, so a crash can leave a partial witness or writer claim; use publishExclusive.
export async function durableExclusive(path: string, bytes: string): Promise<void> {
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally {
    await file.close()
  }
  const directory = await open(resolve(path, '..'), 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/**
 * Like `durableExclusive`, but the file appears whole or not at all: the bytes are synced in a
 * temporary file first, then hard-linked into place, which fails if the path exists.
 */
export async function publishExclusive(path: string, bytes: string): Promise<void> {
  const temporary = resolve(path, '..', `.${randomUUID()}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally {
    await file.close()
  }
  try {
    await link(temporary, path)
  } finally {
    await unlink(temporary)
  }
  const directory = await open(resolve(path, '..'), 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/**
 * Replaces a file so a reader sees the old bytes or the new ones, never a mix: the new bytes are
 * synced in a temporary file first, then renamed over the path.
 */
export async function replaceDurably(path: string, bytes: string): Promise<void> {
  const temporary = resolve(path, '..', `.${randomUUID()}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally {
    await file.close()
  }
  try {
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary)
    throw error
  }
  const directory = await open(resolve(path, '..'), 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

/**
 * The gate's witness journal as a writer accepts it: a private gate directory holding a private
 * `witnesses/` directory of private, regular `<intent id>.json` files. Returns the intent ids.
 */
export async function privateWitnesses(root: string): Promise<string[]> {
  await privatePath(root, true)
  await privatePath(join(root, 'witnesses'), true)
  const intentIds: string[] = []
  for (const name of await readdir(join(root, 'witnesses'))) {
    if (!name.endsWith('.json')) {
      throw new Error('external_witness_corrupt')
    }
    const intentId = name.slice(0, -5)
    id(intentId)
    await privatePath(join(root, 'witnesses', name), false)
    intentIds.push(intentId)
  }
  return intentIds
}

/** The gate root as a writer names it: a private directory, never reached through a final symlink. */
export async function requireGateRoot(root: string): Promise<void> {
  await privatePath(resolve(root), true)
}

/**
 * The writer's reconciliation of the witness journal with the database: every witness is a
 * private file naming a create intent this database keeps, with that intent's deployment,
 * request and plan digests.
 */
export async function reconcileWitnesses(pool: Pick<Pool, 'query'>, root: string): Promise<void> {
  for (const intentId of await privateWitnesses(root)) {
    const bytes = await readFile(join(root, 'witnesses', `${intentId}.json`), 'utf8')
    const stockWitness = `
      SELECT i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=$1 AND i.kind='create_stock'`
    const mediaWitness = `${stockWitness}
      UNION ALL
      SELECT i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_attachment_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=$1 AND i.kind='create_attachment'`
    const effectsWitness = `${mediaWitness}
      UNION ALL
      SELECT i.request_digest,a.deployment_id,a.plan_digest
      FROM executor_supported_intent i JOIN executor_run r ON r.id=i.run_id
      JOIN executor_approval a ON a.id=r.approval_id
      WHERE i.id=$1 AND i.kind='create'`
    const families = await pool.query(
      "SELECT to_regclass('public.executor_attachment_intent') AS media,to_regclass('public.executor_supported_intent') AS supported",
    )
    const query = families.rows[0].supported
      ? effectsWitness
      : families.rows[0].media
        ? mediaWitness
        : stockWitness
    const retained = await pool.query(query, [intentId])
    if (retained.rows.length !== 1) {
      throw new Error('restore_history_missing')
    }
    const row = retained.rows[0]
    if (
      !row ||
      bytes !==
        canonical({
          intentId,
          deploymentId: row.deployment_id,
          requestDigest: row.request_digest.toString('hex'),
          planDigest: row.plan_digest.toString('hex'),
        })
    ) {
      throw new Error('restore_history_missing')
    }
  }
}

export interface Activation {
  enabled: boolean
  deploymentId: string
  epoch: string
  targetId: string
  contextId: string
  origin: string
  continuity: string
  build: string
  capability: string
  /** Present only on a designated server's activation. */
  targetClass?: 'designated'
}
/** Trusted deployment provisioning creates this private external state. Runtime never activates it.
 * Witnesses are NEVER deleted/overwritten, including after results and across later rounds.
 */
export class ExternalGate {
  readonly root: string

  constructor(root: string) {
    this.root = resolve(root)
  }

  async activation(): Promise<Activation> {
    await privatePath(this.root, true)
    const path = join(this.root, 'activation.json')
    await privatePath(path, false)
    const value = strictJson(await readFile(path, 'utf8')) as Activation
    if (!value || value.enabled !== true) {
      throw new Error('apply_disabled')
    }
    return value
  }

  async check(pool: Pick<Pool, 'query'>, plan: ExecutablePlan): Promise<void> {
    const active = await this.activation()
    const deployment = await checkDeployment(pool, plan)
    const expected = {
      enabled: true,
      deploymentId: plan.deploymentId,
      epoch: plan.epoch,
      targetId: plan.targetId,
      contextId: plan.contextId,
      origin: deployment.origin,
      continuity: plan.continuity,
      build: plan.build,
      capability: plan.capability,
      // Designation marks its activation, so an owned fake's activation can't stand in for it.
      ...(deployment.profile === 'designated-inventree' ? { targetClass: 'designated' } : {}),
    }
    if (canonical(active) !== canonical(expected)) {
      throw new Error('external_epoch_mismatch')
    }
    await requireCutoverWriter(pool, plan)
    await reconcileWitnesses(pool, this.root)
    // Registered only once the whole gate is valid, so a rejected gate never becomes the location.
    await requireWriterClaimLocation(pool, plan, this.root)
  }

  async witness(
    intentId: string,
    planDigest: Buffer,
    requestDigest: Buffer,
    deploymentId: string,
  ): Promise<void> {
    id(intentId)
    await durableExclusive(
      join(this.root, 'witnesses', `${intentId}.json`),
      canonical({
        intentId,
        deploymentId,
        requestDigest: requestDigest.toString('hex'),
        planDigest: planDigest.toString('hex'),
      }),
    )
  }

  /** Atomic non-expiring claim. No heartbeat, stale timeout, PID reuse or automatic unlink. */
  async claim(): Promise<{ token: string; releaseAfterReap: () => Promise<void> }> {
    await this.activation()
    const path = join(this.root, 'writer')
    await mkdir(path, { mode: 0o700 })
    const token = randomUUID()
    // If publication fails retain the claim; never infer that another child cannot exist.
    await durableExclusive(join(path, 'owner'), token)
    return {
      token,
      releaseAfterReap: async () => {
        if ((await readFile(join(path, 'owner'), 'utf8')) !== token) {
          throw new Error('host_owner_changed')
        }
        await unlink(join(path, 'owner'))
        await rmdir(path)
      },
    }
  }

  async requireClaim(token: string): Promise<void> {
    id(token)
    await privatePath(join(this.root, 'writer'), true)
    await privatePath(join(this.root, 'writer', 'owner'), false)
    if ((await readFile(join(this.root, 'writer', 'owner'), 'utf8')) !== token) {
      throw new Error('host_claim_missing')
    }
  }
}
/** A dedicated connection is never pooled/reconnected. Losing it is fatal to NEW sends.
 * The separate host claim remains held until the physical child has exited and been reaped.
 */
export class WriterConnection {
  private alive = false
  readonly client: Client

  constructor(url: string) {
    this.client = new Client({
      connectionString: url,
      connectionTimeoutMillis: 3000,
      query_timeout: 3000,
      statement_timeout: 3000,
      keepAlive: true,
    })
    this.client.on('error', () => {
      this.alive = false
    })
    this.client.on('end', () => {
      this.alive = false
    })
  }

  async acquire(deploymentId: string): Promise<void> {
    await this.client.connect()
    const result = await this.client.query(
      'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS held',
      [`bench-stock-writer:${deploymentId}`],
    )
    if (!result.rows[0].held) {
      throw new Error('database_writer_busy')
    }
    this.alive = true
  }

  async check(): Promise<void> {
    if (!this.alive) {
      throw new Error('writer_connection_lost')
    }
    try {
      await this.client.query('SELECT 1')
    } catch (error) {
      this.alive = false
      throw new Error('writer_connection_lost', { cause: error })
    }
    if (!this.alive) {
      throw new Error('writer_connection_lost')
    }
  }

  async close(): Promise<void> {
    this.alive = false
    await this.client.end().catch(() => undefined)
  }
}
