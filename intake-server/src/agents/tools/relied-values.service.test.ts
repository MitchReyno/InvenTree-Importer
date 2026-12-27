import { valueRef, type RetainedSessionProposalDto } from '@invimport/contracts'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { FACTS, factsRoute, LOT, lotCapture, lotFacts } from '#test/support/lot-facts.ts'
import { refuseMisplacedValues, requireCurrentValues } from './relied-values.service.ts'

const capture = lotCapture({ mode: 'inherit' })
const quantity = (value: string) => ({
  lot_id: LOT,
  field: 'quantity' as const,
  ref: valueRef(LOT, 'quantity', value),
})

/** A research/1 about the lot, relying on these besides its facts' own sources. */
function output(relies_on: { values?: object[]; sources?: object[] }) {
  const { sources } = lotFacts()
  return {
    schema_version: 'research/1',
    subject_id: LOT,
    summary: 'Ten diodes.',
    sources,
    relies_on: { fields: ['identity'], sources, ...relies_on },
  } as unknown as RetainedSessionProposalDto
}

describe('relied-values.service', () => {
  test('a value that changed is refused as stale, naming it, and one in force is taken', async () => {
    const { pool } = fakePool([factsRoute()])
    const client = await pool.connect()

    await expect(
      requireCurrentValues(client, capture, output({ values: [quantity('480')] })),
    ).rejects.toMatchObject({
      code: 'stale',
      message: expect.stringMatching(/quantity changed.*no values entry, leave the value out/),
    })
    await requireCurrentValues(client, capture, output({ values: [quantity('10')] }))
  })

  test('an output that names none reads nothing', async () => {
    const { pool, queries } = fakePool([])
    await requireCurrentValues(await pool.connect(), capture, output({}))
    assert.isEmpty(queries)
  })

  test('a facts record is refused as a source, and an identity taken', async () => {
    const citing = output({ sources: [{ kind: 'proposal', proposal_id: FACTS }] })
    const check = async (kind: string) => {
      const { pool } = fakePool([
        { match: 'FROM public.processing_proposal p', reply: () => [{ id: FACTS, kind }] },
      ])
      await refuseMisplacedValues(await pool.connect(), citing)
    }
    await expect(check('examine-facts/1')).rejects.toMatchObject({ code: 'validation_failed' })
    await check('examine-identity/2')
  })
})
