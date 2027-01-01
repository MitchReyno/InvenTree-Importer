import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { canonicalRecord } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import type { MatchListResult } from '#/inventory/match-reads.ts'
import type { OrderRead } from '#/inventory/order-requests.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import type { MatchListOperation, ReadOperation } from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import {
  insertListReadIntent,
  insertListReadResult,
  type ListReadScope,
} from './match/match-validations.repository.ts'
import type { MatchReadReceipt } from './model.ts'

const LIST_READ_VERSION = 'bench-preparation-list-read/1'

type JournalOutcome = 'found' | 'empty' | 'unavailable'
interface JournalReceipt {
  outcome: JournalOutcome
  receipt: Record<string, unknown>
}

/** One read's committed intent: its kind, named filters and page. */
export function listIntent(operation: MatchListOperation | OrderRead) {
  const { kind, ...rest } = operation
  const { limit, offset, ...filters } = rest as Record<string, unknown> & {
    limit?: number
    offset?: number
  }
  return {
    schema_version: LIST_READ_VERSION,
    read: kind,
    filters,
    page: limit === undefined ? null : { limit, offset: offset ?? 0 },
  }
}

export function recordIntent(read: ReadOperation['kind'] | 'get_order', pk: string) {
  return { schema_version: LIST_READ_VERSION, read, filters: { pk }, page: null }
}

/** A list read's retained receipt: how many rows matched and which this page brought. */
export function listReceipt(result: MatchListResult<{ pk: string }>): JournalReceipt {
  if (result.kind !== 'found') {
    return { outcome: 'unavailable', receipt: { outcome: 'unavailable', reason: result.reason } }
  }
  const outcome = result.count === 0 && !result.rows.length ? 'empty' : 'found'
  return {
    outcome,
    receipt: { outcome, count: result.count, pks: result.rows.map((row) => row.pk) },
  }
}

export function recordReceipt(result: MatchRecordResult<{ pk: string }>): JournalReceipt {
  if (result.kind === 'found') {
    return { outcome: 'found', receipt: { outcome: 'found', pk: result.value.pk } }
  }
  if (result.kind === 'not_found') {
    return { outcome: 'empty', receipt: { outcome: 'empty' } }
  }
  return { outcome: 'unavailable', receipt: { outcome: 'unavailable', reason: result.reason } }
}

/**
 * Every read of one preparation subject, journalled: an intent committed before the read and its
 * result after, within the preparation's read budget. A read the budget cuts short, or one asked
 * for once it is spent, which is never sent, is retained as unavailable.
 */
export function readJournal(pool: Pool, scope: ListReadScope, deadline: number) {
  const receipts: MatchReadReceipt[] = []
  let sequence = 0
  let unavailableReads = 0
  const pending = new Set<Promise<unknown>>()

  async function journalled<T>(
    intent: Record<string, unknown>,
    /** Sends the read, given the milliseconds of budget left. */
    read: (remainingMs: number) => Promise<T>,
    receiptOf: (result: T) => JournalReceipt,
    unavailable: T,
  ): Promise<T> {
    const intentId = randomUUID()
    const readSequence = ++sequence
    const bytes = Buffer.from(canonicalRecord(intent))
    await transaction(pool, (client) =>
      insertListReadIntent(client, intentId, scope, readSequence, bytes),
    )
    const refused = {
      outcome: 'unavailable' as const,
      receipt: { outcome: 'unavailable', reason: 'budget' },
    }
    let result: T = unavailable
    let receipt: JournalReceipt = refused
    // A read once the budget is spent is refused without being sent.
    const remainingMs = Math.floor(deadline - clock.now())
    if (remainingMs >= 1) {
      let cancelTimer: (() => void) | undefined
      const budget = new Promise<'budget'>((resolve) => {
        cancelTimer = clock.after(remainingMs, () => resolve('budget'))
      })
      try {
        const raced = await Promise.race([read(remainingMs), budget])
        if (raced !== 'budget') {
          result = raced
          receipt = receiptOf(raced)
        }
      } finally {
        cancelTimer?.()
      }
    }
    if (receipt.outcome === 'unavailable') {
      unavailableReads += 1
    }
    const receiptBytes = Buffer.from(canonicalRecord(receipt.receipt))
    await transaction(pool, (client) =>
      insertListReadResult(client, intentId, receipt, receiptBytes),
    )
    receipts[readSequence - 1] = {
      id: intentId,
      sequence: readSequence,
      intent: sha256(bytes).toString('hex'),
      outcome: receipt.outcome,
      result: sha256(receiptBytes).toString('hex'),
    }
    return result
  }

  function tracked<T>(work: Promise<T>) {
    pending.add(work)
    // Callers hold `work` and see its rejection; this derived promise only must not go unhandled.
    void work.finally(() => pending.delete(work)).catch(() => undefined)
    return work
  }

  return {
    /** Sends one read; `unavailable` is its result when the budget ran out first. */
    read: <T>(
      intent: Record<string, unknown>,
      send: (remainingMs: number) => Promise<T>,
      receiptOf: (result: T) => JournalReceipt,
      unavailable: T,
    ) => tracked(journalled(intent, send, receiptOf, unavailable)),
    receipts: (): readonly MatchReadReceipt[] => receipts,
    /** Waits for every result to be written. */
    async settled() {
      while (pending.size) {
        await Promise.allSettled([...pending])
      }
    },
    /** Whether any read so far was unavailable: nothing can stand on what it read. */
    anyUnavailable: () => unavailableReads > 0,
  }
}
