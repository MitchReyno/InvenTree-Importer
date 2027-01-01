import type { PoolClient } from 'pg'
import { canonical, canonicalRecord } from '@invimport/contracts/json'
import {
  insertIdempotencyRecord,
  lockIdempotencyScope,
  selectIdempotencyRecord,
} from './idempotency.repository.ts'
import { insertEvent, updateStreamHead } from './stream.repository.ts'
import type { EventKind } from '#/live/topics.ts'
import { sha256, verifyBytes } from '#/digest.ts'
import { Refusal } from '#/errors/refusal.ts'
import { isStoredDataFault, StoredDataRefusal } from '#/errors/stored-data-fault.ts'

export { sha256, verifyBytes } from '#/digest.ts'

/** A reused command key cannot authorize a different semantic payload. */
export class CommandPayloadConflict extends Refusal {
  constructor() {
    super(409, 'payload_conflict')
    this.name = 'CommandPayloadConflict'
  }
}

export interface CommandScope {
  actorId: string
  action: string
  resourceKey: string
  key: string
}

async function lockCommandScope(client: PoolClient, scope: CommandScope): Promise<void> {
  const identity = [scope.actorId, scope.action, scope.resourceKey, scope.key]
  // Unlike a row lock, this serializes the exact logical scope even when the key is absent.
  await lockIdempotencyScope(client, canonical(identity))
}

async function findIdempotencyRecord(client: PoolClient, scope: CommandScope) {
  const records = await selectIdempotencyRecord(client, scope)
  return records[0]
}

async function retainIdempotencyRecord(
  client: PoolClient,
  scope: CommandScope,
  semanticBytes: Buffer,
  result: unknown,
): Promise<void> {
  await insertIdempotencyRecord(client, {
    ...scope,
    semanticBytes,
    semanticDigest: sha256(semanticBytes),
    responseBytes: Buffer.from(canonicalRecord(result)),
  })
}

/**
 * The response retained for this key, read without a lock so a caller can skip work that must
 * happen before its transaction. A different payload under the key is a conflict.
 */
export async function retainedResponse(
  client: PoolClient,
  scope: CommandScope,
  payload: unknown,
): Promise<unknown> {
  const prior = await findIdempotencyRecord(client, { ...scope })
  if (!prior) {
    return undefined
  }
  verifyBytes(prior.semanticBytes, prior.semanticDigest)
  if (!prior.semanticBytes.equals(Buffer.from(canonicalRecord(payload)))) {
    throw new CommandPayloadConflict()
  }
  return JSON.parse(prior.responseBytes.toString('utf8')) as unknown
}

export interface CommandOptions {
  /** The caller has already saved or done something, so a failure can't say it saved nothing. */
  afterEffect?: true
}

/**
 * Caller owns the domain transaction, which a failure rolls back. No network effects or automatic
 * retries are permitted here.
 *
 * When `work` runs, no earlier send had this key, so damaged stored data it meets is refused: this
 * attempt saved nothing. A caller of which that isn't true passes `afterEffect`,
 * unless it gives every fault an answer of its own, as `credentialReceipt` does.
 */
export async function idempotent(
  client: PoolClient,
  scope: CommandScope,
  payload: unknown,
  work: () => Promise<unknown>,
  { afterEffect }: CommandOptions = {},
): Promise<unknown> {
  const commandScope = { ...scope }
  await lockCommandScope(client, commandScope)
  const bytes = Buffer.from(canonicalRecord(payload))
  const prior = await findIdempotencyRecord(client, commandScope)
  if (prior) {
    verifyBytes(prior.semanticBytes, prior.semanticDigest)
    if (!prior.semanticBytes.equals(bytes)) {
      throw new CommandPayloadConflict()
    }
    return JSON.parse(prior.responseBytes.toString('utf8')) as unknown
  }

  const result = await (afterEffect ? work() : refusingDamage(work))
  await retainIdempotencyRecord(client, commandScope, bytes, result)
  return result
}

async function refusingDamage(work: () => Promise<unknown>) {
  try {
    return await work()
  } catch (error) {
    throw isStoredDataFault(error) ? new StoredDataRefusal(error) : error
  }
}

/**
 * Publications in stream-ID order, the order a transaction that appends to several streams must
 * take their heads in, so two such transactions never wait on each other's heads.
 */
export function inStreamOrder<T extends { streamId: string }>(publications: readonly T[]): T[] {
  return [...publications].sort(byStreamId)
}

/** Code-unit order, which is PostgreSQL's order for canonical lower-case UUID text. */
function byStreamId(left: { streamId: string }, right: { streamId: string }) {
  if (left.streamId < right.streamId) {
    return -1
  }
  if (left.streamId > right.streamId) {
    return 1
  }
  return 0
}

/** Acquire stream heads LAST, sorted by id for multi-stream transactions; holds until COMMIT. */
export async function appendEvent(
  client: PoolClient,
  streamId: string,
  kind: EventKind,
  payload: unknown,
): Promise<string> {
  const result = await updateStreamHead(client, streamId)
  if (result.length !== 1) {
    throw new Error('stream_missing')
  }
  const sequence = result[0].head.toString()
  await insertEvent(client, {
    streamId,
    sequence: BigInt(sequence),
    kind,
    publicBytes: Buffer.from(canonical(payload)),
  })
  return sequence
}
