import type { LotRoundDto, SupportedEffectResultDto } from '@invimport/contracts'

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

/** Where what a step writes is set, so where it can be changed. */
export type Place = 'Review' | 'Capture'

/** What to do before preparing again, naming a page only when it is where to do it. */
export interface Advice {
  text: string
  place?: Place
}

interface KindWords {
  /** What another step says when this one ruled it out. */
  unmade: string
  place: Place
}

/** A row for every kind, so a new one doesn't compile without its words. */
export type KindTable = Record<StepKind, KindWords>

export const KINDS: KindTable = {
  create_stock: { unmade: 'its stock item wasn’t added', place: 'Review' },
  create_part: { unmade: 'its Part wasn’t made', place: 'Review' },
  parameter: { unmade: 'its Part’s value wasn’t added', place: 'Review' },
  manufacturer: { unmade: 'its manufacturer part wasn’t made', place: 'Review' },
  supplier: { unmade: 'its supplier part wasn’t made', place: 'Review' },
  part_attachment: { unmade: 'its Part’s file wasn’t attached', place: 'Review' },
  // A new location or supplier is a draft of the batch's settings, which Capture holds.
  create_location: { unmade: 'its location wasn’t made', place: 'Capture' },
  create_company: { unmade: 'its supplier wasn’t made', place: 'Capture' },
  create_category: { unmade: 'its category wasn’t made', place: 'Review' },
  create_template: { unmade: 'its parameter wasn’t made', place: 'Review' },
  create_category_link: {
    unmade: 'its parameter wasn’t added to the category',
    place: 'Review',
  },
  create_manufacturer: { unmade: 'its manufacturer wasn’t made', place: 'Review' },
  part_image: { unmade: 'its Part’s image wasn’t set', place: 'Review' },
  datasheet_fill: { unmade: 'its Part’s datasheet wasn’t attached', place: 'Review' },
  parameter_fill: { unmade: 'its Part’s value wasn’t filled', place: 'Review' },
  parameter_change: { unmade: 'its Part’s value wasn’t changed', place: 'Review' },
  add_manufacturer_part: { unmade: 'its manufacturer part wasn’t added', place: 'Review' },
  add_supplier_part: { unmade: 'its supplier part wasn’t added', place: 'Review' },
  manufacturer_datasheet: {
    unmade: 'the datasheet it goes beside wasn’t attached',
    place: 'Review',
  },
  link_stock_barcode: { unmade: 'its intake barcode wasn’t linked', place: 'Review' },
  stock_tags: { unmade: 'its tags weren’t set', place: 'Review' },
  stock_attachment: { unmade: 'its photo wasn’t attached', place: 'Review' },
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

const THEN = 'then prepare again.'

const correct = (kind: StepKind): Advice => ({
  text: `Correct it in ${KINDS[kind].place}, ${THEN}`,
  place: KINDS[kind].place,
})

const chooseAnother = (kind: StepKind): Advice => ({
  text: `Choose another in ${KINDS[kind].place}, ${THEN}`,
  place: KINDS[kind].place,
})

const checkIt = (kind: StepKind): Advice => ({
  text: `Check it in ${KINDS[kind].place}, ${THEN}`,
  place: KINDS[kind].place,
})

/** Something the step was to fill or add was there already. */
const present = (why: ReasonWords['why']): ReasonWords => ({
  why,
  first: ({ kind }) => checkIt(kind),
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

function companyPartPresent({ existing_record: found }: Stopped) {
  return `the Part already had ${found?.value || 'one'} from this company`
}

function valueThen({ existing_record: found }: Stopped) {
  if (found?.value === '') {
    return 'InvenTree had no value by then'
  }
  return found?.value ? `InvenTree had ${found.value} by then` : 'the value had changed by then'
}

const SUPPLIER_KINDS: ReadonlySet<StepKind> = new Set(['supplier', 'add_supplier_part'])

/** A row for every reason, so a new one doesn't compile without its words. */
export type ReasonTable = Record<Conflict, ReasonWords>

export const REASONS: ReasonTable = {
  image_present: present(() => 'the Part already had an image'),
  datasheet_present: {
    why: ({ kind }) =>
      kind === 'manufacturer_datasheet'
        ? 'the manufacturer part already had a datasheet'
        : 'the Part already had a datasheet',
    // A later round leaves a manufacturer part's own datasheet alone (`manufacturerDatasheetScope`).
    first: ({ kind }) =>
      kind === 'manufacturer_datasheet'
        ? {
            text: 'Preparing again sends this only once the other datasheet is gone from InvenTree.',
          }
        : checkIt(kind),
    stopsAgain: false,
    byHand: false,
  },
  parameter_present: present(() => 'the Part already had a value'),
  parameter_filled: present(() => 'the Part already had a value'),
  manufacturer_part_present: present(companyPartPresent),
  supplier_part_present: present(companyPartPresent),
  parameter_missing: {
    why: () => 'the parameter was gone from InvenTree',
    // Nothing is left to confirm a change over; a fill is looked at again by Match.
    first: ({ kind }) =>
      kind === 'parameter_change'
        ? { text: `Clear it in Review, ${THEN}`, place: 'Review' }
        : checkIt(kind),
    stopsAgain: false,
    byHand: true,
  },
  existing_value_changed: {
    why: valueThen,
    first: () => ({
      text: `Confirm it again or clear it in Review, ${THEN}`,
      place: 'Review',
    }),
    stopsAgain: false,
    byHand: true,
  },
  part_locked: {
    why: () => 'the Part was locked',
    first: () => ({ text: `Unlock the Part in InvenTree, ${THEN}` }),
    stopsAgain: false,
    byHand: true,
  },
  part_not_purchaseable: {
    why: () => 'the Part wasn’t purchaseable',
    first: () => ({ text: `Mark the Part purchaseable in InvenTree, ${THEN}` }),
    stopsAgain: false,
    byHand: true,
  },
  parameter_value_refused: {
    why: () => 'InvenTree wouldn’t keep this value as it is',
    first: ({ kind }) => correct(kind),
    stopsAgain: false,
    byHand: true,
  },
  company_role_missing: {
    why: ({ kind }) =>
      `the company was no longer a ${SUPPLIER_KINDS.has(kind) ? 'supplier' : 'manufacturer'}`,
    first: ({ kind }) => chooseAnother(kind),
    stopsAgain: false,
    byHand: true,
  },
  create_not_made: {
    why: () => 'you said nothing was made',
    first: () => ({ text: 'Prepare the lot again to send it in a new round.' }),
    stopsAgain: false,
    byHand: true,
  },
  attribution_key_taken: {
    why: ({ key_owner: owner }) =>
      `${owner ? `stock item #${owner}` : 'another stock item'} already has its intake barcode`,
    first: () => ({
      text: `If that item is this lot’s, exclude the lot. If it isn’t, take the barcode off it in InvenTree, ${THEN}`,
    }),
    stopsAgain: true,
    byHand: false,
  },
  earlier_stock_found: {
    why: ({ existing_record: item }) =>
      `${item ? `stock item #${item.pk}` : 'an item InvenTree has'} may be this lot’s already`,
    first: () => ({
      text: 'If it is this lot’s, exclude the lot. If it isn’t, add the lot again as a new one.',
    }),
    stopsAgain: true,
    byHand: false,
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
  parent: 'parent category',
  purchase_price_currency: 'currency',
  template: 'parameter template',
}
const listed = new Intl.ListFormat('en')

/** The fields InvenTree's refusal named, in plain words; empty when it named none. */
export function refusedFields({ refused_fields: fields = [] }: Pick<StepReason, 'refused_fields'>) {
  return listed.format(fields.map((field) => FIELDS[field] ?? field.replaceAll('_', ' ')))
}

function refusal(step: StepReason) {
  const fields = refusedFields(step)
  return `InvenTree refused ${fields ? `its ${fields}` : 'it'}`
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
    const settled = reason.rejected || reason.conflict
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
    return correct(step.kind)
  }
  if (step.conflict) {
    return REASONS[step.conflict].first?.(step) ?? null
  }
  return step.target_deleted ? chooseAnother(step.kind) : null
}

/** The way on for a step that waits on another its round didn't make, or found and `kept`. */
export const onceNeeded = (kept: boolean): Advice =>
  kept
    ? { text: `Check the record it needs in Review, ${THEN}`, place: 'Review' }
    : { text: 'Preparing again sends this too, once what it needs can be made.' }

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
      return `${name} added this lot, and its stock item was deleted in InvenTree. It’s never added again.`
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

const stockStep = (round: LotRoundDto) => ({ ...round, kind: 'create_stock' as const })

/** What must be done before the lot is prepared again, or its next round stops at the same thing. */
function neededFirst(round: LotRoundDto) {
  const step = round.ruled_out_by ?? stockStep(round)
  return step.conflict && REASONS[step.conflict].stopsAgain ? beforeAgain(step)?.text : undefined
}

function notMadeText(name: string, round: LotRoundDto, closed: boolean) {
  if (round.live) {
    const waits = `${name} didn’t add this lot, but isn’t finished.`
    return closed ? waits : `${waits} Once it is, the lot can be prepared again.`
  }
  const why = `${name} didn’t add this lot: ${whyNotMade(stockStep(round))}.`
  const next = neededFirst(round) ?? 'Correct it if you need to, then prepare it again.'
  return closed ? why : `${why} ${next}`
}

/** Why a round didn't add a lot that is ready to be prepared again. */
export function notAddedReason(round: LotRoundDto) {
  const next = neededFirst(round)
  return `${sentenceCase(whyNotMade(stockStep(round)))}.${next ? ` ${next}` : ''}`
}
