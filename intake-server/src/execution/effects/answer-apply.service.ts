import type { PoolClient } from 'pg'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { lockRun } from '#/execution/authority.service.ts'
import { cancellationVersion } from '#/execution/cancellation.service.ts'
import { recordGone, responseObject, responsePk } from '#/execution/response.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import { executorTransaction } from '#/execution/transaction.ts'
import { NEWEST_STOCK_PAGE, type inventoryTransport } from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import {
  ITEM_STEP,
  mayBeSent,
  namedRecordTaken,
  recordRow,
  sentPart,
  takenRecords,
} from './answer-facts.service.ts'
import { answerOffered } from './create-answers.ts'
import {
  acceptsAny,
  closeInterruptedWrites,
  type AcceptsCheck,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { effectStepKey, type EffectStep } from './effects-step.ts'
import { dayBefore } from './stock-age.ts'
import { insertSupportedConflict } from './supported-assessments.repository.ts'
import { selectSentCreateIntent } from './supported-journal.repository.ts'

type Transport = ReturnType<typeof inventoryTransport>

/** The most of a Part's newest stock an answer looks through. */
const MOST_STOCK = 100
/**
 * A page's rows carry each item's notes, so it can pass the journal's 64 KiB. Only its digest is
 * then kept, since the page only says which items to read.
 */
const STOCK_PAGE_BYTES = 8 * 1024 * 1024

/**
 * Applies the operator's answer for one unknown effect, sending no write. Returns `check` when the
 * answer names a record for the step's own verification to read, else `done`. An answer the run no
 * longer offers does nothing.
 */
export async function applyCreateAnswer(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  recovery: SupportedRecovery,
  current: SupportedState,
): Promise<'check' | 'done'> {
  if (recovery.kind === 'keep_as_found') {
    await settle(context, recovery, current, keptRecord)
    return 'done'
  }
  const answer = recovery.kind === 'name_record' ? 'name_record' : 'settle_not_made'
  if (!answerOffered(current, answer, clock.wallNow())) {
    return 'done'
  }
  await closeInterruptedWrites(context, step, null)
  if (answer === 'name_record') {
    return 'check'
  }
  const looked =
    current.kind !== 'create_stock' ||
    (await readMatchingStock(deps, context, transport, step, recovery, current))
  if (looked) {
    await settle(context, recovery, current, neverMade)
  }
  return 'done'
}

interface Settled {
  intentId: string
  reason: SupportedConflictReason
}

/** What a fresh read of the run says an answer settles as, or null when it no longer does. */
type Settles = (
  client: PoolClient,
  context: SupportedJournalContext,
  recovery: SupportedRecovery,
  state: SupportedState,
) => Promise<Settled | null>

/** Records an answer, judged again under the locks that record it. */
async function settle(
  context: SupportedJournalContext,
  recovery: SupportedRecovery,
  current: SupportedState,
  settles: Settles,
) {
  await context.health()
  await executorTransaction(context.pool, async (client) => {
    await lockRun(client, context.runId)
    if (recovery.cancelVersion !== BigInt(await cancellationVersion(client, context.runId))) {
      return
    }
    const states = await supportedStates(client, context.runId, context.plan)
    const state = states.find((item) => item.operationKey === current.operationKey)
    const settled = state ? await settles(client, context, recovery, state) : null
    if (settled) {
      const { intentId, reason } = settled
      await insertSupportedConflict(client, intentId, context.runId, current.operationKey, reason)
    }
  })
}

const neverMade: Settles = async (_client, _context, _recovery, state) => {
  const clear =
    answerOffered(state, 'settle_not_made', clock.wallNow()) &&
    state.answerFacts!.matchingStock.length === 0
  return clear && state.createIntentId
    ? { intentId: state.createIntentId, reason: 'create_not_made' }
    : null
}

const keptRecord: Settles = async (client, { runId, plan }, { remotePk }, state) => {
  const check = state.answerFacts?.check
  if (
    !check ||
    remotePk === null ||
    check.remotePk !== remotePk ||
    !answerOffered(state, 'keep_as_found', clock.wallNow()) ||
    (await namedRecordTaken(client, runId, plan, state, remotePk))
  ) {
    return null
  }
  return { intentId: check.intentId, reason: 'record_kept_as_found' }
}

/**
 * Reads the Part's newest stock, then each item that may be the one sent, so the settle can judge
 * them from their own retained replies (`AnswerFacts.matchingStock`). False when a read failed.
 * A deleted Part took its stock with it (`StockItem.part`, `on_delete=CASCADE`, stock/models.py), so
 * nothing is left to look through.
 */
async function readMatchingStock(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  recovery: SupportedRecovery,
  current: SupportedState,
) {
  const sent = (await selectSentCreateIntent(context.pool, current, context.runId)).rows[0]
  const part = sent ? sentPart(sent.request_bytes) : null
  if (part === null) {
    throw new Error('verification_binding_unavailable')
  }

  const candidates = new Set<string>()
  const createdAfter = dayBefore(current.answerFacts!.sentAt)
  for (let offset = 0; offset < MOST_STOCK; offset += NEWEST_STOCK_PAGE) {
    const page = await performSupportedRequest(
      deps,
      context,
      step,
      'read',
      { kind: 'list_newest_stock', part, createdAfter, offset: String(offset) },
      () => transport.listNewestStock(context.plan, { part, createdAfter, offset }),
      recovery,
      STOCK_PAGE_BYTES,
    )
    const rows = page?.status === 200 ? stockRows(page.bytes) : null
    if (!rows) {
      return page !== null && partGone(deps, context, transport, step, recovery, part)
    }
    for (const item of rows) {
      if (mayBeSent(context.plan, sent.request_bytes, item, current.answerFacts!, 'list')) {
        candidates.add(item.pk)
      }
    }
    if (rows.length < NEWEST_STOCK_PAGE) {
      break
    }
  }

  const { plan, runId } = context
  const scope = { targetId: plan.targetId, runId, operationKey: effectStepKey(step) }
  const taken = await takenRecords(context.pool, { ...scope, kind: current.kind }, [...candidates])
  const ruledOut = new Set(recovery.ruledOutPks)
  for (const pk of candidates) {
    if (taken.has(pk) || ruledOut.has(pk)) {
      continue
    }
    const read = await performSupportedRequest(
      deps,
      context,
      step,
      'read',
      { kind: 'get_stock', step: ITEM_STEP, pk },
      () => transport.readSupported(plan, 'create_stock', pk),
      recovery,
    )
    const told = read?.status === 200 ? recordRow(read.bytes, pk) !== null : read?.status === 404
    if (!told) {
      return false
    }
  }
  return true
}

/**
 * Whether InvenTree says the Part is deleted. Its stock list refuses a Part that isn't there as it
 * does any other filter (`ModelChoiceFilter`, stock/api.py:644), so only the Part's own 404 says so.
 */
async function partGone(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  transport: Transport,
  step: EffectStep,
  recovery: SupportedRecovery,
  part: string,
) {
  const operation = { kind: 'get_part', pk: part } as const
  const read = await performSupportedRequest(
    deps,
    context,
    step,
    'read',
    operation,
    () => transport.read(context.plan, operation),
    recovery,
  )
  return read !== null && recordGone(read.status, read.bytes, 'Part')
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

/**
 * Whether a check's result may be recorded. A record the operator named is the create's only while
 * no other effect on the target has it, asked under the target's lock.
 */
export function acceptsNamedRecord(
  context: Pick<SupportedJournalContext, 'runId' | 'plan'>,
  recovery: SupportedRecovery | undefined,
  state: SupportedState,
): AcceptsCheck {
  const { kind, remotePk } = recovery ?? {}
  if (kind !== 'name_record' || !remotePk) {
    return acceptsAny
  }
  return async (client, outcome) =>
    outcome !== 'matches' ||
    !(await namedRecordTaken(client, context.runId, context.plan, state, remotePk))
}
