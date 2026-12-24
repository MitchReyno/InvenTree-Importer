import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { recordGone, type GoneModel } from '#/execution/response.ts'
import {
  recordSupportedConflict,
  type SupportedJournalContext,
  type SupportedRecovery,
} from './effects-journal.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import { supportedStates, type SupportedState } from './effects-state.service.ts'
import { effectStepKey, type EffectStep } from './effects-step.ts'

/** The record an effect was written to, and how to read it. */
export interface EffectParent {
  kind: keyof typeof PARENT_MODELS
  pk: string
  read: () => Promise<Response>
}

const PARENT_MODELS = {
  get_part: 'Part',
  get_stock: 'StockItem',
  manufacturer: 'ManufacturerPart',
} as const satisfies Record<string, GoneModel>

/** The state read, the journalled request and the conflict record, replaceable in unit tests. */
const JOURNAL = {
  states: supportedStates,
  request: performSupportedRequest,
  record: recordSupportedConflict,
}

/** What InvenTree answered a check of the effect's own record, once retained. */
export interface OwnRecordRead {
  intentId: string
  status: number
  bytes: Buffer
}

/**
 * The record each effect makes, fills or tags. An image has none here: it is a field of its Part,
 * whose 404 `settleDeletedParent` reads.
 */
const OWN_MODELS: Readonly<Record<string, GoneModel>> = {
  create_part: 'Part',
  create_stock: 'StockItem',
  create_location: 'StockLocation',
  create_company: 'Company',
  create_category: 'PartCategory',
  create_template: 'ParameterTemplate',
  create_category_link: 'PartCategoryParameterTemplate',
  create_manufacturer: 'Company',
  parameter: 'Parameter',
  manufacturer: 'ManufacturerPart',
  supplier: 'SupplierPart',
  parameter_fill: 'Parameter',
  parameter_change: 'Parameter',
  add_manufacturer_part: 'ManufacturerPart',
  add_supplier_part: 'SupplierPart',
  part_attachment: 'Attachment',
  datasheet_fill: 'Attachment',
  stock_attachment: 'Attachment',
  manufacturer_datasheet: 'Attachment',
  stock_tags: 'StockItem',
}

/** Whether InvenTree said the effect's own record is deleted, which its parent's never proves. */
function ownRecordGone(kind: string, own: OwnRecordRead | null): own is OwnRecordRead {
  const model = Object.hasOwn(OWN_MODELS, kind) ? OWN_MODELS[kind] : null
  return own !== null && model !== null && recordGone(own.status, own.bytes, model)
}

/**
 * A create or tags update left unknown settles as a conflict, never sent again, once InvenTree has
 * said the record it made or tagged is deleted. A confirmed one stays confirmed: it happened.
 */
export async function settleDeletedCreate(
  deps: Pick<ApplyDependencies, 'pool'>,
  context: Pick<SupportedJournalContext, 'runId'>,
  state: SupportedState,
  own: OwnRecordRead,
  record: typeof recordSupportedConflict = recordSupportedConflict,
) {
  if (state.certainty === 'unknown' && ownRecordGone(state.kind, own)) {
    await record(deps.pool, context.runId, state.operationKey, own.intentId, 'own_record_missing')
  }
}

/**
 * An effect left unknown settles as a conflict, never sent again, once InvenTree has said that what
 * it wrote is deleted. `own` is this check's read of the effect's own record, and only that read's
 * deleted-record 404 proves an attachment or parameter gone, since either can outlive its parent.
 * The parent is then read too: its 404 says why, and proves it deleted for the run's other effects
 * (`deletedRecords`). An image is a field of the Part, so it settles only on the Part's 404.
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
  if (state?.certainty !== 'unknown') {
    return
  }
  const gone = ownRecordGone(state.kind, own) ? own : null
  const imageUnmatched =
    state.kind === 'part_image' && state.verification !== null && state.verification !== 'matches'
  if (!gone && !imageUnmatched) {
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
  const model = PARENT_MODELS[parent.kind]
  if (!read || !recordGone(read.status, read.bytes, model)) {
    if (gone) {
      await journal.record(
        deps.pool,
        context.runId,
        operationKey,
        gone.intentId,
        'own_record_missing',
      )
    }
    return
  }
  // What the conflict says was lost: a value on the Part, or a file. Both proofs are above.
  const usesPartMissingReason = ['part_image', 'parameter_fill', 'parameter_change'].includes(
    state.kind,
  )
  await journal.record(
    deps.pool,
    context.runId,
    operationKey,
    read.intentId,
    usesPartMissingReason ? 'part_missing' : 'attachment_parent_missing',
  )
}
