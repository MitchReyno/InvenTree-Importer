import { validate, type ExamineFactsV1Dto, type ExamineIdentityV2Dto } from '@invimport/contracts'
import { examineRefusals, type ExamineBatch } from './examine-server-rules'

const id = (n: number) => `5d0c4c1e-7a2b-4f3e-9c1d-${n.toString(16).padStart(12, '0')}`

export const examineIds = {
  lot: id(1),
  label: id(2),
  body: id(3),
  evidence: id(4),
  version: id(5),
  identity: id(6),
  facts: id(7),
}

const photo = {
  kind: 'media_version' as const,
  evidence_id: examineIds.evidence,
  version_id: examineIds.version,
  sha256: 'a'.repeat(64),
}

/** A lot's facts rely on quantity alone, and its identity not on quantity, as the server takes them. */
const reliance = (field: 'identity' | 'quantity') => ({
  fields: [field],
  sources: [
    { kind: 'observation_set' as const, lot_id: examineIds.lot, version: '1' },
    photo,
    {
      kind: 'evidence_observation' as const,
      evidence_observation_id: examineIds.label,
      revision: '2',
    },
    {
      kind: 'evidence_observation' as const,
      evidence_observation_id: examineIds.body,
      revision: '1',
    },
  ],
})

/** The spec's lot: a High candidate from two label readings. */
export const examinedIdentity: ExamineIdentityV2Dto = {
  schema_version: 'examine-identity/2',
  subject_id: examineIds.lot,
  summary: 'LM337T from the label.',
  relies_on: reliance('identity'),
  sources: [photo],
  markings: [{ observation_id: examineIds.label, text: ['LM337T'] }],
  candidates: [
    {
      mpn: 'LM337T',
      confidence: 'high',
      sources: [
        { kind: 'evidence_observation', evidence_observation_id: examineIds.label },
        { kind: 'evidence_observation', evidence_observation_id: examineIds.body },
      ],
    },
  ],
}

/** The spec's lot: 500 at Medium from one photo, and a date code Examine could not read. */
export const examinedFacts: ExamineFactsV1Dto = {
  schema_version: 'examine-facts/1',
  subject_id: examineIds.lot,
  summary: 'Five hundred; no date code.',
  relies_on: reliance('quantity'),
  sources: [photo],
  quantity: {
    value: '500',
    basis: 'The reel label.',
    confidence: 'medium',
    sources: [{ kind: 'media_version', version_id: examineIds.version }],
  },
  date_code: { determined: false, why: 'The code is scratched off.' },
}

/** The facts record with a second count Examine considered, from the label reading. */
export const examinedFactsInConflict: ExamineFactsV1Dto = {
  ...examinedFacts,
  quantity: {
    ...examinedFacts.quantity,
    alternatives: [
      {
        value: '50',
        confidence: 'low',
        sources: [{ kind: 'evidence_observation', evidence_observation_id: examineIds.label }],
      },
    ],
  } as ExamineFactsV1Dto['quantity'],
}

/** The lot's two active readings, at the revisions the records cite. */
export const examinedBatch = {
  notes: [],
  lots: [{ id: examineIds.lot, observation_set_version: '1' }],
  proposals: new Map([
    [examineIds.identity, 'examine-identity/2'],
    [examineIds.facts, 'examine-facts/1'],
  ]),
  evidence_observations: [
    { id: examineIds.label, revision: '2', status: 'active', lot_id: examineIds.lot },
    { id: examineIds.body, revision: '1', status: 'active', lot_id: examineIds.lot },
  ],
} satisfies ExamineBatch

validate('ExamineIdentityV2', examinedIdentity)
validate('ExamineFactsV1', examinedFacts)
validate('ExamineFactsV1', examinedFactsInConflict)

for (const value of [examinedIdentity, examinedFacts, examinedFactsInConflict]) {
  const refusals = examineRefusals(value, examinedBatch)
  if (refusals.length) {
    throw new Error(`The server would refuse ${value.schema_version}: ${refusals.join('; ')}`)
  }
}
