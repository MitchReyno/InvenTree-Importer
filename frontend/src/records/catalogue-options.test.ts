import { describe, expect, it } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { partBatch } from '#/test/existing-part'
import { id } from '#/test/records-stage'
import { stockedPart } from '#/test/inventree-picks'
import { heldPk, matchingGroups, withoutReplaced, type CatalogueOption } from './catalogue-options'

const [first] = partBatch.observations.filter(({ model }) => model === 'company')
const again = { ...first!, id: id(2001) }
const elsewhere = { ...first!, id: id(2002), target_context_id: id(4) }
const batch: CaptureSnapshotDto = { ...partBatch, observations: [first!, again, elsewhere] }
const choices = [first!.id, again.id, elsewhere.id, 'draft:1'].map((value) => ({ value }))

it('a record is held only when the batch read it in its own target', () => {
  expect(choices.map(({ value }) => heldPk(batch, value))).toEqual([
    first!.pk,
    first!.pk,
    null,
    null,
  ])
})

describe('withoutReplaced', () => {
  it('keeps the latest read of each record, and every draft and earlier target’s record', () => {
    expect(withoutReplaced(batch, choices, '').map(({ value }) => value)).toEqual([
      again.id,
      elsewhere.id,
      'draft:1',
    ])
  })

  it('keeps the chosen read instead of a later one', () => {
    expect(withoutReplaced(batch, choices, first!.id).map(({ value }) => value)).toEqual([
      first!.id,
      elsewhere.id,
      'draft:1',
    ])
  })
})

describe('matchingGroups', () => {
  const option = (value: string, name: string, pk?: string): CatalogueOption => ({
    value,
    known: [{ name }],
    label: name,
    pk,
    disabled: false,
  })

  const own = [option('a', 'Vishay', '1')]
  const found = [option('b', 'Nexperia Labs', '2'), option('c', 'Nexperia', '3')]

  const listed = (typed: string) =>
    matchingGroups(own, found, [], typed).map(({ options }) => options.map(({ value }) => value))

  it('lists the batch’s own first until something is typed', () => {
    expect(listed('')).toEqual([['a'], ['b', 'c']])
  })

  it('leads with the group holding the closest, and its closest first', () => {
    expect(listed('nexperia')).toEqual([['c', 'b'], []])
    expect(listed('vishay')[0]).toEqual(['a'])
    expect(listed('2')[0]?.[0]).toBe('b')
  })

  it('keeps the order of InvenTree’s matches where no option’s own text has what was typed', () => {
    const match = (pk: string, name: string) => stockedPart(pk, name, '')

    const near = [match('3', 'Fast diode'), match('2', 'Nexperia Labs'), match('1', 'Vishay')]
    const groups = matchingGroups(own, found, near, '1n4148')
    expect(groups.map(({ options }) => options.map(({ value }) => value))).toEqual([
      ['c', 'b'],
      ['a'],
    ])
  })

  it('leads with the record of the ID typed, not one whose name is that number', () => {
    const drawers = [option('a', '12', '5006')]
    const groups = matchingGroups(drawers, [option('b', 'Shelf', '12')], [], '12')
    expect(groups[0].options.map(({ value }) => value)).toEqual(['b'])
  })
})
