import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { recordGone } from '#/execution/response.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { supportedStates } from './effects-state.service.ts'
import { effectStepKey, type EffectStep } from './effects-step.ts'

/** The Part or stock item an effect was written to, and how to read it. */
export interface EffectParent {
  kind: 'get_part' | 'get_stock'
  pk: string
  read: () => Promise<Response>
}

/** The state read, the journalled request and the conflict record, replaceable in unit tests. */
const JOURNAL = {
  states: supportedStates,
  request: performSupportedRequest,
  record: recordSupportedConflict,
}

/**
 * An effect left unknown that its verification didn't find reads the record it was written to. A
 * 404 that says that record is gone means InvenTree deleted it, and what was written to it, so the
 * effect settles as a conflict and is never sent again. Any other answer leaves it unknown for a
 * later verification.
 */
export async function settleDeletedParent(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  step: EffectStep,
  recovery: SupportedRecovery | undefined,
  parent: EffectParent,
  journal: typeof JOURNAL = JOURNAL,
) {
  const operationKey = effectStepKey(step)
  const state = (await journal.states(context.pool, context.runId, context.plan)).find(
    (item) => item.operationKey === operationKey,
  )
  const notFound = state?.verification && state.verification !== 'matches'
  if (state?.certainty !== 'unknown' || !notFound) {
    return
  }
  const read = await journal.request(
    deps,
    context,
    step,
    'verify',
    { kind: parent.kind, step: 'effect_parent', pk: parent.pk },
    parent.read,
    recovery,
  )
  const model = parent.kind === 'get_part' ? 'Part' : 'StockItem'
  if (!read || !recordGone(read.status, read.bytes, model)) {
    return
  }
  // An image or a parameter is part of the Part itself; an attachment is a record of its own.
  const ownField = state.kind === 'part_image' || state.kind === 'parameter_fill'
  await journal.record(
    deps.pool,
    context.runId,
    operationKey,
    read.intentId,
    ownField ? 'part_missing' : 'attachment_parent_missing',
  )
}
