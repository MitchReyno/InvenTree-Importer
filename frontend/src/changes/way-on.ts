import type {
  CaptureSnapshotDto,
  ManualRunDto,
  RoundRefDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { partNeverMade, ruledOut, stockNeverAdded } from './catalogue-results'
import { beforeAgain, canGoInByHand, onceNeeded, type Advice, type StepKind } from './round-words'

type Effect = SupportedEffectResultDto

/** How something no later round can send can be entered in InvenTree instead, by what it was for. */
const BY_HAND = {
  part: 'Add it to the Part in InvenTree instead.',
  change: 'Change it on the Part in InvenTree instead.',
  item: 'Set it on the stock item in InvenTree instead.',
  itemFile: 'Add it to the stock item in InvenTree instead.',
  makerFile: 'Add it to the manufacturer part in InvenTree instead.',
} as const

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
  stock_attachment: 'itemFile',
  link_stock_barcode: 'item',
  stock_tags: 'item',
}

/** Whether InvenTree has the record a step was to be written to, as far as its round says. */
function hasTarget(effect: Effect, effects: readonly Effect[]) {
  const target = WRITTEN_TO[effect.kind]
  if (effect.target_deleted) {
    return false
  }
  if (target === 'item' || target === 'itemFile') {
    return effect.stock_item !== undefined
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
  /** The later round that took it up, which its text names. */
  round?: RoundRefDto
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
      neverMade(effect) &&
      canGoInByHand(effect) &&
      hasTarget(effect, effects)
    return byHand ? { text: BY_HAND[target] } : null
  }
  const beside = effects.find(
    (step) =>
      step.conflict === 'datasheet_present' && effect.dependencies.includes(step.operation_key),
  )
  if (beside) {
    return beforeAgain(beside)
  }
  const held =
    effect.not_sent_because === 'not_made' ||
    partNeverMade(effect, effects) ||
    stockNeverAdded(effect, effects)
  return held || effect.not_sent_because ? onceNeeded(!held) : beforeAgain(effect)
}

type Lots = Pick<CaptureSnapshotDto, 'archived' | 'lots'>

/** The round's lots a step is for: its own, its Part's, or for a shared record any of them. */
function lotsOf(effect: Effect, { operations }: Pick<ManualRunDto, 'operations'>, batch: Lots) {
  const inRound = batch.lots.filter((lot) => operations.some((line) => line.lot_id === lot.id))
  const { part_subject_id: subject } = effect
  const own = inRound.filter((lot) => lot.id === subject || lot.part_subject_id === subject)
  return own.length ? own : inRound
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
  if (!effect.may_prepare_again || way?.round) {
    return way
  }
  if (batch.archived) {
    return null
  }
  const lots = lotsOf(effect, run, batch)
  const open = lots.filter((lot) => !lot.retired && !claimed.has(lot.id))
  if (!open.length || open.some((lot) => !lot.excluded)) {
    return way
  }
  return { text: leftOutText(lots.length, open.length) }
}

/** What a step says when each lot that could still send it is excluded: `open` of its `all` lots. */
function leftOutText(all: number, open: number) {
  if (all === 1) {
    return 'Its lot is excluded, so it isn’t sent unless you include the lot again.'
  }
  if (all === open) {
    return 'Every lot it was for is excluded, so it isn’t sent unless you include one again.'
  }
  return open === 1
    ? 'The only lot that could still send it is excluded, so it isn’t sent unless you include that lot again.'
    : 'Every lot that could still send it is excluded, so it isn’t sent unless you include one again.'
}

/** The browser's reading of `neverMade` (`intake-server/src/execution/effects/state-rules.ts`). */
const neverMade = (effect: Effect) =>
  effect.certainty === 'none' &&
  Boolean(effect.rejected || effect.conflict || ruledOut(effect)) &&
  effect.conflict !== 'record_kept_as_found'

const goesAgain = ({ may_prepare_again: again, prepared_again: later }: Effect) =>
  Boolean(again || later)

export const NEVER_AGAIN = ' It isn’t sent again.'

/** What a stopped step's own words end with: nothing where a later round can send it, or has. */
export function sentAgain(effect: Effect, roundOver: boolean) {
  if (goesAgain(effect)) {
    return ''
  }
  // Only once the round is over is it known that no lot is freed.
  return roundOver ? NEVER_AGAIN : ' This round doesn’t send it again.'
}

/** How the words of a step that was never sent begin. */
export const neverSentLead = (effect: Effect, roundOver: boolean) =>
  roundOver && !goesAgain(effect) ? 'Not sent, and never will be' : 'Not sent by this round'
