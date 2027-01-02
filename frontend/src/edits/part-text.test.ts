import { expect, test } from 'vitest'
import { applyRecordChange } from '@invimport/contracts'
import { chooses, partA, partC, readBatch } from '#/test/records-stage'
import { partDescription, partName, partTags } from './part-text'
import type { SavedValue } from './saved-value'

const saves = <Value>(value: SavedValue<Value>, next: Value) => {
  const change = value.change(next, value.read(readBatch)!, readBatch)
  const spec = applyRecordChange(readBatch, change).specs.get(partA)!
  return value.read(chooses(readBatch, partA, { mode: 'create', spec }))
}

test('each value is read where its save puts it', () => {
  expect(saves(partName(partA), 'Film')).toBe('Film')
  expect(saves(partDescription(partA), 'Axial')).toBe('Axial')
  expect(saves(partDescription(partA), null)).toBeNull()
  expect(saves(partTags(partA), ['THT'])).toEqual(['THT'])
})

test('a Part with nothing chosen has none of them', () => {
  for (const value of [partName(partC), partDescription(partC), partTags(partC)]) {
    expect(value.read(readBatch)).toBeUndefined()
  }
})

test('typed text stands for the value as it is stored', () => {
  expect(partName(partA).parse('  Film  10R ', '')).toBe('Film  10R')
  expect(partDescription(partA).parse(' Carbon film,\n  axial ', null)).toBe('Carbon film, axial')
  expect(partDescription(partA).parse('  ', null)).toBeNull()
  expect(partTags(partA).parse(' SMD, , axial,SMD ', [])).toEqual(['SMD', 'axial'])
  expect(partTags(partA).parse('', [])).toEqual([])
})
