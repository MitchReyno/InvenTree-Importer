import { Type, type Static } from '@sinclair/typebox'
import { object } from './capture-primitives.ts'
import { partNumber } from './identifiers.ts'
import { MAX_MATCH_KEYS } from './match.ts'
import { Id, PositivePk } from './scalars.ts'

/** The most supplier parts of one Part and supplier that Records reads. */
export const MAX_HELD_SUPPLIER_PARTS = 100

/** A supplier part's number, however long InvenTree or a label has it. */
const number = Type.String({ minLength: 1, maxLength: 256 })

/**
 * Which of its Part's supplier parts a lot was bought as: one InvenTree has, the one the batch adds,
 * by its number, or that the lot has no number, whatever its label was read as.
 */
export const BoughtAs = Type.Union([
  object({ pk: PositivePk }),
  object({ number }),
  object({ no_number: Type.Literal(true) }),
])

/** What a choice was made for. It counts only while the lot still has all three. */
export const BoughtAsBasis = object({
  /** The Part InvenTree has, or the batch's new one. */
  part: Type.Union([object({ pk: PositivePk }), object({ part_subject_id: Id })]),
  /** The order's supplier: InvenTree's, or a new one of the batch's settings. */
  supplier: Type.Union([object({ pk: PositivePk }), object({ draft_id: Id })]),
  /** The numbers the lot had for that supplier. */
  numbers: Type.Array(number, { maxItems: MAX_MATCH_KEYS }),
})

/** Says which supplier part a lot on an order was bought as, or with null takes that back. */
export const ChooseBoughtAsChange = object({
  kind: Type.Literal('choose_bought_as'),
  lot_id: Id,
  basis: BoughtAsBasis,
  choice: Type.Union([BoughtAs, Type.Null()]),
  /** The choice the page showed, null when none counted. */
  base: Type.Union([BoughtAs, Type.Null()]),
})

/**
 * How a lot's supplier part is decided: `none` and `missing` have no supplier part to be of, and
 * `gone` has a choice that is none of the options.
 */
const BoughtAsOutcome = Type.Union([
  Type.Literal('found'),
  Type.Literal('unclear'),
  Type.Literal('missing'),
  Type.Literal('none'),
  Type.Literal('gone'),
])

/** What a lot on the batch's order could have been bought as, read on request; nothing is stored. */
export const LotBoughtAs = Type.Union([
  /** The lot goes on no order as the batch stands, so there is nothing to choose. */
  object({ state: Type.Literal('not_ordered') }),
  object({ state: Type.Literal('unavailable') }),
  object({
    state: Type.Literal('read'),
    supplier_name: Type.String({ minLength: 1, maxLength: 256 }),
    basis: BoughtAsBasis,
    options: Type.Array(
      object({
        choice: BoughtAs,
        number,
        /** As InvenTree has it, or 1 for one the batch adds. */
        pack_size: Type.String({ minLength: 1, maxLength: 64 }),
        /** Whether the app made the number up, for a lot whose supplier gave none. */
        placeholder: Type.Boolean(),
        /** Another lot of the Part adds it, so this one can go on it only with that lot or after. */
        from_other_lot: Type.Boolean(),
      }),
      { maxItems: MAX_HELD_SUPPLIER_PARTS + 1 },
    ),
    /** InvenTree refuses a supplier part for a Part it doesn't buy. */
    purchaseable: Type.Boolean(),
    outcome: BoughtAsOutcome,
    /** The one the lot goes on as it stands, whoever decided it. */
    found: Type.Union([BoughtAs, Type.Null()]),
    /** The operator's choice, while it counts. */
    chosen: Type.Union([BoughtAs, Type.Null()]),
  }),
])

export const boughtAsSchemas = { BoughtAs, BoughtAsBasis, LotBoughtAs }

export type BoughtAsDto = Static<typeof BoughtAs>
export type BoughtAsBasisDto = Static<typeof BoughtAsBasis>
export type ChooseBoughtAsChangeDto = Static<typeof ChooseBoughtAsChange>
export type LotBoughtAsDto = Static<typeof LotBoughtAs>

const basisKey = ({ part, supplier, numbers }: BoughtAsBasisDto) =>
  JSON.stringify([
    'pk' in part ? ['pk', part.pk] : ['new', part.part_subject_id],
    'pk' in supplier ? ['pk', supplier.pk] : ['new', supplier.draft_id],
    numbers.map(partNumber).sort(),
  ])

/** Whether a choice made for one of these still counts for the other, however its numbers are written. */
export const sameBoughtAsBasis = (left: BoughtAsBasisDto, right: BoughtAsBasisDto) =>
  basisKey(left) === basisKey(right)
