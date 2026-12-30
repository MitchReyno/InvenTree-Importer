import { shownSku, type LotRoundDto, type SupportedEffectResultDto } from '@invimport/contracts'
import { PROMISES, type Place } from './promises'

export type StepKind = SupportedEffectResultDto['kind']
type Conflict = NonNullable<SupportedEffectResultDto['conflict']>

/** Why a step made nothing, in the facts a lot's or a change's last round gives. */
export type StepReason = Pick<
  LotRoundDto,
  | 'rejected'
  | 'refused_fields'
  | 'conflict'
  | 'target_deleted'
  | 'ruled_out_by'
  | 'key_owner'
  | 'existing_record'
>

/** What to do before preparing again, naming a page only when it is where to do it. */
export interface Advice {
  text: string
  place?: Place
  /** The same on that page itself, which it doesn't name. */
  here?: string
}

interface KindWords {
  /** What another step says when this one ruled it out. */
  unmade: string
  /** The page that sets what it writes; null when no page does. `placeOf` tells a stock item's. */
  place: Place | null
}

/** A row for every kind, so a new one doesn't compile without its words. */
export type KindTable = Record<StepKind, KindWords>

export const KINDS: KindTable = {
  create_stock: { unmade: 'its stock item wasn’t added', place: 'Records' },
  create_part: { unmade: 'its Part wasn’t made', place: 'Records' },
  parameter: { unmade: 'its Part’s value wasn’t added', place: 'Records' },
  manufacturer: { unmade: 'its manufacturer part wasn’t made', place: 'Records' },
  supplier: { unmade: 'its supplier part wasn’t made', place: 'Records' },
  part_attachment: { unmade: 'its Part’s file wasn’t attached', place: 'Lots' },
  // A new location or supplier is a draft of the batch's settings, which Capture holds.
  create_location: { unmade: 'its location wasn’t made', place: 'Capture' },
  create_company: { unmade: 'its supplier wasn’t made', place: 'Capture' },
  create_category: { unmade: 'its category wasn’t made', place: 'Records' },
  create_template: { unmade: 'its parameter wasn’t made', place: 'Records' },
  create_category_link: {
    unmade: 'its parameter wasn’t added to the category',
    place: 'Records',
  },
  create_manufacturer: { unmade: 'its manufacturer wasn’t made', place: 'Records' },
  part_image: { unmade: 'its Part’s image wasn’t set', place: 'Processing › Images' },
  datasheet_fill: { unmade: 'its Part’s datasheet wasn’t attached', place: 'Lots' },
  parameter_fill: { unmade: 'its Part’s value wasn’t filled', place: 'Records' },
  parameter_change: { unmade: 'its Part’s value wasn’t changed', place: 'Records' },
  add_manufacturer_part: { unmade: 'its manufacturer part wasn’t added', place: 'Records' },
  add_supplier_part: { unmade: 'its supplier part wasn’t added', place: 'Records' },
  manufacturer_datasheet: {
    unmade: 'the datasheet it goes beside wasn’t attached',
    place: 'Lots',
  },
  link_stock_barcode: { unmade: 'its intake barcode wasn’t linked', place: null },
  stock_tags: { unmade: 'its tags weren’t set', place: 'Records' },
  stock_note: { unmade: 'its notes weren’t added', place: 'Records' },
  stock_attachment: { unmade: 'its photo wasn’t attached', place: null },
  // The order is asked for in the batch's settings, which Capture holds.
  create_order: { unmade: 'its purchase order wasn’t made', place: 'Capture' },
  order_note: { unmade: 'the order’s notes weren’t added', place: 'Capture' },
  create_order_line: { unmade: 'its order line wasn’t added', place: 'Records' },
  issue_order: { unmade: 'its purchase order wasn’t placed', place: null },
  complete_order: { unmade: 'its purchase order wasn’t completed', place: null },
}

/** A step of a kind, and why it made nothing. */
type Stopped = StepReason & { kind: StepKind }

interface ReasonWords {
  why: (step: Stopped) => string
  /** What to do before preparing again; null for a reason after which nothing can be. */
  first: ((step: Stopped) => Advice) | null
  /**
   * Preparing doesn't find what stopped it, so a new round stops here again unless `first` is done.
   * Every page that says a lot can be prepared again says so.
   */
  stopsAgain: boolean
  /** What was to be written can be entered in InvenTree instead. */
  byHand: boolean
}

/** The page that sets each field of a stock item; the rest of it is in Records. */
const STOCK_FIELDS_IN_LOTS: ReadonlySet<string> = new Set(['part', 'quantity', 'location'])

/** Where the record a step is written to is chosen, when that isn't its own page. */
const PLACE_OF_TARGET: Partial<Record<StepKind, Place>> = {
  create_stock: 'Lots',
  part_image: 'Lots',
  manufacturer_datasheet: 'Records',
}

/**
 * Kinds that name another record besides a Part, and what a step that needs one calls it. Clearing
 * it in Records helps when that other is what was deleted: its round doesn't say which it was.
 */
const BESIDE_PART: Partial<Record<StepKind, string>> = {
  parameter_fill: 'its value',
  parameter_change: 'its value',
  add_manufacturer_part: 'its manufacturer part',
  add_supplier_part: 'its supplier part',
}

function withoutPart(kind: StepKind, needed: boolean) {
  if (kind === 'manufacturer_datasheet') {
    return 'check its manufacturer part'
  }
  const name = BESIDE_PART[kind]
  return name && `clear ${needed ? name : 'this'}`
}

/** Kinds set for their Part alone, which another Part doesn't take over. */
const SET_FOR_PART: ReadonlySet<StepKind> = new Set(['datasheet_fill', 'part_attachment'])

/** What to do about a step a deleted record stopped; `needed` when another step says it. */
function afterDeletion(step: Stopped, needed = false): Advice {
  const otherwise = withoutPart(step.kind, needed)
  if (otherwise) {
    return advice((place) => PROMISES.deleted_replaced(otherwise, place), step)
  }
  return advice(
    SET_FOR_PART.has(step.kind) ? PROMISES.part_replaced : PROMISES.another_chosen,
    step,
  )
}

/** The page with the control for what stopped a step. */
export function placeOf({
  kind,
  refused_fields: fields = [],
  target_deleted: deleted,
}: Stopped): Place | null {
  if (deleted && kind in PLACE_OF_TARGET) {
    return PLACE_OF_TARGET[kind]!
  }
  if (kind !== 'create_stock') {
    return KINDS[kind].place
  }
  const inLots = fields.length > 0 && fields.every((field) => STOCK_FIELDS_IN_LOTS.has(field))
  return inLots ? 'Lots' : 'Records'
}

const advice = (
  say: (place?: Place) => string,
  step: Stopped,
  place: Place | null = placeOf(step),
): Advice => (place ? { text: say(place), place, here: say() } : { text: say() })

/** Something the step was to fill or add was there already. */
const present = (why: ReasonWords['why']): ReasonWords => ({
  why,
  first: (step) => advice(PROMISES.cleared, step),
  stopsAgain: false,
  byHand: false,
})

/** What became of a record that was made, or of one it was on, which no later round makes again. */
const over = (why: string): ReasonWords => ({
  why: () => why,
  first: null,
  stopsAgain: false,
  byHand: false,
})

const SUPPLIER_KINDS: ReadonlySet<StepKind> = new Set(['supplier', 'add_supplier_part'])

function companyPartPresent({ kind, existing_record: found }: Stopped) {
  const number = found?.value && SUPPLIER_KINDS.has(kind) ? shownSku(found.value) : found?.value
  return `the Part already had ${number || 'one'} from this company`
}

function valueThen({ existing_record: found }: Stopped) {
  if (found?.value === '') {
    return 'InvenTree had no value by then'
  }
  return found?.value ? `InvenTree had ${found.value} by then` : 'the value had changed by then'
}

/** A row for every reason, so a new one doesn't compile without its words. */
export type ReasonTable = Record<Conflict, ReasonWords>

/** What stopped a step of an order, which preparing reads again and says what to do about. */
const ofOrder = (why: ReasonWords['why']): ReasonWords => ({
  why,
  first: () => ({ text: PROMISES.checked_again() }),
  stopsAgain: false,
  byHand: false,
})

export const REASONS: ReasonTable = {
  image_present: {
    why: () => 'the Part already had an image',
    first: () => ({ text: PROMISES.image_left() }),
    stopsAgain: false,
    byHand: false,
  },
  datasheet_present: {
    why: ({ kind }) =>
      kind === 'manufacturer_datasheet'
        ? 'the manufacturer part already had a datasheet'
        : 'the Part already had a datasheet',
    // A later round leaves a manufacturer part's own datasheet alone (`manufacturerDatasheetScope`).
    first: (step) =>
      step.kind === 'manufacturer_datasheet'
        ? { text: PROMISES.other_gone() }
        : advice(PROMISES.pdf_cleared_if_there, step),
    stopsAgain: false,
    byHand: false,
  },
  parameter_present: present(() => 'the Part already had a value'),
  parameter_filled: present(() => 'the Part already had a value'),
  manufacturer_part_present: present(companyPartPresent),
  supplier_part_present: present(companyPartPresent),
  parameter_missing: {
    why: () => 'the parameter was gone from InvenTree',
    // A fill whose empty row is gone is given a new one; a change has nothing left to replace.
    first: (step) =>
      step.kind === 'parameter_change'
        ? advice(PROMISES.cleared, step)
        : { text: PROMISES.checked_again() },
    stopsAgain: false,
    byHand: true,
  },
  existing_value_changed: {
    why: valueThen,
    // Records confirms a value only over one it can replace.
    first: (step) =>
      step.existing_record?.value?.trim() === ''
        ? advice(PROMISES.cleared, step)
        : advice(PROMISES.confirmed_or_cleared, step),
    stopsAgain: false,
    byHand: true,
  },
  part_locked: {
    why: () => 'the Part was locked',
    first: () => ({ text: PROMISES.part_unlocked() }),
    stopsAgain: false,
    byHand: true,
  },
  part_not_purchaseable: {
    why: () => 'the Part wasn’t purchaseable',
    first: () => ({ text: PROMISES.part_purchaseable() }),
    stopsAgain: false,
    byHand: true,
  },
  parameter_value_refused: {
    why: () => 'InvenTree wouldn’t keep this value as it is',
    first: (step) => advice(PROMISES.corrected, step),
    stopsAgain: false,
    byHand: true,
  },
  company_role_missing: {
    why: ({ kind }) =>
      `the company was no longer a ${SUPPLIER_KINDS.has(kind) ? 'supplier' : 'manufacturer'}`,
    first: (step) => advice(PROMISES.another_chosen, step),
    stopsAgain: false,
    byHand: true,
  },
  create_not_made: {
    why: () => 'you said nothing was made',
    first: () => ({ text: PROMISES.said_not_made() }),
    stopsAgain: false,
    byHand: true,
  },
  attribution_key_taken: {
    why: ({ key_owner: owner }) =>
      `${owner ? `stock item #${owner}` : 'another stock item'} already has its intake barcode`,
    first: () => ({ text: PROMISES.barcode_freed() }),
    stopsAgain: true,
    byHand: false,
  },
  earlier_stock_found: {
    why: ({ existing_record: item }) =>
      `${item ? `stock item #${item.pk}` : 'an item InvenTree has'} may be this lot’s already`,
    first: () => ({ text: PROMISES.added_as_new() }),
    stopsAgain: true,
    byHand: false,
  },
  order_not_unique: {
    why: () => 'InvenTree had more than one order with this batch’s tag',
    first: () => ({ text: PROMISES.order_one_left() }),
    stopsAgain: true,
    byHand: false,
  },
  order_differs: {
    why: () => 'the order had another supplier, number or date in InvenTree',
    first: (step) => advice(PROMISES.order_put_right, step, 'Capture'),
    stopsAgain: true,
    byHand: false,
  },
  order_status_changed: ofOrder(({ existing_record: order }) =>
    order?.value ? `the order was “${order.value}” by then` : 'the order had moved on by then',
  ),
  order_line_differs: ofOrder(() => 'its line on the order wasn’t as planned'),
  order_line_received: ofOrder(() => 'something was already received on its order line'),
  order_settings_changed: ofOrder(
    () => 'an InvenTree setting would have completed the order early, or converted the price',
  ),
  part_virtual: ofOrder(() => 'InvenTree had made its Part virtual, and receives no stock of one'),
  order_left_as_is: {
    why: () => 'InvenTree didn’t change the order, and you left it as it was',
    first: () => ({ text: PROMISES.checked_again() }),
    stopsAgain: false,
    byHand: true,
  },
  attribution_conflict: over('another stock item has its intake barcode'),
  attribution_key_unlinked: over('its intake barcode was on the item already'),
  link_not_attributed: over('you kept the stock item without its intake barcode'),
  attachment_parent_missing: over('the record it was on was deleted in InvenTree'),
  link_item_missing: over('the stock item was deleted in InvenTree'),
  part_missing: over('the Part was deleted in InvenTree'),
  own_record_missing: over('its record was deleted in InvenTree'),
  tags_conflict: over('the stock item already had tags'),
  record_kept_as_found: over('you kept what InvenTree had'),
}

const FIELDS: Record<string, string> = {
  data: 'value',
  content: 'text',
  parent: 'parent category',
  purchase_price_currency: 'currency',
  template: 'parameter template',
}
const listed = new Intl.ListFormat('en')

/** The fields InvenTree's refusal named, in plain words; empty when it named none. */
export function refusedFields({ refused_fields: fields = [] }: Pick<StepReason, 'refused_fields'>) {
  return listed.format(fields.map((field) => FIELDS[field] ?? field.replaceAll('_', ' ')))
}

/** Kinds InvenTree is asked for by the app's own key, so a refused one isn't there. */
const LOOKED_FOR: ReadonlySet<StepKind> = new Set(['create_order', 'create_order_line'])

/** Whether a refusal that names no field may mean InvenTree has the record. Two stock items can be alike. */
export const mayBeThere = (kind: StepKind) =>
  kind.startsWith('create_') && kind !== 'create_stock' && !LOOKED_FOR.has(kind)

function refusal(step: Stopped) {
  const fields = refusedFields(step)
  if (fields) {
    return `InvenTree refused its ${fields}`
  }
  const there = mayBeThere(step.kind) ? ', and may already have the same record' : ''
  return `InvenTree refused it without naming a field${there}`
}

/** Why a step made nothing, as a clause to go in or start a sentence. */
export function whyNotMade(step: Stopped): string {
  if (step.rejected) {
    return refusal(step)
  }
  if (step.conflict) {
    return REASONS[step.conflict].why(step)
  }
  if (step.ruled_out_by) {
    const { kind, ...reason } = step.ruled_out_by
    const settled = reason.rejected || reason.conflict || reason.target_deleted
    return settled
      ? `${KINDS[kind].unmade}: ${whyNotMade({ ...reason, kind })}`
      : KINDS[kind].unmade
  }
  return step.target_deleted ? 'a record it needs was deleted in InvenTree' : 'it wasn’t sent'
}

/** A clause at the start of a sentence. */
export const sentenceCase = (clause: string) => clause.charAt(0).toUpperCase() + clause.slice(1)

/** What to do before a step that made nothing is prepared again, or null when nothing helps. */
export function beforeAgain(step: Stopped): Advice | null {
  if (step.rejected) {
    return advice(PROMISES.corrected, step)
  }
  if (step.conflict) {
    return REASONS[step.conflict].first?.(step) ?? null
  }
  return step.target_deleted ? afterDeletion(step) : null
}

/**
 * Kinds whose record kept as found may stop the next round, leave nothing to send, or be the value
 * it replaces, which is sent again. Only Records reads which.
 */
const KEPT_CHECKED_AGAIN: ReadonlySet<StepKind> = new Set([
  'parameter_fill',
  'parameter_change',
  'add_manufacturer_part',
  'add_supplier_part',
])

/** What to do about a step whose record was kept as found, before its lot is prepared again. */
export function afterKeeping({ kind }: Pick<Stopped, 'kind'>): Advice | null {
  // Preparing stops on an upload that InvenTree doesn't have as it was sent.
  if (kind === 'datasheet_fill') {
    return advice(PROMISES.pdf_cleared, { kind })
  }
  if (kind === 'create_order') {
    return advice(PROMISES.order_started, { kind })
  }
  return KEPT_CHECKED_AGAIN.has(kind) ? advice(PROMISES.checked_again, { kind }) : null
}

/** An order no round adds to again: one kept though it differs, and one deleted. */
const ORDER_OVER: ReadonlySet<Conflict | undefined> = new Set([
  'record_kept_as_found',
  'own_record_missing',
] as const)

/**
 * The way on for a step that waits on another its round didn't make: `needed`, when that was kept as
 * it was found, lost a record it needs, or stops the next round too.
 */
export function onceNeeded(needed?: Stopped): Advice {
  if (needed?.kind === 'create_order' && ORDER_OVER.has(needed.conflict)) {
    return advice(PROMISES.order_started, needed)
  }
  if (needed?.conflict === 'record_kept_as_found') {
    // A lot's Part is chosen in Lots, where the Part itself is edited in Records.
    const place = needed.kind === 'create_part' ? 'Lots' : placeOf(needed)
    return advice(PROMISES.needed_decided, needed, place)
  }
  if (needed?.target_deleted) {
    return afterDeletion(needed, true)
  }
  const stopped = needed && stopsAgain(needed) ? whyNotMade(needed) : undefined
  return { text: PROMISES.needed_made(stopped) }
}

const FOUND_THERE: ReadonlySet<Conflict | undefined> = new Set([
  'parameter_present',
  'parameter_filled',
  'manufacturer_part_present',
  'supplier_part_present',
  'datasheet_present',
  'image_present',
] as const)

/** Whether InvenTree has something where a step was to write, to change there rather than add. */
export const isThere = ({ kind, conflict }: Pick<Stopped, 'kind' | 'conflict'>) =>
  kind === 'parameter_change' ? conflict !== 'parameter_missing' : FOUND_THERE.has(conflict)

/** Whether what a stopped step was to write can be entered in InvenTree instead. */
export const canGoInByHand = ({ conflict }: StepReason) => !conflict || REASONS[conflict].byHand

const SEE_ROUND = 'That round shows what can settle it.'

/**
 * What a lot's last round did with it, and what can be done now. `closed` leaves that out for a lot
 * that can't be prepared as it is, such as an excluded one.
 */
export function lotRoundText(round: LotRoundDto, { closed = false } = {}): string {
  const name = `Round ${round.round_number}`
  const later = `round ${round.round_number}`
  const item = round.stock_item ? `stock item #${round.stock_item}` : 'what InvenTree had'
  switch (round.outcome) {
    case 'made':
      return `${name} added this lot to InvenTree${round.stock_item ? ` as ${item}` : ''}.`
    case 'gone':
      if (mayBeAdded(round)) {
        const why = whyNotMade(stockStep(round))
        return `${name} sent this lot and got no answer, and then ${why}. Its stock may be in InvenTree already. ${PROMISES.never_again('added')}`
      }
      return `${name} sent this lot to InvenTree, and its stock item has been deleted there since. ${PROMISES.never_again('added')}`
    case 'kept':
      return `You kept ${item} for this lot in ${later}.`
    case 'unknown':
      return `It isn’t known yet whether ${later} added this lot. ${SEE_ROUND}`
    case 'waiting':
      return `${name} has this lot and can still add it.`
    case 'not_made':
      return notMadeText(name, round, closed)
  }
}

/** What stops a lot whose receipt was lost, without saying whether it landed. */
const MAY_BE_ADDED: ReadonlySet<Conflict> = new Set([
  'order_line_received',
  'attribution_key_taken',
])

/** Whether InvenTree may have a lot's stock, though nothing can tell it from another's. */
export const mayBeAdded = ({ outcome, conflict }: Pick<LotRoundDto, 'outcome' | 'conflict'>) =>
  outcome === 'gone' && conflict !== undefined && MAY_BE_ADDED.has(conflict)

const stockStep = (round: LotRoundDto) => ({ ...round, kind: 'create_stock' as const })

/** The step that stopped a lot: its own, or the one that ruled it out. */
export const stoppedBy = (round: LotRoundDto): Stopped => round.ruled_out_by ?? stockStep(round)

/** Whether the next round stops here again unless its reason's `first` is done. */
export const stopsAgain = ({ conflict }: Pick<StepReason, 'conflict'>) =>
  Boolean(conflict && REASONS[conflict].stopsAgain)

/** What to do about a lot no round has now; null for one that a round has, or may give back. */
export function lotAdvice(round: LotRoundDto): Advice | null {
  if (round.live || round.outcome !== 'not_made') {
    return null
  }
  const step = stoppedBy(round)
  if (step.conflict === 'record_kept_as_found') {
    return onceNeeded(step)
  }
  const first = beforeAgain(step)
  return first && (first.place || stopsAgain(step)) ? first : { text: PROMISES.correct_if_needed() }
}

function notMadeText(name: string, round: LotRoundDto, closed: boolean) {
  if (round.live) {
    const waits = `${name} didn’t add this lot, but isn’t finished.`
    return closed ? waits : `${waits} ${PROMISES.round_finished()}`
  }
  const why = `${name} didn’t add this lot: ${whyNotMade(stockStep(round))}.`
  return closed ? why : `${why} ${lotAdvice(round)?.text}`
}

/** Why a round didn't add a lot that is ready to be prepared again; `closed` as in `lotRoundText`. */
export function notAddedReason(round: LotRoundDto, { closed = false } = {}) {
  const step = stoppedBy(round)
  // The lot may be corrected already, so only what the next round would stop at again is said.
  const next = !closed && stopsAgain(step) && beforeAgain(step)?.text
  return `${sentenceCase(whyNotMade(stockStep(round)))}.${next ? ` ${next}` : ''}`
}
