import { assert, describe, test } from 'vitest'
import { validate } from './index.ts'
import { examineFacts } from './testing/index.ts'

const id = (n: number) => `5e1f0c2a-7b3d-4e8f-9a10-${n.toString(16).padStart(12, '0')}`
const LOT = id(110)
const REF = 'a'.repeat(64)

const relied = (field: string, more: object = {}) => ({ lot_id: LOT, field, ref: REF, ...more })
const FOUR = ['quantity', 'packaging', 'date_code', 'condition'].map((field) => relied(field))

/** A Research output naming these values, beside the sources the shared builder checks. */
const research = (values: unknown) => ({
  schema_version: 'research/1',
  subject_id: LOT,
  summary: 'Reel of 5000 diodes.',
  sources: examineFacts().sources,
  relies_on: { fields: ['quantity'], sources: examineFacts().sources, values },
})
const accepts = (values: unknown) =>
  assert.doesNotThrow(() => validate('ResearchV1', research(values)))
const refuses = (values: unknown) => assert.throws(() => validate('ResearchV1', research(values)))

describe('the values an output relies on', () => {
  test('are one to four of a lot’s facts, each by its reference', () => {
    accepts([FOUR[0]])
    accepts(FOUR)
    refuses([])
    refuses([...FOUR, relied('quantity', { lot_id: id(111) })])
    refuses([FOUR[0], FOUR[0]])
  })

  test('name no identity field, bad reference or anything else', () => {
    refuses([relied('mpn')])
    refuses([relied('manufacturer')])
    refuses([relied('quantity', { ref: 'a'.repeat(63) })])
    refuses([relied('quantity', { value: '5000' })])
    refuses([{ lot_id: LOT, field: 'quantity' }])
  })

  test('may be left out', () => {
    accepts(undefined)
  })
})
