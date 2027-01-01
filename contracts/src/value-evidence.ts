import { Type, type Static } from '@sinclair/typebox'
import { Id } from './scalars.ts'

/**
 * Where a reading or proposed value was taken from, so its provenance reads in words. The agent
 * says it; publishing checks only that the value cites a source that can be of that kind.
 */
export const SourceKind = Type.Union(
  [
    Type.Literal('label'),
    Type.Literal('packing_slip'),
    Type.Literal('handwriting'),
    Type.Literal('distributor_page'),
    Type.Literal('manufacturer_page'),
    Type.Literal('datasheet'),
  ],
  {
    description:
      'Where the value was read: a printed label, a packing slip, handwriting, a distributor’s page, the manufacturer’s own page, or a datasheet, whoever hosts it.',
  },
)

/** How sure the agent is of one value. Whether its sources agree is worked out apart from it. */
export const Confidence = Type.Union(
  [Type.Literal('high'), Type.Literal('medium'), Type.Literal('low')],
  {
    description:
      'high: read plainly from its source; medium: partly legible, or inferred from evidence; low: weak or no direct evidence. Low is an acceptable answer.',
  },
)

/**
 * One of the sources a value's proposal relies on, named by its kind and identifier: an evidence
 * observation, a version of an evidence file, a note, or an inbox item such as an answer.
 */
export const ValueSourceReference = Type.Union(
  [
    Type.Object(
      { kind: Type.Literal('evidence_observation'), evidence_observation_id: Id },
      { additionalProperties: false },
    ),
    Type.Object(
      { kind: Type.Literal('media_version'), version_id: Id },
      { additionalProperties: false },
    ),
    Type.Object({ kind: Type.Literal('note'), note_id: Id }, { additionalProperties: false }),
    Type.Object(
      { kind: Type.Literal('inbox_item'), inbox_item_id: Id },
      { additionalProperties: false },
    ),
  ],
  { description: 'An entry of this proposal’s relies_on.sources, by its kind and identifier.' },
)

/** Every agent value's level, and optionally the medium it was read from. */
export const valueEvidence = {
  confidence: Confidence,
  source_kind: Type.Optional(SourceKind),
}

export type SourceKindDto = Static<typeof SourceKind>
export type ConfidenceDto = Static<typeof Confidence>
export type ValueSourceReferenceDto = Static<typeof ValueSourceReference>
