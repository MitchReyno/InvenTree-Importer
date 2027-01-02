import type { EffectsPlan } from './effects/effects-plan.ts'
import { randomUUID } from 'node:crypto'
import { link, lstat, open, readFile, readdir, mkdir, rmdir, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Client, type Pool, type PoolClient } from 'pg'
import { canonical, strictJson } from '@invimport/contracts/json'
import type { Deployment } from './model.ts'
import { id } from './plan.ts'
import { checkDeployment } from './authority.service.ts'
import { selectWitnessedCreates } from './witnessed-intents.repository.ts'
import {
  lockStockWriter,
  pingWriterConnection,
  tryLockStockWriterInTransaction,
} from './writer-lock.repository.ts'
import { requireWriterClaimLocation } from './target-claims.service.ts'

/** How many witnesses are read at once, which is also how many files are open at once. */
const WITNESS_BATCH = 200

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

/**
 * The writer's reconciliation of the witness journal with the database: every witness is a
 * private file naming a create intent this database keeps, with that intent's deployment,
 * request and plan digests.
 */
export async function reconcileWitnesses(pool: Pick<Pool, 'query'>, root: string): Promise<void> {
  const intentIds = await privateWitnesses(root)
  // Every request asks this again and witnesses are never deleted, so they are read together.
  for (let start = 0; start < intentIds.length; start += WITNESS_BATCH) {
    const batch = intentIds.slice(start, start + WITNESS_BATCH)
    const kept = await Promise.all(
      batch.map((intentId) => readFile(join(root, 'witnesses', `${intentId}.json`), 'utf8')),
    )
    const { rows } = await selectWitnessedCreates(pool, batch)
    const retained = new Map(rows.map((row) => [row.id, row]))
    // As many rows as intents, each its own, so no intent has two.
    if (rows.length !== batch.length || retained.size !== batch.length) {
      throw new Error('restore_history_missing')
    }
    batch.forEach((intentId, index) => {
      const row = retained.get(intentId)
      if (
        !row ||
        kept[index] !==
          canonical({
            intentId,
            deploymentId: row.deployment_id,
            requestDigest: row.request_digest.toString('hex'),
            planDigest: row.plan_digest.toString('hex'),
          })
      ) {
        throw new Error('restore_history_missing')
      }
    })
  }
}

export interface Activation extends Deployment {
  enabled: boolean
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

  async check(pool: Pick<Pool, 'query'>, plan: EffectsPlan): Promise<void> {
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

  /** Whether any child's claim is held, such as one a killed supervisor left behind. */
  async claimHeld(): Promise<boolean> {
    try {
      await lstat(join(this.root, 'writer'))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }
      throw error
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

/**
 * Whether the caller's transaction now holds the writer's lock until it ends; never waits. While it
 * does, no apply child can send.
 */
export async function holdWriterUntilCommit(client: PoolClient, deploymentId: string) {
  const { rows } = await tryLockStockWriterInTransaction(client, deploymentId)
  return rows[0].held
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
    const result = await lockStockWriter(this.client, deploymentId)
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
      await pingWriterConnection(this.client)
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
