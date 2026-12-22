import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { recordGone } from '#/execution/response.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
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

/** What InvenTree answered a check of the effect's own attachment or parameter, once retained. */
export interface OwnRecordRead {
  status: number
  bytes: Buffer
}

/**
 * Whether this check proved the effect itself gone, short of its parent. An attachment or a
 * parameter is a record of its own that can outlive its parent, so only its own deleted-record 404
 * proves it. An image is a field of the Part, so the Part's 404 is its proof.
 */
function ownRecordGone(state: SupportedState, own: OwnRecordRead | null) {
  if (state.kind === 'part_image') {
    return state.verification !== null && state.verification !== 'matches'
  }
  const model = state.kind === 'parameter_fill' ? 'Parameter' : 'Attachment'
  return own !== null && recordGone(own.status, own.bytes, model)
}

/**
 * An effect left unknown settles as a conflict, never sent again, once InvenTree has said that both
 * it and the record it was written to are deleted. `own` is this check's read of the effect's own
 * record: one that read back as sent has already confirmed the effect, so nothing settles here. Any
 * other answer to either read leaves the effect unknown for a later verification.
 */
export async function settleDeletedParent(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  step: EffectStep,
  recovery: SupportedRecovery | undefined,
  own: OwnRecordRead | null,
  parent: EffectParent,
  journal: typeof JOURNAL = JOURNAL,
) {
  const operationKey = effectStepKey(step)
  const state = (await journal.states(context.pool, context.runId, context.plan)).find(
    (item) => item.operationKey === operationKey,
  )
  if (state?.certainty !== 'unknown' || !ownRecordGone(state, own)) {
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
  // TODO(#1153): an effect whose own record is gone but whose parent still exists never settles.
  const model = parent.kind === 'get_part' ? 'Part' : 'StockItem'
  if (!read || !recordGone(read.status, read.bytes, model)) {
    return
  }
  // What the conflict says was lost: a value on the Part, or a file. Both proofs are above.
  const usesPartMissingReason = state.kind === 'part_image' || state.kind === 'parameter_fill'
  await journal.record(
    deps.pool,
    context.runId,
    operationKey,
    read.intentId,
    usesPartMissingReason ? 'part_missing' : 'attachment_parent_missing',
  )
}
