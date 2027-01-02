import { expect, test } from 'vitest'
import { applyRecordChange, type CaptureSnapshotDto } from '@invimport/contracts'
import { specOf } from '#/records/model'
import { chooses, id, partA, partC, readBatch, ref } from '#/test/records-stage'
import {
  addedParameter,
  NO_PARAMETER,
  parameterTarget,
  parameterValue,
  type AddedParameter,
} from './part-parameter'
import type { SavedValue } from './saved-value'

const [composition] = specOf(readBatch, partA)!.parameters

const added = addedParameter(partA)

const resistorType: AddedParameter = {
  template: { reference: ref(904, 'parameter_template'), label: 'Resistor type' },
  mapping: ref(906, 'category_parameter'),
  value: 'Film',
}

function saves<Value>(batch: CaptureSnapshotDto, value: SavedValue<Value>, next: Value) {
  const change = value.change(next, value.read(batch, next)!, batch)
  const spec = applyRecordChange(batch, change).specs.get(partA)!
  return chooses(batch, partA, { mode: 'create', spec })
}

test('a parameter is its template, in InvenTree or drafted', () => {
  expect(parameterTarget(partA, composition!.template)).toEqual({
    kind: 'parameter',
    part_subject_id: partA,
    template_pk: '201',
  })
  expect(parameterTarget(partA, { draft_id: id(950), kind: 'parameter_template' })).toEqual({
    kind: 'parameter',
    part_subject_id: partA,
    template_draft_id: id(950),
  })
})

test('a value is saved in the mapping its parameter has now', () => {
  const value = parameterValue(partA, composition!, 'Composition')
  const spec = specOf(readBatch, partA)!
  const moved = { ...composition!, category_mapping: ref(907, 'category_parameter') }
  const batch = chooses(readBatch, partA, {
    mode: 'create',
    spec: { ...spec, category: ref(902, 'category'), parameters: [moved] },
  })
  const saved = saves(batch, value, 'Metal')
  expect(value.read(saved)).toBe('Metal')
  expect(specOf(saved, partA)!.parameters).toEqual([{ ...moved, value: 'Metal' }])
})

test('a parameter the Part no longer has is gone', () => {
  const value = parameterValue(partA, composition!, 'Composition')
  const spec = { ...specOf(readBatch, partA)!, parameters: [] }
  expect(value.read(chooses(readBatch, partA, { mode: 'create', spec }))).toBeUndefined()
})

test('a new parameter replaces the Part’s own of the same template, or none', () => {
  expect(added.read(readBatch, NO_PARAMETER)).toEqual(NO_PARAMETER)
  expect(added.read(readBatch, resistorType)).toEqual(NO_PARAMETER)
  const saved = saves(readBatch, added, resistorType)
  expect(added.read(saved, resistorType)).toEqual(resistorType)
  const again = { ...resistorType, value: 'Wirewound' }
  expect(added.read(saves(saved, added, again), again)).toEqual(again)
  expect(addedParameter(partC).read(readBatch, resistorType)).toBeUndefined()
})
