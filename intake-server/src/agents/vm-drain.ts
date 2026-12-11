import type { Pool, PoolClient } from 'pg'
import type { ProcessingConfig } from '#/processing/attempts.ts'

/** The `shared-vm-agent/3` cutover's drain fence, parked mark and completion check. */

export const DRAINED_PROFILE = 'shared-vm-agent/3'

export type ParkReason = 'paused' | 'archived' | 'inventory_gate' | 'unstarted' | 'startup_timeout'

export type FenceSetter = 'api' | 'worker'

export interface RetainedVmWork {
  running: number
  queued: number
  heldSlots: number
  heldLanes: number
}

function notImplemented(): never {
  throw new Error('not_implemented')
}

export async function drainFenced(
  _client: PoolClient,
  _actorId: string,
  _profileId: string,
): Promise<boolean> {
  return notImplemented()
}

export async function setDrainFence(
  _client: PoolClient,
  _actorId: string,
  _setBy: FenceSetter,
): Promise<void> {
  notImplemented()
}

export async function enterDrain(
  _pool: Pool,
  _actorId: string,
  _setBy: FenceSetter,
): Promise<void> {
  notImplemented()
}

export async function parkSession(
  _client: PoolClient,
  _attemptId: string,
  _reason: ParkReason,
): Promise<void> {
  notImplemented()
}

export async function sessionParked(_client: PoolClient, _attemptId: string): Promise<boolean> {
  return notImplemented()
}

export async function retainedVmWork(
  _client: Pool | PoolClient,
  _actorId: string,
): Promise<RetainedVmWork> {
  return notImplemented()
}

export function drainComplete(_work: RetainedVmWork): boolean {
  return notImplemented()
}

export async function requireDrainComplete(
  _client: Pool | PoolClient,
  _actorId: string,
): Promise<void> {
  notImplemented()
}

export async function stampDrainCompleted(
  _client: Pool | PoolClient,
  _actorId: string,
): Promise<boolean> {
  return notImplemented()
}

export async function parkStrandedAttempts(
  _pool: Pool,
  _config: ProcessingConfig,
): Promise<string[]> {
  return notImplemented()
}

export function drainProgressReporter(_pool: Pool, _actorId: string): () => Promise<void> {
  return notImplemented()
}

export async function drainFenceSet(_pool: Pool, _actorId: string): Promise<boolean> {
  return notImplemented()
}
