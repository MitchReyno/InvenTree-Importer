import { Type, type Static } from '@sinclair/typebox'
import { object } from './capture-primitives.ts'
import {
  PARAMETER_VALUE_MAX_CHARACTERS,
  SupportedEffectConflict,
  SupportedEffectKind,
} from './effects.ts'
import { RoundRef } from './round-ref.ts'
import { PositivePk } from './scalars.ts'

const choice = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)))

/** Why a step made nothing, in the fields of `SupportedEffectResult`. */
const reason = {
  rejected: Type.Optional(Type.Literal(true)),
  refused_fields: Type.Optional(
    Type.Array(Type.String({ pattern: '^[a-z_]{1,64}$' }), { minItems: 1, maxItems: 8 }),
  ),
  conflict: Type.Optional(SupportedEffectConflict),
  /** Never sent, and a record it was for or names is deleted. */
  target_deleted: Type.Optional(Type.Literal(true)),
}

/**
 * `gone`: made, or maybe made, and deleted in InvenTree since. `kept`: the operator kept what was
 * found. `waiting`: never sent, and that round still can. `not_made`: never made, and that round
 * never will.
 */
export const StepOutcome = choice(['made', 'gone', 'kept', 'unknown', 'waiting', 'not_made'])

/** What a round did with one step it was approved for. */
const roundStep = {
  ...RoundRef.properties,
  outcome: StepOutcome,
  ...reason,
  /**
   * Never sent, because this step of the same round made nothing, was kept as found, or lost a
   * record it needs.
   */
  ruled_out_by: Type.Optional(object({ kind: SupportedEffectKind, ...reason })),
  /** The record its conflict names, as in `SupportedEffectResult`. */
  key_owner: Type.Optional(PositivePk),
  existing_record: Type.Optional(
    object({
      pk: PositivePk,
      value: Type.Union([Type.String({ maxLength: PARAMETER_VALUE_MAX_CHARACTERS }), Type.Null()]),
    }),
  ),
}

/** The last round that claimed a lot, and what became of its stock. */
export const LotRound = object({
  ...roundStep,
  /** No other round may add the lot. When false, it can be prepared and approved again. */
  live: Type.Boolean(),
  /** The stock item the round made or kept. */
  stock_item: Type.Optional(PositivePk),
})

/** What the last round to plan a change, fill or added part did with it. */
export const PlannedRound = object({
  ...roundStep,
  /** The value or number that round was approved to write; absent for a file. */
  planned: Type.Optional(Type.String({ maxLength: PARAMETER_VALUE_MAX_CHARACTERS })),
  /** The operator has since confirmed or cleared a value for it, or chosen another file or none. */
  confirmed_since: Type.Optional(Type.Literal(true)),
})

/** As in `roundStep`, less the outcomes of a record no round has sent, or that none made. */
const recordOutcome = choice(['made', 'gone', 'kept', 'unknown'])

/** The round that has a new record of the batch, once InvenTree may have the record. */
export const RecordRound = object({
  ...RoundRef.properties,
  outcome: recordOutcome,
  /** Its number in InvenTree, unless the round doesn't know it. */
  pk: Type.Optional(PositivePk),
  /** The batch no longer has it as that round was approved to make it, so a round that needs it is refused. */
  changed_since: Type.Optional(Type.Literal(true)),
  /** The name it was made with, when the batch has another now. */
  made_as: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
})

export type LotRoundDto = Static<typeof LotRound>
export type RecordRoundDto = Static<typeof RecordRound>
export type PlannedRoundDto = Static<typeof PlannedRound>
export type RoundOutcomeDto = LotRoundDto['outcome']

/** Outcomes after which the lot is in InvenTree, or was, so no round adds it again. */
const ADDED: ReadonlySet<RoundOutcomeDto> = new Set(['made', 'gone', 'kept'])

export const alreadyAdded = ({ outcome }: Pick<LotRoundDto, 'outcome'>) => ADDED.has(outcome)
