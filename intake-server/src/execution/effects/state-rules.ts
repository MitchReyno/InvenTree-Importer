import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import { namedCatalogueRecords, neededCatalogueCreates } from './catalogue-records.ts'
import {
  goesWithOwner,
  type DeletedRecords,
  type LastLooks,
  type TargetModel,
  type TargetRecord,
} from './deleted-records.ts'
import {
  locationCreateKey,
  logicalEffectKey,
  type EffectOperation,
  type EffectsPlan,
} from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import { isStockStepKind, stockAttachmentKey } from './stock-steps.ts'
import { existingPartChangeKey } from './existing-part-changes.ts'
import { manufacturerDatasheetKey } from './manufacturer-datasheets.ts'
import { makesRecord, recordModel } from './record-models.ts'
import {
  isKeyedCreate,
  lineCreateKey,
  orderCreateKey,
  orderLotOf,
  orderNeeds,
} from './order-steps.ts'
import { isOrderStepKind, receivedLots } from './purchase-order-plan.ts'
import { gapsFillKey, partImageKey } from './stage-effects-scope.ts'

/**
 * A file effect (attachment, datasheet, Part image) is confirmed only by a verified download from
 * its expected Part, stock item or manufacturer part, which `part` names or `partOperationKey` makes.
 */
export function fileExpectation(
  plan: EffectsPlan,
  operation: { operationKey: string; kind: string },
) {
  if (operation.kind === 'part_attachment') {
    const transfer = plan.partAttachments.find(
      (item) => partTransferKey(item) === operation.operationKey,
    )
    return transfer
      ? {
          part: transfer.part,
          partOperationKey: transfer.partOperationKey,
          blobDigest: transfer.version.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'part_image') {
    const binding = plan.partImages?.find((item) => partImageKey(item) === operation.operationKey)
    return binding
      ? {
          part: binding.part,
          partOperationKey: binding.partOperationKey,
          blobDigest: binding.version.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'stock_attachment') {
    const attachment = plan.attachments.find(
      (item) => stockAttachmentKey(item.artifactKey) === operation.operationKey,
    )
    // The expected item is the one the stock line's own create was confirmed as.
    return attachment
      ? {
          part: null,
          partOperationKey: attachment.stockOperationKey,
          blobDigest: attachment.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'datasheet_fill') {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === operation.operationKey)
    return fill?.kind === 'datasheet'
      ? { part: fill.part, partOperationKey: null, blobDigest: fill.version.blobDigest }
      : undefined
  }
  const datasheet = datasheetStep(plan, operation)
  if (datasheet) {
    const { manufacturerPart, version } = datasheet
    return {
      part: 'pk' in manufacturerPart ? manufacturerPart.pk : null,
      partOperationKey: 'pk' in manufacturerPart ? null : manufacturerPart.operationKey,
      blobDigest: version.blobDigest,
    }
  }
  return undefined
}

/** The manufacturer part's datasheet a step uploads, if it is one. */
export function datasheetStep(plan: EffectsPlan, step: { operationKey: string; kind: string }) {
  return step.kind === 'manufacturer_datasheet'
    ? plan.manufacturerDatasheets?.find(
        (item) => manufacturerDatasheetKey(item) === step.operationKey,
      )
    : undefined
}

const CREATED_MODELS: Readonly<Record<string, TargetModel>> = {
  create_part: 'Part',
  create_stock: 'StockItem',
  manufacturer: 'ManufacturerPart',
  add_manufacturer_part: 'ManufacturerPart',
  create_location: 'StockLocation',
  create_category: 'PartCategory',
  create_template: 'ParameterTemplate',
  create_category_link: 'PartCategoryParameterTemplate',
  create_manufacturer: 'Company',
  create_company: 'Company',
  manufacturer_datasheet: 'Attachment',
  create_order: 'PurchaseOrder',
  create_order_line: 'PurchaseOrderLineItem',
}

/** The one record a create made that later effects need, or null for any other effect. */
export function createdRecord(
  state: Pick<SupportedState, 'kind' | 'remotePks'>,
): TargetRecord | null {
  return oneRecord(
    Object.hasOwn(CREATED_MODELS, state.kind) ? CREATED_MODELS[state.kind]! : null,
    state,
  )
}

function oneRecord(
  model: TargetModel | null,
  { remotePks }: Pick<SupportedState, 'remotePks'>,
): TargetRecord | null {
  return model && remotePks.length === 1 ? { model, pk: remotePks[0]! } : null
}

function madeBy(states: readonly SupportedState[], key: string | null | undefined) {
  const create = states.find((item) => item.operationKey === key)
  return create ? createdRecord(create) : null
}

/**
 * The record an effect is written to: the one the plan names, or the one an earlier
 * create of this run made. Null while that isn't known, and for a create that is written to none.
 * A link is left out: its own item read settles it as `link_item_missing`.
 */
export function writtenTo(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
): TargetRecord | null {
  const part = (pk: string | null, key: string | null): TargetRecord | null =>
    pk === null ? madeBy(states, key) : { model: 'Part', pk }

  if (state.kind === 'create_stock') {
    const line = plan.operations.find((item) => item.operationKey === state.operationKey)
    return line ? part(line.part, line.partOperationKey) : null
  }
  if (state.kind === 'parameter_fill') {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === state.operationKey)
    return fill ? part(fill.part, null) : null
  }
  if (['parameter', 'manufacturer', 'supplier'].includes(state.kind)) {
    const subject = plan.effects.find(
      (item) => item.operationKey === state.operationKey,
    )!.partSubjectId
    const prior = plan.parts.find((item) => item.subjectId === subject)?.prior
    return part(prior?.pk ?? null, logicalEffectKey(subject, 'create_part'))
  }
  if (isOrderStepKind(state.kind)) {
    return state.kind === 'create_order' ? null : orderRecord(plan, states)
  }
  if (state.kind === 'stock_tags' || state.kind === 'stock_note') {
    const step = plan.effects.find((item) => item.operationKey === state.operationKey)
    return madeBy(states, step?.dependencies[0])
  }
  const change = plan.existingPartChanges?.find(
    (item) => existingPartChangeKey(item) === state.operationKey,
  )
  if (change) {
    return part(change.part, null)
  }
  const datasheet = datasheetStep(plan, state)
  if (datasheet) {
    const { manufacturerPart } = datasheet
    return 'pk' in manufacturerPart
      ? { model: 'ManufacturerPart', pk: manufacturerPart.pk }
      : madeBy(states, manufacturerPart.operationKey)
  }
  const file = fileExpectation(plan, state)
  return file ? part(file.part, file.partOperationKey) : null
}

/** The plan's order: the one an earlier round made, or this run's own. */
function orderRecord(plan: EffectsPlan, states: readonly SupportedState[]): TargetRecord | null {
  const prior = plan.purchaseOrder?.prior
  return prior ? { model: 'PurchaseOrder', pk: prior.pk } : madeBy(states, orderCreateKey(plan))
}

/** The order and the line that stock on an order needs. */
function orderRecords(
  plan: EffectsPlan,
  { operationKey }: SupportedState,
  states: readonly SupportedState[],
): (TargetRecord | null)[] {
  const lot = orderLotOf(plan, operationKey)
  if (!lot) {
    return []
  }
  const row = lot.line?.row
  return [
    orderRecord(plan, states),
    row
      ? { model: 'PurchaseOrderLineItem', pk: row }
      : madeBy(states, lineCreateKey(plan, operationKey)),
  ]
}

/**
 * The Part a datasheet's manufacturer part is on. InvenTree deletes a manufacturer part with its
 * Part, and says so only of the Part (`company/models.py:525`).
 */
export function ownerOfTarget(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
) {
  const datasheet = datasheetStep(plan, state)
  if (!datasheet) {
    return null
  }
  const { part: pk, partSubjectId } = datasheet
  return pk === null
    ? madeBy(states, logicalEffectKey(partSubjectId, 'create_part'))
    : { model: 'Part' as const, pk }
}

/**
 * The record an effect needs besides the one it is written to: a supplier Part's manufacturer
 * Part, the pages a whole document goes beside, a stock line's location, or a new location's parent.
 */
function alsoNamed(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
): TargetRecord | null {
  if (state.kind === 'supplier' || state.kind === 'manufacturer_datasheet') {
    const made = state.kind === 'supplier' ? 'manufacturer' : state.kind
    const effect = plan.effects.find((item) => item.operationKey === state.operationKey)
    const needed = states.find(
      (item) => item.kind === made && effect?.dependencies.includes(item.operationKey),
    )
    return madeBy(states, needed?.operationKey)
  }
  if (state.kind === 'create_location') {
    const location = plan.locations?.find(
      (item) => locationCreateKey(item.draftId) === state.operationKey,
    )
    return location?.spec.parent ? { model: 'StockLocation', pk: location.spec.parent } : null
  }
  if (state.kind !== 'create_stock') {
    return null
  }
  const line = plan.operations.find((item) => item.operationKey === state.operationKey)
  return line?.location
    ? { model: 'StockLocation', pk: line.location }
    : madeBy(states, line?.locationOperationKey)
}

/** The catalogue records an effect names, each a `/5` run can prove deleted. */
function catalogueNeeds(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
) {
  const effect = plan.effects.find((item) => item.operationKey === state.operationKey)
  return effect ? namedCatalogueRecords(plan, effect, (key) => madeBy(states, key)?.pk ?? null) : []
}

/** Whether an effect was never sent and nothing settled it. */
function waiting({ certainty, conflict, rejected }: SupportedState) {
  return certainty === 'none' && !conflict && !rejected
}

interface StepNeeds {
  key: string
  needs: readonly (string | null | undefined)[]
  /** Steps it can go without some of, but not all. */
  anyOf?: readonly string[]
}

/**
 * An order is issued for the lots that will be received, so it needs one of their lines. A refused
 * line rules out only its own lot.
 */
function effectNeeds(plan: EffectsPlan, effect: EffectOperation): StepNeeds {
  const { operationKey: key, dependencies: needs } = effect
  if (effect.kind !== 'issue_order') {
    return { key, needs }
  }
  const lots = [...receivedLots(plan.purchaseOrder)].map((lot) => lineCreateKey(plan, lot))
  const made = lots.filter((line) => line !== null)
  return {
    key,
    needs: [orderCreateKey(plan)],
    ...(made.length === lots.length ? { anyOf: made } : {}),
  }
}

/** The effects made before any stock. A completion waits for the stock received on its order. */
const beforeStock = ({ kind }: EffectOperation) =>
  !isStockStepKind(kind) && kind !== 'complete_order'

const completions = (plan: EffectsPlan) =>
  plan.effects
    .filter(({ kind }) => kind === 'complete_order')
    .map((effect) => effectNeeds(plan, effect))

/** Every step of a plan after the ones it needs: its effects, its stock lines, then their steps. */
export function everyStep(plan: EffectsPlan): StepNeeds[] {
  return [
    ...plan.effects.filter(beforeStock).map((effect) => effectNeeds(plan, effect)),
    ...plan.operations.map((line) => ({
      key: line.operationKey,
      needs: [line.locationOperationKey, line.partOperationKey, ...orderNeeds(plan, line)],
    })),
    ...plan.effects
      .filter((effect) => isStockStepKind(effect.kind))
      .map((effect) => effectNeeds(plan, effect)),
    ...completions(plan),
  ]
}

/** The creates a deleted record or a changed one is followed through, by plan version. */
function followedSteps(plan: EffectsPlan): StepNeeds[] {
  return [
    ...plan.effects
      .filter((effect) => plan.catalogue && beforeStock(effect))
      .map((effect) => effectNeeds(plan, effect)),
    ...plan.operations.map((line) => ({
      key: line.operationKey,
      needs: [
        line.locationOperationKey,
        plan.catalogue ? line.partOperationKey : null,
        ...orderNeeds(plan, line),
      ],
    })),
    ...completions(plan),
  ]
}

/**
 * The effects and stock lines that will never be made because a create they wait for won't be. A
 * `/5` plan follows every such create; before it, only a stock line's new location counts. Stock
 * steps aren't marked: their unconfirmed line already holds them (`dependencyUnconfirmed`).
 */
function withoutDeletedCreates(plan: EffectsPlan, states: readonly SupportedState[]) {
  return withDependants(followedSteps(plan), states, deletedCreates(plan, states))
}

const deletedCreates = (plan: EffectsPlan, states: readonly SupportedState[]) =>
  states.filter(
    (state) => state.targetDeleted && (plan.catalogue || state.kind === 'create_location'),
  )

interface Earliest {
  at: number
  key: string
}

/**
 * The first create this step waits for that a deleted record rules out, or undefined when the
 * deleted record is the step's own.
 */
export function deletedNeed(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  { operationKey, targetDeleted }: Pick<SupportedState, 'operationKey' | 'targetDeleted'>,
) {
  // Asked of every step of a round, most of which lost nothing.
  if (!targetDeleted) {
    return undefined
  }
  const creates = new Map(deletedCreates(plan, states).map((state) => [state.operationKey, state]))
  /** The earliest create each deleted one waits for, or itself. */
  const first = new Map<string, Earliest>()

  const lost = (need: string | null | undefined) => {
    if (!need || !creates.has(need)) {
      return []
    }
    // A plan that follows only locations doesn't list them among its steps.
    return first.get(need) ?? { at: -1, key: need }
  }

  // Steps come after the ones they need, so one pass follows a whole chain.
  for (const [at, { key, needs }] of followedSteps(plan).entries()) {
    const [found] = needs.flatMap(lost).sort((a, b) => a.at - b.at)
    if (key === operationKey) {
      return found && creates.get(found.key)
    }
    if (creates.has(key)) {
      first.set(key, found ?? { at, key })
    }
  }
  return undefined
}

/** The operations `from` names, and each one never sent that waits for them, however far on. */
function withDependants(
  steps: readonly StepNeeds[],
  states: readonly SupportedState[],
  from: readonly SupportedState[],
) {
  const reached = new Set(from.map((state) => state.operationKey))
  const unsent = new Set(states.flatMap((state) => (waiting(state) ? state.operationKey : [])))
  // Steps come after the ones they need, so one pass follows a whole chain.
  for (const { key, needs, anyOf } of steps) {
    const without =
      needs.some((need) => need && reached.has(need)) ||
      (anyOf !== undefined && anyOf.every((need) => reached.has(need)))
    if (unsent.has(key) && without) {
      reached.add(key)
    }
  }
  return reached
}

/** The record an effect made that InvenTree deletes with what it was made on. */
function ownedRecord(state: SupportedState) {
  const made = makesRecord(state.kind) ? oneRecord(recordModel(state.kind), state) : null
  return made && goesWithOwner(made) ? made : null
}

/** The records a run's steps made or go on that InvenTree could have deleted with their owner. */
export function ownedRecords(plan: EffectsPlan, states: readonly SupportedState[]) {
  return states.flatMap((state) => {
    const on = writtenTo(plan, state, states)
    return [ownedRecord(state), on && goesWithOwner(on) ? on : null].filter((item) => item !== null)
  })
}

/** The deleted record that what an effect was written to, or made, has gone with. */
function deletedParent(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  state: SupportedState,
  deleted: LastLooks,
): TargetRecord | null {
  const target = writtenTo(plan, state, states)
  const owner = ownerOfTarget(plan, state, states)
  const own = ownedRecord(state)
  // TODO(#1458): a stock photo or tags row doesn't follow its item to the item's Part.
  // TODO(#1459): a datasheet's row doesn't follow its manufacturer part to the manufacturer.
  if (!target) {
    return deleted.has(owner) ? owner : null
  }
  if (own) {
    return deleted.goneWith(own, target)
  }
  if (deleted.has(target)) {
    return target
  }
  return owner && deleted.goneWith(target, owner)
}

/** The Part an effect's record was moved to, when it went with that one. */
function movedToPart(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  state: SupportedState,
  parent: TargetRecord | null,
) {
  const madeOn = ownedRecord(state) && writtenTo(plan, state, states)
  return parent && madeOn && parent.pk !== madeOn.pk ? parent.pk : null
}

/**
 * A step with its deletion marks as another set of deleted records gives them, only to show.
 * TODO(#1659): a value or company part doesn't follow its template or company, which take it along.
 */
export function withDeletions(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  state: SupportedState,
  deleted: LastLooks,
): SupportedState {
  const parent = deletedParent(plan, states, state, deleted)
  return {
    ...state,
    recordDeleted: deleted.has(oneRecord(recordModel(state.kind), state)),
    parentDeleted: parent !== null,
    movedToPart: movedToPart(plan, states, state, parent),
  }
}

/**
 * Marks each effect never sent that needs a record proven deleted, or a create so marked, since
 * that record will never be made. A confirmed effect whose Part or stock item is proven deleted is
 * marked apart: it happened, but its record may now be on nothing.
 */
export function withDeletedTargets(
  plan: EffectsPlan,
  states: SupportedState[],
  deleted: DeletedRecords,
) {
  // A run settles by what it found deleted, whatever was moved since.
  const looks: LastLooks = {
    has: (record) => deleted.has(record),
    goneWith: (_, owner) => (deleted.has(owner) ? owner : null),
  }
  const marked = states.map((state) => {
    const parent = writtenTo(plan, state, states)
    if (state.certainty === 'confirmed') {
      const parentDeleted = deletedParent(plan, states, state, looks) !== null
      return parentDeleted ? { ...state, parentDeleted } : state
    }
    const needs = [
      parent,
      alsoNamed(plan, state, states),
      ...catalogueNeeds(plan, state, states),
      ...orderRecords(plan, state, states),
    ]
    return waiting(state) && needs.some((record) => deleted.has(record))
      ? { ...state, targetDeleted: true }
      : state
  })
  const ruledOut = withoutDeletedCreates(plan, marked)
  return marked.map((state) =>
    ruledOut.has(state.operationKey) ? { ...state, targetDeleted: true } : state,
  )
}

/** Why a step will never be sent: a record it needs was never made, or was kept as found. */
export type RuledOutBy = 'not_made' | 'kept_as_found'

/**
 * How a step settled without a record later steps may use, or null if it didn't. Any conflict on a
 * create that names no record is one that made nothing; a deleted one is `targetDeleted`'s.
 */
function settledWithout({
  kind,
  rejected,
  conflict,
  remotePks,
}: SupportedState): RuledOutBy | null {
  if (conflict === 'record_kept_as_found') {
    return 'kept_as_found'
  }
  // A read of what an order or line create made can stop it though its reply named a record.
  const unusable = isKeyedCreate(kind) && conflict !== 'own_record_missing'
  const madeNothing = conflict && makesRecord(kind) && (remotePks.length === 0 || unusable)
  // An order that was never issued can't be received, though the step names the order.
  const notIssued = conflict && kind === 'issue_order'
  return rejected || madeNothing || notIssued ? 'not_made' : null
}

/**
 * Marks each step never sent that needs one which settled without a usable record. Every plan
 * version follows every step here, stock steps included, since what they need is never sent again.
 */
export function withUnmadeNeeds(plan: EffectsPlan, states: SupportedState[]) {
  const steps = everyStep(plan)
  const ruledOut = (['not_made', 'kept_as_found'] as const).map((cause) => {
    const from = states.filter((state) => settledWithout(state) === cause)
    return { cause, keys: withDependants(steps, states, from) }
  })
  return states.map((state) => {
    const by = ruledOut.find(({ keys }) => waiting(state) && keys.has(state.operationKey))
    return by ? { ...state, ruledOutBy: by.cause } : state
  })
}

/** The step whose settling ruled this one out (`ruledOutBy`), or undefined for any other step. */
export function rulingStep(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  { operationKey, ruledOutBy }: Pick<SupportedState, 'operationKey' | 'ruledOutBy'>,
) {
  if (ruledOutBy === null) {
    return undefined
  }
  const steps = everyStep(plan)
  return states.find(
    (state) =>
      settledWithout(state) === ruledOutBy &&
      withDependants(steps, states, [state]).has(operationKey),
  )
}

/** Whether a step never sent will never be, whatever ruled it out. */
export function neverSent(state: Pick<SupportedState, 'targetDeleted' | 'ruledOutBy'>) {
  return state.targetDeleted || state.ruledOutBy !== null
}

/** What ends a lost receive only once a look found that it made nothing (`recoverReceive`). */
const NOT_RECEIVED: ReadonlySet<string | null> = new Set([
  'order_differs',
  'order_status_changed',
  'order_line_differs',
  'order_settings_changed',
  'part_virtual',
])

export const receivedNothing = ({ kind, conflict }: Pick<SupportedState, 'kind' | 'conflict'>) =>
  kind === 'create_stock' && NOT_RECEIVED.has(conflict)

/** An order's create that found its tag on an order, or orders, the batch can't use as they are. */
const foundUnusable = ({ kind, conflict }: Pick<SupportedState, 'kind' | 'conflict'>) =>
  kind === 'create_order' && (conflict === 'order_differs' || conflict === 'order_not_unique')

/**
 * Whether a later run may do what a step was for, since it certainly made nothing and never will:
 * InvenTree refused it, the operator said nothing was made, a lost receive was found to have made
 * nothing, or it was never sent and something settled it or ruled it out. An order found unusable
 * may be this step's own, and the later run finds that one by its tag once it is put right. Each
 * comes from the append-only journal, so it stays true.
 */
export function neverMade(
  state: Pick<
    SupportedState,
    | 'kind'
    | 'certainty'
    | 'rejected'
    | 'conflict'
    | 'createIntentId'
    | 'targetDeleted'
    | 'ruledOutBy'
  >,
) {
  if (state.certainty !== 'none') {
    return false
  }
  const settledUnsent = state.createIntentId === null && (state.conflict || neverSent(state))
  const madeNothing = state.conflict === 'create_not_made' || receivedNothing(state)
  return state.rejected || madeNothing || foundUnusable(state) || Boolean(settledUnsent)
}

/** Whether a step never sent may still be: the rule its offer and its selection share. */
export function resumable(
  state: Pick<
    SupportedState,
    'certainty' | 'conflict' | 'dependencyUnconfirmed' | 'targetDeleted' | 'ruledOutBy' | 'rejected'
  >,
) {
  return (
    state.certainty === 'none' &&
    !state.conflict &&
    !state.rejected &&
    !state.dependencyUnconfirmed &&
    !neverSent(state)
  )
}

/**
 * The steps of this run an effect can't go without: the manufacturer part a new supplier part is
 * of, or a datasheet goes on, and the datasheet a whole document goes beside.
 */
function neededSteps(effect: EffectOperation, states: readonly SupportedState[]) {
  const needed = states.filter((item) => effect.dependencies.includes(item.operationKey))
  if (effect.kind === 'manufacturer_datasheet') {
    return needed
  }
  return effect.kind === 'add_supplier_part'
    ? needed.filter((item) => item.kind === 'add_manufacturer_part')
    : []
}

/**
 * Whether a step of the plan's order, or stock on it, can't be sent yet. Stock goes on it only once
 * every line has settled: InvenTree can complete an order when all it has is received.
 */
function waitsForOrder(
  plan: EffectsPlan,
  { kind, operationKey }: SupportedState,
  states: readonly SupportedState[],
) {
  const stateOf = (key: string) => states.find((item) => item.operationKey === key)

  const usable = (key: string) => recordUsable(stateOf(key))

  if (kind === 'create_stock') {
    const needs = orderNeeds(plan, { operationKey })
    return needs.length > 0 && !(needs.every(usable) && linesSettled(states))
  }
  if (!isOrderStepKind(kind)) {
    return false
  }
  const step = plan.effects.find((item) => item.operationKey === operationKey)!
  switch (kind) {
    case 'issue_order': {
      const made = orderCreateKey(plan)
      return (made !== null && !usable(made)) || !linesSettled(states)
    }
    case 'complete_order':
      return !step.dependencies.every((key) => dependencyAttributed(stateOf(key)))
    case 'create_order':
    case 'order_note':
    case 'create_order_line':
      return !step.dependencies.every(usable)
  }
}

const linesSettled = (states: readonly SupportedState[]) =>
  states.every(
    (state) =>
      state.kind !== 'create_order_line' ||
      (state.certainty !== 'unknown' && (!waiting(state) || neverSent(state))),
  )

/**
 * A link needs its line's create, tags, notes and stock attachments their line's create and link,
 * and a `/5` effect every catalogue create it names and every step `neededSteps` gives. Until
 * `dependencyMet` holds for each, the step is never sent, so resuming it would do nothing, and nor
 * would resuming what waits for it in a `/5` plan. Before `/5`, a step whose Part isn't made yet is
 * still offered beside the Part.
 */
export function withUnconfirmedDependencies(plan: EffectsPlan, states: SupportedState[]) {
  const held = states.filter((state) => {
    if (!neverSent(state) && waitsForOrder(plan, state, states)) {
      return true
    }
    const effect = plan.effects.find((item) => item.operationKey === state.operationKey)
    // A step already ruled out waits for nothing.
    if (!effect || neverSent(state) || isOrderStepKind(state.kind)) {
      return false
    }
    const needs = isStockStepKind(state.kind)
      ? effect.dependencies
      : [
          ...neededCatalogueCreates(plan, effect),
          ...neededSteps(effect, states).map(({ operationKey }) => operationKey),
        ]
    return needs.some(
      (key) =>
        !dependencyMet(
          state.kind,
          states.find((item) => item.operationKey === key),
        ),
    )
  })
  const keys = new Set([
    ...held.map((state) => state.operationKey),
    ...(plan.catalogue ? withDependants(followedSteps(plan), states, held.filter(waiting)) : []),
  ])
  return states.map((state) =>
    keys.has(state.operationKey) ? { ...state, dependencyUnconfirmed: true } : state,
  )
}

/**
 * Whether a stock step of this kind may be sent on this dependency. Apply's gates, `stepRecovery`
 * and `dependencyUnconfirmed` all ask it, so an offered resume or resend always sends. A link or
 * tags step reads what its item holds now, so it needs only attributed records; a note or stock
 * attachment also needs them still usable (`recordUsable`).
 */
export function dependencyMet(kind: string, dependency: CreatedRecord | undefined) {
  if (kind === 'link_stock_barcode' || kind === 'stock_tags') {
    return dependencyAttributed(dependency)
  }
  return recordUsable(dependency)
}

type CreatedRecord = Pick<
  SupportedState,
  'certainty' | 'remotePks' | 'verification' | 'recordDeleted'
>

/**
 * Whether later work may use the record a create made: confirmed with one PK, not proven deleted,
 * and not inspected as missing, changed or unreadable. A stock create doesn't ask this of its new
 * Part: it reads the Part again before it sends (`effects-preconditions.service.ts`), and stops if
 * the Part is gone or no longer has its approved name, category and tags.
 *
 * TODO(#1651): a record its own run found deleted stays unusable once it is restored.
 */
export function recordUsable(create: CreatedRecord | undefined): create is CreatedRecord {
  const inspectedBad =
    create?.verification === 'missing_or_changed' || create?.verification === 'unavailable'
  return dependencyAttributed(create) && !inspectedBad && !create?.recordDeleted
}

/** Confirmed as one record, whatever an inspection found since. */
function dependencyAttributed(
  dependency: Pick<SupportedState, 'certainty' | 'remotePks'> | undefined,
) {
  return dependency?.certainty === 'confirmed' && dependency.remotePks.length === 1
}
