import { assert, test } from 'vitest'
import { validate } from './index.ts'

const id = (n: number) => `4d7a0e19-3c5b-4f2a-9e81-${n.toString(16).padStart(12, '0')}`
const digest = (c: string) => c.repeat(64)

const photo = {
  kind: 'media_version',
  evidence_id: id(800),
  version_id: id(801),
  sha256: digest('b'),
}
const research = (reliance: object) => ({
  schema_version: 'research/1',
  subject_id: id(10),
  summary: 'A reel of 5000 regulators.',
  sources: [photo],
  relies_on: { fields: ['quantity'], sources: [photo], ...reliance },
  description: { text: 'Reel of 5000', confidence: 'high', sources: [photo] },
})
const named = (field: string, ref = digest('a')) => ({ lot_id: id(10), field, ref })

test('an output may name up to four lot values it used, each with its reference', () => {
  validate('StageProposal', research({}))
  validate('StageProposal', research({ values: [named('quantity')] }))
  validate(
    'StageProposal',
    research({
      values: [named('quantity'), named('packaging'), named('date_code'), named('condition')],
    }),
  )
})

test('value reliance refuses an empty or long list, the identity fields and a bad reference', () => {
  assert.throws(() => validate('StageProposal', research({ values: [] })))
  assert.throws(() =>
    validate(
      'StageProposal',
      research({
        values: [
          named('quantity'),
          named('packaging'),
          named('date_code'),
          named('condition'),
          named('quantity', digest('c')),
        ],
      }),
    ),
  )
  assert.throws(() => validate('StageProposal', research({ values: [named('mpn')] })))
  assert.throws(() => validate('StageProposal', research({ values: [named('manufacturer')] })))
  assert.throws(() => validate('StageProposal', research({ values: [named('quantity', 'r1')] })))
  assert.throws(() =>
    validate('StageProposal', research({ values: [{ field: 'quantity', ref: digest('a') }] })),
  )
  assert.throws(() =>
    validate('StageProposal', research({ values: [{ ...named('quantity'), value: '5000' }] })),
  )
})
