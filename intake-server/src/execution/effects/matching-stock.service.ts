import { canonical } from '@invimport/contracts/json'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { recordGone, responseObject, responsePk } from '#/execution/response.ts'
import { NEWEST_STOCK_PAGE, type inventoryTransport } from '#/inventory/transport.ts'
import type { AnswerFacts } from './create-answers.ts'
import { ITEM_STEP, mayBeSent, recordRow, sentPart, takenRecords } from './answer-facts.service.ts'
import type { SupportedJournalContext, SupportedRecovery } from './effects-journal.service.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { performSupportedRequest, type SupportedRequest } from './effects-request.service.ts'
import { effectStepKey, type EffectStep } from './effects-step.ts'
import { dayBefore } from './stock-age.ts'

type Transport = ReturnType<typeof inventoryTransport>

/**
 * A page's rows carry each item's notes, so it can pass the journal's 64 KiB. Only its digest is
 * then kept, since the page only says which items to read.
 */
const STOCK_PAGE_BYTES = 8 * 1024 * 1024

/** A stock create whose item nothing names, and the items that can't be its. */
export interface LostStock extends Pick<AnswerFacts, 'sentAt' | 'heldBefore'> {
  /** The version of the plan that sent it, which says how InvenTree stores each field. */
  version: EffectsPlan['version']
  request: Buffer
  /** Items the operator said aren't what it made. */
  ruledOut: ReadonlySet<string>
}

/** An item whose own read may be what a lost create made, by that read. */
export interface FoundStock {
  pk: string
  intentId: string
}

interface Look {
  /** The most of the Part's newest stock to look through. */
  most: number
  /** Whether the look fails when the Part has more stock since the create than that. */
  whole?: boolean
}

interface AskedRead {
  specification: object
  send: () => Promise<Response>
  maxBytes?: number
}

/**
 * Reads for one step. A step is never sent the same read twice in one dispatch, so looks for more
 * than one create share a reader, which answers a repeat with the reply it already has.
 */
export function stockReader(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  step: EffectStep,
  recovery: SupportedRecovery | undefined,
) {
  const replies = new Map<string, SupportedRequest | null>()
  return async ({ specification, send, maxBytes }: AskedRead) => {
    const key = canonical(specification)
    const known = replies.get(key)
    if (known !== undefined) {
      return known
    }
    const reply = await performSupportedRequest(
      deps,
      context,
      step,
      'read',
      specification,
      send,
      recovery,
      maxBytes,
    )
    replies.set(key, reply)
    return reply
  }
}

type StockReader = ReturnType<typeof stockReader>

/**
 * Reads the Part's newest stock, then each item that may be the one a lost create made, and gives
 * those that still may be. Null when a read failed, so nothing is known. A deleted Part took its
 * stock with it (`StockItem.part`, `on_delete=CASCADE`, stock/models.py), so nothing is left to find.
 */
export async function readMatchingStock(
  read: StockReader,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  lost: LostStock,
  { most, whole = false }: Look,
): Promise<FoundStock[] | null> {
  const { plan, runId } = context
  const part = sentPart(lost.request)
  if (part === null) {
    throw new Error('verification_binding_unavailable')
  }

  const candidates = new Set<string>()
  const createdAfter = dayBefore(lost.sentAt)
  for (let offset = 0; ; offset += NEWEST_STOCK_PAGE) {
    if (offset >= most) {
      if (whole) {
        return null
      }
      break
    }
    const page = await read({
      specification: { kind: 'list_newest_stock', part, createdAfter, offset: String(offset) },
      send: () => transport.listNewestStock(plan, { part, createdAfter, offset }),
      maxBytes: STOCK_PAGE_BYTES,
    })
    const rows = page?.status === 200 ? stockRows(page.bytes) : null
    if (!rows) {
      const gone = page !== null && (await partGone(read, context, transport, part))
      return gone ? [] : null
    }
    for (const item of rows) {
      if (mayBeSent(lost, lost.request, item, lost, 'list')) {
        candidates.add(item.pk)
      }
    }
    if (rows.length < NEWEST_STOCK_PAGE) {
      break
    }
  }

  const scope = { targetId: plan.targetId, runId, operationKey: effectStepKey(step) }
  const taken = await takenRecords(context.pool, { ...scope, kind: 'create_stock' }, [
    ...candidates,
  ])
  const found: FoundStock[] = []
  for (const pk of candidates) {
    if (taken.has(pk) || lost.ruledOut.has(pk)) {
      continue
    }
    const item = await read({
      specification: { kind: 'get_stock', step: ITEM_STEP, pk },
      send: () => transport.readSupported(plan, 'create_stock', pk),
    })
    const row = item?.status === 200 ? recordRow(item.bytes, pk) : null
    if (!row && item?.status !== 404) {
      return null
    }
    if (row && mayBeSent(lost, lost.request, { pk, row }, lost)) {
      found.push({ pk, intentId: item!.intentId })
    }
  }
  return found
}

/**
 * Whether InvenTree says the Part is deleted. Its stock list refuses a Part that isn't there as it
 * does any other filter (`ModelChoiceFilter`, stock/api.py:644), so only the Part's own 404 says so.
 */
async function partGone(
  read: StockReader,
  context: SupportedJournalContext,
  transport: Transport,
  part: string,
) {
  const operation = { kind: 'get_part', pk: part } as const
  const reply = await read({
    // Named apart from the read a create makes of its own Part.
    specification: { ...operation, step: 'stock_list_refused' },
    send: () => transport.read(context.plan, operation),
  })
  return reply !== null && recordGone(reply.status, reply.bytes, 'Part')
}

/** The items on one page of stock, or null when it isn't InvenTree's list. */
function stockRows(bytes: Buffer) {
  try {
    const { results } = responseObject(bytes)
    if (!Array.isArray(results)) {
      return null
    }
    return results.map((row: Record<string, unknown>) => ({ pk: responsePk(row.pk), row }))
  } catch {
    return null
  }
}
