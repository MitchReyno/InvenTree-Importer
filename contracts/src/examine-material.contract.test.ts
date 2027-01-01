import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import { examineRecordIssues } from './examine-material.ts'
import { validate } from './index.ts'
import type { StageProposalDto } from './processing.ts'
import { ContractValidationIssue } from './validation-issues.ts'

const id = (n: number) => `3c8d2e51-6e3b-4f9c-8d22-${String(n).padStart(12, '0')}`
const lot = id(1)
const photo = {
  kind: 'media_version',
  evidence_id: id(800),
  version_id: id(801),
  sha256: 'b'.repeat(64),
}
const photoRef = { kind: 'media_version', version_id: id(801) }
const material = { prompt: 'How many resistors are in the bag?', free_text: true }

function checked(value: object): StageProposalDto {
  validate('StageProposal', value)
  return value as StageProposalDto
}

const facts = (values: object) =>
  checked({
    schema_version: 'examine-facts/1',
    subject_id: lot,
    summary: 'Examine read the stock details.',
    sources: [photo],
    relies_on: { fields: ['quantity'], sources: [photo] },
    ...values,
  })

const identity = (values: object) =>
  checked({
    schema_version: 'examine-identity/2',
    subject_id: lot,
    summary: 'Examine read the label.',
    sources: [photo],
    relies_on: { fields: ['identity'], sources: [photo] },
    markings: [{ observation_id: id(500), text: ['1N4148'] }],
    candidates: [],
    ...values,
  })

const quantity = (confidence: string, extra: object = {}) => ({
  value: '50',
  basis: 'Counted from the photo.',
  confidence,
  sources: [photoRef],
  ...extra,
})

const candidate = (mpn: string | undefined, confidence: string, manufacturer?: string) => ({
  ...(mpn ? { mpn } : {}),
  ...(manufacturer ? { manufacturer } : {}),
  confidence,
  sources: [photoRef],
})

const paths = (proposal: StageProposalDto) => {
  const issues = examineRecordIssues(proposal)
  for (const issue of issues) {
    assert.isTrue(Value.Check(ContractValidationIssue, issue), JSON.stringify(issue))
  }
  return issues.map((issue) => `${issue.rule} ${issue.path}`)
}

describe('examineRecordIssues', () => {
  test('a Low or undetermined stock fact needs question material; a High one and NOS do not', () => {
    assert.deepEqual(paths(facts({ quantity: quantity('low') })), [
      'question_material_required /proposal/quantity/question',
    ])
    assert.deepEqual(paths(facts({ quantity: quantity('low', { question: material }) })), [])
    assert.deepEqual(paths(facts({ quantity: quantity('high') })), [])
    assert.deepEqual(paths(facts({ quantity: quantity('medium') })), [])
    assert.deepEqual(
      paths(
        facts({
          packaging: { determined: false, why: 'The bag is opaque.' },
          date_code: { value: '1987', confidence: 'low', sources: [photoRef] },
          condition: { determined: false, why: 'Hidden.', question: material },
          nos_signals: { value: ['factory seal'], confidence: 'low', sources: [photoRef] },
        }),
      ),
      [
        'question_material_required /proposal/packaging/question',
        'question_material_required /proposal/date_code/question',
      ],
    )
  })

  test('the identity asks about the value it selects, at Low or undetermined', () => {
    // The first candidate with an MPN is the one selected; a Low second one is not.
    assert.deepEqual(paths(identity({ candidates: [candidate('1N4148', 'low')] })), [
      'question_material_required /proposal/questions/mpn',
    ])
    assert.deepEqual(
      paths(
        identity({
          candidates: [candidate('1N4148', 'low')],
          questions: { mpn: material },
        }),
      ),
      [],
    )
    assert.deepEqual(
      paths(identity({ candidates: [candidate('1N4148', 'high'), candidate('1N914', 'low')] })),
      [],
    )
    // A named maker is the manufacturer selected, ahead of a Low candidate's.
    assert.deepEqual(
      paths(
        identity({
          candidates: [candidate('1N4148', 'high', 'Fairchild')],
          maker: { name: 'Vishay', method: 'logo', confidence: 'high', sources: [photoRef] },
        }),
      ),
      [],
    )
    assert.deepEqual(paths(identity({ candidates: [candidate(undefined, 'low', 'Fairchild')] })), [
      'question_material_required /proposal/questions/manufacturer',
    ])
  })

  test('an undetermined field needs material, and one the identity also selects is a contradiction', () => {
    const worn = { mpn: { why: 'The print is worn.' } }
    assert.deepEqual(paths(identity({ undetermined: worn })), [
      'question_material_required /proposal/questions/mpn',
    ])
    assert.deepEqual(paths(identity({ undetermined: worn, questions: { mpn: material } })), [])
    assert.deepEqual(
      paths(
        identity({
          candidates: [candidate('1N4148', 'high')],
          undetermined: worn,
          questions: { mpn: material },
        }),
      ),
      ['undetermined_contradicted /proposal/undetermined/mpn'],
    )
    assert.deepEqual(
      paths(
        identity({
          maker: { name: 'Vishay', method: 'logo', confidence: 'high', sources: [photoRef] },
          undetermined: { manufacturer: { why: 'No logo.' } },
          questions: { manufacturer: material },
        }),
      ),
      ['undetermined_contradicted /proposal/undetermined/manufacturer'],
    )
  })

  test('another stage’s output has nothing to fix here', () => {
    const research = checked({
      schema_version: 'research/1',
      subject_id: lot,
      summary: 'Research read the datasheet.',
      sources: [photo],
      relies_on: { fields: ['research'], sources: [photo] },
    })
    assert.deepEqual(examineRecordIssues(research), [])
  })
})
