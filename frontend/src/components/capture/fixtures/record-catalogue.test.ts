import { expect, test } from 'vitest'
import { fixtureScope } from '#/test/scope'
import { category } from './category-catalogue'
import { recordCatalogue } from './record-catalogue'

const batch = { id: fixtureScope.targetId, target_context_id: fixtureScope.targetContextId }

test('answers the batch it serves, and refuses another as the server does', async () => {
  const catalogue = recordCatalogue([category('81', 'Resistors')], batch)
  const { results } = await catalogue.search(batch.id, 'category', 'resis')
  expect(results.map(({ pk }) => pk)).toEqual(['81'])
  const other = fixtureScope.actorId
  await expect(catalogue.search(other, 'category', 'resis')).rejects.toThrow('not_found')
  await expect(catalogue.candidates(other, 'category')).rejects.toThrow('not_found')
})
