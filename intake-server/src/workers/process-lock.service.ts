import type { Pool, PoolClient } from 'pg'
import {
  lockFence,
  selectLockHolder,
  selectOwnBackend,
  tryLockFenceShared,
  tryLockProcess,
} from './process-lock.repository.ts'

/** A lock's name and its `hashtextextended` seed. */
interface LockKey {
  name: string
  seed: number
}

/** A process of which only one may run, by the lock it holds and the fence its writes pass. */
export interface ExclusiveProcess {
  lock: LockKey
  fence: LockKey
  /** The codes its refusals carry. */
  refusals: { alreadyRunning: string; writesInFlight: string; identityUnavailable: string }
  /** A fenced write refused before it wrote anything, so it is safe to retry. */
  lost: (cause?: unknown) => Error
}

/** The connection holding a process's lock: its backend PID and start, in microseconds. */
export interface ProcessFence {
  process: ExclusiveProcess
  backendPid: number
  backendStartMicros: string
}

/** Whoever holds the lock now, or null; a start this role can't see is null. */
export type LockHolder = { backendPid: number; backendStartMicros: string | null } | null

/**
 * `ownership` writes start or extend what the process owns; `settlement` ends it, once nothing of
 * it still runs.
 */
export type FencedWrite = 'ownership' | 'settlement'

/** The connection holding a process's lock, and the fence its writes pass. */
export interface ProcessLock {
  owner: PoolClient
  fence: ProcessFence
}

/**
 * How long a new process waits for a lost one's fenced writes before refusing to start. Fenced
 * transactions are short, and their statements are cut at the pools' 5 s.
 */
export const FENCE_WAIT_MS = 10_000

/** The barrier's statement timeout outlasts its lock timeout, so a long wait ends as the latter. */
const BARRIER_STATEMENT_MARGIN_MS = 5_000

const LOCK_NOT_AVAILABLE = '55P03'

/**
 * Ownership needs this process's connection to hold the lock. Settlement only needs no other
 * process to hold it: one that lost its lock may still settle what it confirmed gone, and a process
 * that takes the lock afterwards waits for that settlement before it looks.
 */
export function fencePermits(
  fence: Pick<ProcessFence, 'backendPid' | 'backendStartMicros'>,
  holder: LockHolder,
  write: FencedWrite,
) {
  if (holder === null) {
    return write === 'settlement'
  }
  return (
    holder.backendPid === fence.backendPid && holder.backendStartMicros === fence.backendStartMicros
  )
}

/**
 * Run first in a transaction that only the running process may commit. It takes the fence's shared
 * lock, which a new process's barrier waits for, then refuses unless the write is permitted: one
 * that passes commits before a replacement looks, and one that starts after a replacement took the
 * lock is refused. A writer with no such process, as in tests, passes no fence and is not fenced.
 */
export async function requireProcessFence(
  client: PoolClient,
  fence: ProcessFence | undefined,
  write: FencedWrite,
) {
  if (!fence) {
    return
  }
  const { process } = fence
  // Never waits: the fence is unavailable only while a new process's barrier is queued or held, and
  // that process already holds the lock, so the write would be refused anyway.
  const shared = await tryLockFenceShared(client, process.fence.name, process.fence.seed)
  if (!shared.rows[0]?.taken) {
    throw process.lost()
  }
  const { rows } = await selectLockHolder(client, process.lock.name, process.lock.seed)
  const holder = rows[0] ? { backendPid: rows[0].pid, backendStartMicros: rows[0].started } : null
  if (!fencePermits(fence, holder, write)) {
    throw process.lost()
  }
}

/**
 * Takes the process's lock, so a second one is refused, then waits for a previous holder's fenced
 * writes still in flight, so none commits after this returns. The returned connection holds the
 * lock; destroying that connection releases only this lock.
 */
export async function lockExclusiveProcess(
  pool: Pool,
  process: ExclusiveProcess,
  waitMs = FENCE_WAIT_MS,
): Promise<ProcessLock> {
  const owner = await pool.connect()
  // From checkout: the pool drops its idle listener, and losing the connection during the barrier
  // must end as a refusal here rather than an unhandled error. It stays for the process's life.
  let lost = false
  owner.on('error', () => {
    lost = true
  })
  try {
    const lock = await tryLockProcess(owner, process.lock.name, process.lock.seed)
    if (!lock.rows[0]?.acquired) {
      throw new Error(process.refusals.alreadyRunning)
    }
    const [identity] = (await selectOwnBackend(owner)).rows
    if (!identity) {
      throw new Error(process.refusals.identityUnavailable)
    }
    await awaitFencedWrites(owner, process, waitMs)
    const fence = { process, backendPid: identity.pid, backendStartMicros: identity.started }
    return { owner, fence }
  } catch (error) {
    owner.release(true)
    if (lost) {
      throw process.lost(error)
    }
    throw error
  }
}

/** Waits, within `waitMs`, for every fenced transaction already past its check. */
async function awaitFencedWrites(owner: PoolClient, process: ExclusiveProcess, waitMs: number) {
  await owner.query('BEGIN')
  try {
    // The pool's own statement timeout is shorter than the wait.
    await owner.query("SELECT set_config('statement_timeout', $1, true)", [
      `${waitMs + BARRIER_STATEMENT_MARGIN_MS}ms`,
    ])
    await owner.query("SELECT set_config('lock_timeout', $1, true)", [`${waitMs}ms`])
    await lockFence(owner, process.fence.name, process.fence.seed)
    await owner.query('COMMIT')
  } catch (error) {
    await owner.query('ROLLBACK').catch(() => undefined)
    if ((error as { code?: unknown } | null)?.code === LOCK_NOT_AVAILABLE) {
      throw new Error(process.refusals.writesInFlight)
    }
    throw error
  }
}
