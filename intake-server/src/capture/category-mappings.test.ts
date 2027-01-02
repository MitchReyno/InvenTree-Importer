import { assert, describe, expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import type { MatchCategoryParameter, MatchListResult } from '#/inventory/match-reads.ts'
import { categoryMappings } from './category-mappings.ts'

useSystemClock()

const CONTEXT = '50000000-0000-4000-8000-000000000005'

const reading = (answer: MatchListResult<MatchCategoryParameter>) => {
  const asked: unknown[] = []
  const read = categoryMappings({
    targetContextId: CONTEXT,
    list: (async (operation: unknown) => {
      asked.push(operation)
      return answer
    }) as Parameters<typeof categoryMappings>[0]['list'],
  })
  return { asked, read }
}

describe('category mappings', () => {
  test('keeps the category’s own mappings, without those of its parents', async () => {
    const { asked, read } = reading({
      kind: 'found',
      count: 3,
      rows: [
        { pk: '311', category: '81', template: '201' },
        { pk: '300', category: '80', template: '202' },
        { pk: '312', category: '81', template: '203' },
      ],
    })

    const answer = await read('81')

    assert.deepEqual(answer, {
      target_context_id: CONTEXT,
      category_pk: '81',
      mappings: [
        { pk: '311', template_pk: '201' },
        { pk: '312', template_pk: '203' },
      ],
    })
    validate('CategoryMappings', answer)
    assert.deepEqual(asked, [{ kind: 'list_category_parameters', category: '81' }])
  })

  test('a list InvenTree can’t give in full is unavailable, not empty', async (t) => {
    const log = captureLogs(t)
    const { read } = reading({ kind: 'unavailable', reason: 'over_bound' })

    await expect(read('81')).rejects.toMatchObject({
      statusCode: 503,
      code: 'catalogue_unavailable',
    })
    assert.deepEqual(
      log.records.map((record) => [record.event, record.reason]),
      [['category_mappings_read_failed', 'over_bound']],
    )
  })
})
