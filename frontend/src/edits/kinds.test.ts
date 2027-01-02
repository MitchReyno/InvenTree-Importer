import { expect, expectTypeOf, test } from 'vitest'
import { readBatch } from '#/test/records-stage'
import {
  RECORD_OPERATIONS,
  CHANGES,
  type FormChange,
  type FormRecordChange,
  type HeldChange,
} from './kinds'
import { addedParameter, parameterValue } from './part-parameter'
import { NO_SOURCING, partSourcing, proposedSourcing } from './part-sourcing'
import { partDescription, partName, partTags } from './part-text'
import type { SavedValue } from './saved-value'

const template = { draft_id: 'b', kind: 'parameter_template' as const }
const mapping = { draft_id: 'c', kind: 'category_parameter' as const }
const parameter = { template, category_mapping: mapping, value: '1' }

/** Each value there is, with one that could be saved. */
const DEFINITIONS = [
  [partName('a'), 'Film'],
  [partDescription('a'), 'Film'],
  [partTags('a'), ['Film']],
  [partSourcing('a', 'manufacturer'), NO_SOURCING],
  [partSourcing('a', 'supplier'), NO_SOURCING],
  [proposedSourcing('a', 'manufacturer'), NO_SOURCING],
  [proposedSourcing('a', 'supplier'), NO_SOURCING],
  [parameterValue('a', parameter, 'Power'), '2'],
  [addedParameter('a'), { template: { reference: template, label: 'Power' }, mapping, value: '2' }],
] as [SavedValue<unknown>, unknown][]

test('every kind the store sends has a value defined for it, and no other', () => {
  const held = Object.entries({ ...RECORD_OPERATIONS, ...CHANGES })
    .filter(([, answer]) => answer === 'held' || answer === 'shared')
    .map(([kind]) => kind)
  const sent = DEFINITIONS.map(([value, next]) => value.change(next, next, readBatch).operation.op)
  expect([...new Set(sent)].sort()).toEqual(held.sort())
})

test('a form can’t send what the store holds', () => {
  expectTypeOf<HeldChange>().not.toExtend<FormChange>()
  type Create = { kind: 'catalogue_draft'; op: 'create'; drafts: [] }
  expectTypeOf<Create & { then: FormRecordChange }>().toExtend<FormChange>()
  expectTypeOf<Create & { then: HeldChange }>().not.toExtend<FormChange>()
})
