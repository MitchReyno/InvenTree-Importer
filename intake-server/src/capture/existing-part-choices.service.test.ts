import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { captureLot, TEST_IDS, testId } from '@invimport/contracts/testing'
import { companyPartChoices, snapshotTargets } from './existing-part-choices.service.ts'

const LOT = testId('a', 1)
const PART = testId('a', 2)

/** A client that answers one query, and refuses to be asked anything it isn't given rows for. */
function client(rows?: object[]) {
  const query = async () => (rows ? { rows } : assert.fail('nothing to read'))
  return { query } as unknown as PoolClient
}

const row = (fields: object = {}) => ({
  lot_id: LOT,
  part_pk: '144',
  role: 'supplier',
  observation_id: TEST_IDS.observation,
  target_context_id: TEST_IDS.targetContext,
  company_pk: '72',
  draft_id: null,
  number: 'SKU-1',
  ...fields,
})

describe('existing-part-choices', () => {
  test('a lot’s target is the existing Part its own Part names', () => {
    const value = {
      observation_id: TEST_IDS.observation,
      target_context_id: TEST_IDS.targetContext,
      model: 'part' as const,
      pk: '144',
    }
    const part = { id: PART, label: 'Part', revision: '1' }
    const lots = [captureLot({ id: LOT, part_subject_id: PART })]
    const targets = (choice: object, lotIds = [LOT]) => [
      ...snapshotTargets({ lots, parts: [{ ...part, choice }] } as never, lotIds),
    ]
    assert.deepEqual(targets({ mode: 'set', value }), [[LOT, '144']])
    assert.isEmpty(targets({ mode: 'set', value }, []))
    assert.isEmpty(targets({ mode: 'unknown' }))
  })

  test('counts only a standing choice for the Part the lot uses now', async () => {
    const targets = new Map([[LOT, '144']])
    const read = (rows: object[]) => companyPartChoices(client(rows), TEST_IDS.batch, targets)
    assert.deepEqual(await read([row()]), [
      {
        lotId: LOT,
        partPk: '144',
        role: 'supplier',
        choice: {
          company: {
            observation_id: TEST_IDS.observation,
            target_context_id: TEST_IDS.targetContext,
            model: 'company',
            pk: '72',
          },
          number: 'SKU-1',
        },
      },
    ])
    assert.isEmpty(await read([row({ part_pk: '9' })]))
    assert.isEmpty(await read([row({ number: null, observation_id: null })]))
    assert.isEmpty(await companyPartChoices(client(), TEST_IDS.batch, new Map()))
  })
})
