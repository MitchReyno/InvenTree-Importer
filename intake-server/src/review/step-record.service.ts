import type { StepRecordDto, SupportedEffectResultDto } from '@invimport/contracts'
import { namedCatalogueRecords } from '#/execution/effects/catalogue-records.ts'
import type { LastLooks, TargetRecord } from '#/execution/effects/deleted-records.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import {
  createdRecord,
  datasheetStep,
  neverSent,
  ownerOfTarget,
  writtenTo,
} from '#/execution/effects/state-rules.ts'
import { isOfOrder } from './order-step.ts'
import type { PreparedAgain } from './round-outcomes.service.ts'
import { madeAnywhere, type MadeDrafts } from './same-change.ts'

type StepKind = SupportedEffectResultDto['kind']
type Model = StepRecordDto['model']

/** The record each kind of step goes on; null for one that makes a record of its own. */
const GOES_ON: Record<StepKind, Model | null> = {
  parameter: 'part',
  parameter_fill: 'part',
  parameter_change: 'part',
  manufacturer: 'part',
  supplier: 'part',
  add_manufacturer_part: 'part',
  add_supplier_part: 'part',
  part_attachment: 'part',
  part_image: 'part',
  datasheet_fill: 'part',
  manufacturer_datasheet: 'manufacturerpart',
  link_stock_barcode: 'stockitem',
  stock_tags: 'stockitem',
  stock_note: 'stockitem',
  stock_attachment: 'stockitem',
  order_note: 'purchaseorder',
  create_order_line: 'purchaseorder',
  issue_order: 'purchaseorder',
  complete_order: 'purchaseorder',
  create_stock: null,
  create_part: null,
  create_location: null,
  create_company: null,
  create_manufacturer: null,
  create_category: null,
  create_template: null,
  create_category_link: null,
  create_order: null,
}

interface Found {
  record: TargetRecord | null
  /** What InvenTree deletes it with: the Part it is on, and a manufacturer part's company. */
  owners: readonly (TargetRecord | null)[]
}

/** The item a stock step's own line was added as, and the Part that is stock of. */
function stockOf(plan: EffectsPlan, state: SupportedState, made: readonly SupportedState[]): Found {
  const step = plan.effects.find((item) => item.operationKey === state.operationKey)
  const line = made.find((item) => item.operationKey === step?.dependencies[0])
  return line
    ? { record: createdRecord(line), owners: [writtenTo(plan, line, made)] }
    : { record: null, owners: [] }
}

/** The company of the manufacturer part a datasheet goes on. The plan names none for one InvenTree had. */
function manufacturersOf(
  plan: EffectsPlan,
  state: SupportedState,
  made: readonly SupportedState[],
): TargetRecord[] {
  const on = datasheetStep(plan, state)?.manufacturerPart
  const add =
    on && 'operationKey' in on && plan.effects.find((item) => item.operationKey === on.operationKey)

  const madePk = (key: string) =>
    made.find((item) => item.operationKey === key)?.remotePks[0] ?? null

  return add ? namedCatalogueRecords(plan, add, madePk) : []
}

/** The record a step goes on, or null while its number isn't known. */
export function goesOn(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  state: SupportedState,
  deleted: LastLooks,
): StepRecordDto | null {
  const model = GOES_ON[state.kind as StepKind]
  if (!model) {
    return null
  }
  // One whose own result isn't known may be another record than the one it names.
  const made = states.filter(({ certainty }) => certainty === 'confirmed')
  const { record, owners } =
    model === 'stockitem'
      ? stockOf(plan, state, made)
      : {
          record: writtenTo(plan, state, made),
          owners: [ownerOfTarget(plan, state, made), ...manufacturersOf(plan, state, made)],
        }
  if (!record) {
    return null
  }
  const gone =
    deleted.has(record) || owners.some((owner) => owner && deleted.goneWith(record, owner))
  return { model, pk: record.pk, ...(gone ? { deleted: true } : {}) }
}

/** Whether a round made nothing of a step, and never will. */
const isOver = (state: SupportedState) =>
  state.certainty === 'none' && (state.rejected || state.conflict !== null || neverSent(state))

/**
 * The steps no round can send as the lots are now: this one is done with them, none took them up,
 * and each lot that could take one along is excluded.
 */
export const stuckSteps = (
  states: readonly SupportedState[],
  { steps, sendable }: Pick<PreparedAgain, 'steps' | 'sendable'>,
) =>
  states.filter((state) => {
    const way = steps.get(state.operationKey)
    return (way || isOver(state)) && !sendable.has(state.operationKey) && !way?.prepared_again
  })

/**
 * The record each of these steps goes on, which no round can send (`stuckSteps`). Any round may be the one that
 * made the record, or found it deleted, but a step of an order goes only on what its own round made.
 */
export function stepRecords(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  stuck: readonly SupportedState[],
  made: MadeDrafts,
  looks: LastLooks,
): Map<string, { goes_on: StepRecordDto }> {
  const everMade = madeAnywhere(plan, states, made)
  return new Map(
    stuck.flatMap((state) => {
      const record = goesOn(plan, isOfOrder(plan, state) ? states : everMade, state, looks)
      return record ? [[state.operationKey, { goes_on: record }] as const] : []
    }),
  )
}
