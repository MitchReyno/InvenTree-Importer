import { describe, expect, it } from 'vitest'
import { taggedCapture, taggedRecord } from '#/test/suggested-tags'
import { tagCheckText, tagsMoved } from './suggested-tags'

const valuesOf = (held: string[], suggested: string[]) =>
  taggedRecord(held, suggested).proposed_values!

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
