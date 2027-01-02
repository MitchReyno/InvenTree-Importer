import { expect, it } from 'vitest'
import { batch, context, id } from '#/test/records-stage'
import { chosenReference, observedChoices } from './observed-reference'

const yageo = batch.observations.find(({ model }) => model === 'company')!

it('the observed records asked for are listed with their IDs', () => {
  expect(observedChoices(batch, ({ id: own }) => own === yageo.id)).toEqual([
    { value: yageo.id, label: 'Yageo (#12)' },
  ])
})

it('a choice is the record it names, one just read, or no record', () => {
  const reference = { target_context_id: context, model: 'company', pk: '12' }
  expect(chosenReference(batch, 'company', yageo.id)).toEqual({
    ...reference,
    observation_id: yageo.id,
  })
  const read = { ...yageo, id: id(990), pk: '77' }
  expect(chosenReference(batch, 'company', read.id, read)).toEqual({
    ...reference,
    observation_id: id(990),
    pk: '77',
  })
  expect(chosenReference(batch, 'company', 'unknown')).toBeNull()
})
