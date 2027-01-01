import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { PreparationTreeDto } from '@invimport/contracts'
import { catalogueBatch } from '#test/support/catalogue-batch.ts'

useSystemClock()

describe('the tree of a preparation with catalogue drafts', () => {
  const shown = (tree: PreparationTreeDto) =>
    tree.nodes!.map(({ kind, label, state }) => [kind, label, state])

  test('names each draft and the records it goes under, and what an earlier run made', async (t) => {
    const { capture, prepared, applied, tree } = await catalogueBatch(t)
    const first = await prepared()
    const before = await tree(first)
    assert.isTrue(before.complete)
    assert.includeDeepMembers(shown(before), [
      ['category', 'Components', 'exists'],
      ['category', 'Memory', 'new'],
      ['parameter_template', 'Grade', 'new'],
      ['category_parameter', 'Grade in Memory', 'new'],
      ['company', 'Acme', 'new'],
    ])

    await applied(first)
    const later = shown(await tree(await prepared([capture.b.id])))
    assert.deepInclude(later, ['category', 'Memory', 'exists'])
    assert.notDeepInclude(later, ['category', 'Memory', 'new'])
  })
})
