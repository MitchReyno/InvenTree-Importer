import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Digest, Id } from './scalars.ts'
import {
  ProcessingQuestionFigure,
  QUESTION_MAX_FIGURES,
  QUESTION_STEP_PROMPT_MAX_CHARACTERS,
  QuestionStep,
} from './processing.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

/** The fields the app asks about and can hold: Examine's identity and its stock facts. */
export const ASKING_FIELDS = [
  'mpn',
  'manufacturer',
  'quantity',
  'packaging',
  'date_code',
  'condition',
] as const
export type AskingField = (typeof ASKING_FIELDS)[number]

/** At most the agent's value and seven alternatives are named as what the agent read. */
export const FIELD_QUESTION_READ_AS_MAX_ENTRIES = 8
export const FIELD_QUESTION_READ_AS_MAX_CHARACTERS = 80

export const AskingFieldName = Type.Union(ASKING_FIELDS.map((field) => Type.Literal(field)))

/**
 * A question the app works out from a doubtful field each time it is read; nothing stores it.
 * `basis` is opaque: the client echoes it with the answer, and the server refuses an answer whose
 * basis no longer matches the field.
 */
export const FieldQuestion = object({
  lot_id: Id,
  field: AskingFieldName,
  prompt: Type.String({ minLength: 1, maxLength: QUESTION_STEP_PROMPT_MAX_CHARACTERS }),
  /** Values the agent read that the field's edit can't take, so they are named, not offered. */
  read_as: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: FIELD_QUESTION_READ_AS_MAX_CHARACTERS }), {
      minItems: 1,
      maxItems: FIELD_QUESTION_READ_AS_MAX_ENTRIES,
    }),
  ),
  step: QuestionStep,
  figures: Type.Optional(
    Type.Array(ProcessingQuestionFigure, { minItems: 1, maxItems: QUESTION_MAX_FIGURES }),
  ),
  basis: Digest,
})

/** An edit sent from an identity question: the lot and the question's echoed basis. */
export const FieldBasis = object({ lot_id: Id, basis: Digest })

/** What a `field_question_changed` refusal carries: the lot's questions as they are now. */
export const FieldQuestionChanged = object({
  questions: Type.Array(FieldQuestion, { maxItems: ASKING_FIELDS.length }),
})

export type FieldQuestionDto = Static<typeof FieldQuestion>
export type FieldBasisDto = Static<typeof FieldBasis>
export type FieldQuestionChangedDto = Static<typeof FieldQuestionChanged>
