import { Type, type Static } from '@sinclair/typebox'
import { Id } from './scalars.ts'

/** Where a reading or proposed value was taken from, so its provenance reads in words. */
export const SourceKind = Type.Union(
  [
    Type.Literal('label'),
    Type.Literal('packing_slip'),
    Type.Literal('handwriting'),
    Type.Literal('distributor_page'),
  ],
  {
    description:
      'Where the value was read: a printed label, a packing slip, handwriting, or a distributor page.',
  },
)

/** How far the sources behind a value agree: read plainly, likely, or in conflict. */
export const SourceAgreement = Type.Union(
  [Type.Literal('read'), Type.Literal('likely'), Type.Literal('disagree')],
  {
    description:
      'read: stated plainly by its source; likely: inferred or partly legible; disagree: sources conflict.',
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

/** Optional on every value, so readings and proposals retained before them stay valid. */
export const valueEvidence = {
  source_kind: Type.Optional(SourceKind),
  agreement: Type.Optional(SourceAgreement),
}

export type SourceKindDto = Static<typeof SourceKind>
export type SourceAgreementDto = Static<typeof SourceAgreement>
export type ConfidenceDto = Static<typeof Confidence>
export type ValueSourceReferenceDto = Static<typeof ValueSourceReference>
