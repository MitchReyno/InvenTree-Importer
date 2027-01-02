import { assert, describe, expect, test, vi } from 'vitest'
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

  test('a category InvenTree doesn’t have has none, though InvenTree answers with every mapping', async () => {
    // `CategoryParameterList`, part/api.py.
    const rows = [{ pk: '311', category: '81', template: '201' }]
    const { read } = reading({ kind: 'found', count: 1, rows })
    assert.deepEqual((await read('99')).mappings, [])
  })

  test('two are read at a time, and neither a failed nor a slow read holds up the rest', async (t) => {
    captureLogs(t)
    const asked: string[] = []
    const answers: ((answer: MatchListResult<MatchCategoryParameter>) => void)[] = []
    const list = (operation: { category: string }) => {
      asked.push(operation.category)
      return new Promise<MatchListResult<MatchCategoryParameter>>((resolve) =>
        answers.push(resolve),
      )
    }
    const read = categoryMappings({
      targetContextId: CONTEXT,
      list: list as unknown as Parameters<typeof categoryMappings>[0]['list'],
    })
    const none: MatchListResult<MatchCategoryParameter> = { kind: 'found', count: 0, rows: [] }
    const slow = read('81')
    const failing = read('82')
    const waiting = [read('83'), read('83'), read('84')]
    await vi.waitFor(() => assert.deepEqual(asked, ['81', '82']))

    answers[1]({ kind: 'unavailable', reason: 'transport' })
    await expect(failing).rejects.toMatchObject({ code: 'catalogue_unavailable' })
    await vi.waitFor(() => assert.deepEqual(asked, ['81', '82', '83']))
    // One under way may have missed a change, so a new request isn't given its answer.
    const again = read('83')
    answers[2](none)
    await vi.waitFor(() => assert.deepEqual(asked, ['81', '82', '83', '84']))
    answers[3](none)
    await vi.waitFor(() => assert.deepEqual(asked, ['81', '82', '83', '84', '83']))
    answers[4](none)
    for (const { mappings } of await Promise.all([...waiting, again])) {
      assert.deepEqual(mappings, [])
    }

    const retried = read('82')
    await vi.waitFor(() => assert.strictEqual(asked.at(-1), '82'))
    answers[5](none)
    answers[0](none)
    await Promise.all([slow, retried])
  })
})
