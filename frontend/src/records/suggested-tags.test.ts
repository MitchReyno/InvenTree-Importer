import { describe, expect, it } from 'vitest'
import { taggedCapture, taggedRecord } from '#/test/suggested-tags'
import { addAllTags, tagCheckText, tagsMoved } from './suggested-tags'

const valuesOf = (held: string[], suggested: string[]) =>
  taggedRecord(held, suggested).proposed_values!

const FULL = Array.from({ length: 32 }, (_, n) => `Tag ${n}`)

describe('addAllTags', () => {
  it('adds every suggested tag to those the Part has, in one edit', () => {
    const values = valuesOf(['Bench'], ['SMD', 'Audio'])

    // The name Research also proposed is no part of it.
    expect(values.map(({ field }) => field)).toEqual(['name', 'tag', 'tag'])
    expect(addAllTags(values, 32)).toEqual({
      count: 2,
      change: {
        kind: 'record',
        target: { kind: 'part', part_subject_id: taggedCapture([]).parts[0].id },
        operation: { op: 'set_tags', tags: ['Bench', 'SMD', 'Audio'], base: ['Bench'] },
      },
    })
  })

  it('is not offered for one tag, for none that can be added, or for more than fit', () => {
    expect(addAllTags(valuesOf([], ['SMD']), 32)).toBeUndefined()
    expect(addAllTags(valuesOf(FULL, ['SMD', 'Audio']), 32)).toBeUndefined()
    expect(addAllTags(valuesOf(FULL.slice(1), ['SMD', 'Audio']), 32)).toBeUndefined()
    expect(addAllTags(valuesOf(FULL.slice(2), ['SMD', 'Audio']), 32)?.count).toBe(2)
  })
})

describe('tagsMoved', () => {
  it('holds from a save of the Part’s tags until its suggestions are read again', () => {
    const [name, tag] = valuesOf(['Bench'], ['SMD'])
    expect(tagsMoved(taggedCapture(['Bench']), tag)).toBe(false)
    expect(tagsMoved(taggedCapture(['Bench', 'Audio']), tag)).toBe(true)
    expect(tagsMoved(taggedCapture(['Bench', 'Audio']), name)).toBe(false)
  })
})

describe('tagCheckText', () => {
  it('says whether a tag is new, and when it could not be checked', () => {
    expect(tagCheckText('checked')).toMatch(/New tag/)
    expect(tagCheckText('name_exists')).toMatch(/already has/)
    expect(tagCheckText('unchecked')).toMatch(/Not checked/)
    expect(tagCheckText(undefined)).toBeUndefined()
  })
})
