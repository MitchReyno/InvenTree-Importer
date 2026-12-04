import { createHash, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { and, eq, sql } from 'drizzle-orm'
import { canonical, canonicalRecord } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase } from './database.ts'
import { events, idempotencyRecords, streams } from './schema.ts'
import type { EventKind } from '#/live/topics.ts'

const SHA256_BYTES = 32

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest()

export function verifyBytes(bytes: Buffer, expected: Buffer): void {
  if (expected.length !== SHA256_BYTES || !timingSafeEqual(sha256(bytes), expected)) {
    throw new Error('retained_bytes_corrupt')
  }
}

/** A reused command key cannot authorize a different semantic payload. */
export class CommandPayloadConflict extends Error {
  constructor() {
    super('payload_conflict')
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
  await executeDatabaseQuery(
    queryDatabase(client).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${canonical(identity)}, 0))`,
    ),
  )
}

async function findIdempotencyRecord(client: PoolClient, scope: CommandScope) {
  const records = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        semanticBytes: idempotencyRecords.semanticBytes,
        semanticDigest: idempotencyRecords.semanticDigest,
        responseBytes: idempotencyRecords.responseBytes,
      })
      .from(idempotencyRecords)
      .where(
        and(
          eq(idempotencyRecords.actorId, scope.actorId),
          eq(idempotencyRecords.action, scope.action),
          eq(idempotencyRecords.resourceKey, scope.resourceKey),
          eq(idempotencyRecords.key, scope.key),
        ),
      ),
  )
  return records[0]
}

async function retainIdempotencyRecord(
  client: PoolClient,
  scope: CommandScope,
  semanticBytes: Buffer,
  result: unknown,
): Promise<void> {
  await executeDatabaseQuery(
    queryDatabase(client)
      .insert(idempotencyRecords)
      .values({
        ...scope,
        semanticBytes,
        semanticDigest: sha256(semanticBytes),
        responseBytes: Buffer.from(canonicalRecord(result)),
      }),
  )
}

/** Caller owns the domain transaction. No network effects or automatic retries are permitted here. */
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

export async function idempotent(
  client: PoolClient,
  scope: CommandScope,
  payload: unknown,
  work: () => Promise<unknown>,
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

  const result = await work()
  await retainIdempotencyRecord(client, commandScope, bytes, result)
  return result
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
  const result = await executeDatabaseQuery(
    queryDatabase(client)
      .update(streams)
      .set({ head: sql`${streams.head}+1` })
      .where(eq(streams.id, streamId))
      .returning({ head: streams.head }),
  )
  if (result.length !== 1) {
    throw new Error('stream_missing')
  }
  const sequence = result[0].head.toString()
  await executeDatabaseQuery(
    queryDatabase(client)
      .insert(events)
      .values({
        streamId,
        sequence: BigInt(sequence),
        kind,
        publicBytes: Buffer.from(canonical(payload)),
      }),
  )
  return sequence
}
