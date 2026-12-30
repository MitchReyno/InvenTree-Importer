import type {
  CaptureSnapshotDto,
  ManualRunDto,
  RoundRefDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { partNeverMade, ruledOut, stockNeverAdded } from './catalogue-results'
import { PROMISES, neverSent } from './promises'
import {
  afterKeeping,
  beforeAgain,
  canGoInByHand,
  isThere,
  onceNeeded,
  stopsAgain,
  type Advice,
  type StepKind,
} from './round-words'

type Effect = SupportedEffectResultDto

/** How something no later round can send can be entered in InvenTree instead, by what it was for. */
const BY_HAND = {
  part: 'Add it to the Part in InvenTree instead.',
  change: 'Change it on the Part in InvenTree instead.',
  item: 'Set it on the stock item in InvenTree instead.',
  itemRecord: 'Add it to the stock item in InvenTree instead.',
  makerFile: 'Add it to the manufacturer part in InvenTree instead.',
  orderRecord: 'Add it to the purchase order in InvenTree instead.',
  order: 'Complete the order in InvenTree instead.',
} as const

/** The kind of record in InvenTree that a step done by hand is done on. */
export type ByHand = 'part' | 'stock' | 'maker' | 'order'

const DONE_ON: Record<keyof typeof BY_HAND, ByHand> = {
  part: 'part',
  change: 'part',
  item: 'stock',
  itemRecord: 'stock',
  makerFile: 'maker',
  orderRecord: 'order',
  order: 'order',
}

/** Kinds confirmed in Records for a lot, where clearing one says nothing is left to do about it. */
const CONFIRMED_IN_RECORDS: ReadonlySet<StepKind> = new Set([
  'parameter_fill',
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
])

const clearedInRecords = ({ kind }: Pick<Effect, 'kind'>) => CONFIRMED_IN_RECORDS.has(kind)

const ORDER_STEPS: ReadonlySet<StepKind> = new Set([
  'create_order',
  'order_note',
  'create_order_line',
  'issue_order',
  'complete_order',
])

/** Whether a step makes, or changes, its round's purchase order. */
export const isOrderStep = ({ kind }: Pick<Effect, 'kind'>) => ORDER_STEPS.has(kind)

/** Null for a record of its own. */
const WRITTEN_TO: Record<StepKind, keyof typeof BY_HAND | null> = {
  create_category: null,
  create_template: null,
  create_category_link: null,
  create_manufacturer: null,
  create_location: null,
  create_company: null,
  create_part: null,
  create_stock: null,
  parameter: 'part',
  parameter_fill: 'part',
  manufacturer: 'part',
  supplier: 'part',
  parameter_change: 'change',
  add_manufacturer_part: 'part',
  add_supplier_part: 'part',
  part_attachment: 'part',
  datasheet_fill: 'part',
  part_image: 'part',
  manufacturer_datasheet: 'makerFile',
  stock_attachment: 'itemRecord',
  link_stock_barcode: 'item',
  stock_tags: 'item',
  stock_note: 'itemRecord',
  create_order: null,
  order_note: 'orderRecord',
  create_order_line: null,
  issue_order: null,
  complete_order: 'order',
}

/** Whether InvenTree has the record a step was to be written to, as far as its round says. */
function hasTarget(effect: Effect, effects: readonly Effect[]) {
  const target = WRITTEN_TO[effect.kind]
  if (effect.target_deleted) {
    return false
  }
  if (target === 'item' || target === 'itemRecord') {
    return effect.stock_item !== undefined
  }
  if (target === 'order' || target === 'orderRecord') {
    return effects.every(
      ({ kind, certainty }) => kind !== 'create_order' || certainty === 'confirmed',
    )
  }
  const makers: ReadonlySet<StepKind> = new Set(['manufacturer', 'add_manufacturer_part'])
  const needed = effects.filter(({ kind, part_subject_id: part, operation_key: key }) =>
    target === 'makerFile'
      ? makers.has(kind) && effect.dependencies.includes(key)
      : kind === 'create_part' && part === effect.part_subject_id,
  )
  return needed.every(({ certainty }) => certainty === 'confirmed')
}

/** The one way on for a step its round never made. */
export type WayOn = Advice & {
  /** The record it is to be done on by hand, when no round can send it. */
  byHand?: ByHand
  /** It is to be cleared in Records once done, which its text says. */
  clear?: true
  /** The later round that took it up, which its text names. */
  round?: RoundRefDto
  /** The step whose page its place is, when that isn't the step itself. */
  at?: Effect
  /** The lot its place is for, when that isn't one the step can be sent for now. */
  lot?: { id: string; label: string }
}

const keptAsFound = ({ conflict }: Effect) => conflict === 'record_kept_as_found'

/** The record a step needs, through however many others, that was kept as it was found. */
function keptBefore(effect: Effect, effects: readonly Effect[]): Effect | undefined {
  const needed = effects.filter((step) => effect.dependencies.includes(step.operation_key))
  return (
    needed.find(keptAsFound) ??
    needed.map((step) => keptBefore(step, effects)).find((step) => step !== undefined)
  )
}

/**
 * What can be done about a step that made nothing: the later round it was prepared in, how to
 * prepare it again, or where to enter it by hand. Null when nothing can, or its round isn't over
 * and may yet free the lot.
 */
export function wayOn(
  effect: Effect,
  effects: readonly Effect[],
  roundOver: boolean,
): WayOn | null {
  if (effect.prepared_again) {
    const { round_number: number } = effect.prepared_again
    return { text: `Prepared again in round ${number}.`, round: effect.prepared_again }
  }
  if (!effect.may_prepare_again) {
    const target = WRITTEN_TO[effect.kind]
    const byHand =
      target &&
      roundOver &&
      !effect.needs_nobody &&
      neverMade(effect) &&
      canGoInByHand(effect) &&
      hasTarget(effect, effects)
    const written = target === 'change' && !isThere(effect) ? 'part' : target
    if (!byHand || !written) {
      return null
    }
    return { text: BY_HAND[written], byHand: DONE_ON[written] }
  }
  const beside = effects.find(
    (step) =>
      step.conflict === 'datasheet_present' && effect.dependencies.includes(step.operation_key),
  )
  if (beside) {
    return beforeAgain(beside)
  }
  const deleted =
    effect.deleted_need && effects.find((step) => step.operation_key === effect.deleted_need)
  if (deleted) {
    return { ...onceNeeded(deleted), at: deleted }
  }
  // A stock line's step doesn't list the records it waits for.
  const kept =
    effect.not_sent_because === 'kept_as_found' &&
    (keptBefore(effect, effects) ??
      effects.find((step) => keptAsFound(step) && step.kind.startsWith('create_')))
  if (kept) {
    return { ...onceNeeded(kept), at: kept }
  }
  const held =
    effect.not_sent_because === 'not_made' ||
    partNeverMade(effect, effects) ||
    stockNeverAdded(effect, effects)
  if (!held && !effect.not_sent_because) {
    return beforeAgain(effect)
  }
  return onceNeeded(
    effects.find((step) => stopsAgain(step) && effect.dependencies.includes(step.operation_key)),
  )
}

type Lots = Pick<CaptureSnapshotDto, 'archived' | 'lots'>

/**
 * The round's lots a step is for: those that confirm a change to their Part, else its own, its
 * Part's, or for a shared record any of them.
 */
export function lotsOf(
  effect: Effect,
  { operations }: Pick<ManualRunDto, 'operations'>,
  batch: Lots,
) {
  const inRound = batch.lots.filter((lot) => operations.some((line) => line.lot_id === lot.id))
  const { part_subject_id: subject, wanted_by: wanted } = effect
  if (wanted) {
    return inRound.filter((lot) => wanted.includes(lot.id))
  }
  const own = inRound.filter((lot) => lot.id === subject || lot.part_subject_id === subject)
  return own.length ? own : inRound
}

/** The step's lots that no round added or still has, those the operator left out last. */
export function openLots(
  effect: Effect,
  run: Pick<ManualRunDto, 'operations'>,
  batch: Lots,
  claimed: ReadonlySet<string>,
) {
  return lotsOf(effect, run, batch)
    .filter((lot) => !lot.retired && !claimed.has(lot.id))
    .sort((first, second) => Number(Boolean(first.excluded)) - Number(Boolean(second.excluded)))
}

/**
 * `wayOn` for the batch as it is now. The server's fact counts a lot the operator left out, and an
 * archived batch, though neither can be prepared. `claimed` are the lots a round added or still has.
 */
export function wayOnNow(
  effect: Effect,
  run: Pick<ManualRunDto, 'operations' | 'supported_effects'>,
  batch: Lots,
  claimed: ReadonlySet<string>,
  roundOver: boolean,
): WayOn | null {
  const way = wayOn(effect, run.supported_effects ?? [], roundOver)
  if (way?.round) {
    return way
  }
  if (batch.archived) {
    return null
  }
  const open = openLots(effect, run, batch, claimed)
  if (keptAsFound(effect)) {
    return open.some((lot) => !lot.excluded) ? afterKeeping(effect) : null
  }
  const lots = lotsOf(effect, run, batch)
  if (!effect.may_prepare_again) {
    // A lot split or merged since has no page to clear it on.
    const clear = way?.byHand && clearedInRecords(effect) && lots.some((lot) => !lot.retired)
    return clear ? { ...way, text: `${way.text} Then clear it in Records.`, clear } : way
  }
  if (!open.length || open.some((lot) => !lot.excluded)) {
    // The lot can go in a round, but what this step was for was cleared.
    return effect.needs_nobody ? null : way
  }
  const [{ id, label }] = open
  return { text: leftOutText(lots.length, open.length), place: 'Lots', lot: { id, label } }
}

/** What a step says when each lot that could still send it is excluded: `open` of its `all` lots. */
function leftOutText(all: number, open: number) {
  if (all === 1) {
    return PROMISES.lot_included('Its lot is excluded', 'the lot again')
  }
  if (all === open) {
    return PROMISES.lot_included('Every lot it was for is excluded', 'one again')
  }
  return open === 1
    ? PROMISES.lot_included('The only lot that could still send it is excluded', 'that lot again')
    : PROMISES.lot_included('Every lot that could still send it is excluded', 'one again')
}

/** The browser's reading of `neverMade` (`intake-server/src/execution/effects/state-rules.ts`). */
const neverMade = (effect: Effect) =>
  effect.certainty === 'none' &&
  Boolean(effect.rejected || effect.conflict || ruledOut(effect)) &&
  !keptAsFound(effect)

const goesAgain = ({ may_prepare_again: again, prepared_again: later }: Effect) =>
  Boolean(again || later)

export const NEVER_AGAIN = ` ${PROMISES.never_again()}`
const NOT_THIS_ROUND = ' This round doesn’t send it again.'

/** Kinds no claim holds: a later round of the lot sends one again once InvenTree lacks it. */
const UNCLAIMED: ReadonlySet<StepKind> = new Set([
  'parameter_fill',
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
  'manufacturer_datasheet',
  'part_image',
])

/** What a step says of itself once what it wrote was deleted. */
export const goneEnding = ({ kind }: Pick<Effect, 'kind'>) =>
  UNCLAIMED.has(kind) ? NOT_THIS_ROUND : NEVER_AGAIN

/** What a stopped step's own words end with: nothing where a later round can send it, or has. */
export function sentAgain(effect: Effect, roundOver: boolean) {
  if (goesAgain(effect)) {
    return ''
  }
  // Only once the round is over is it known that no lot is freed.
  return roundOver ? NEVER_AGAIN : NOT_THIS_ROUND
}

/** How the words of a step that was never sent begin. */
export const neverSentLead = (effect: Effect, roundOver: boolean) =>
  neverSent(roundOver && !goesAgain(effect))
