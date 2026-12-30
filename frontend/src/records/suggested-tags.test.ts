import type { CaptureSnapshotDto, RecordProposedValueDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import { addAllTags, tagCheckText, tagsMoved } from './suggested-tags'

const PART = '0b6f9a52-4e1d-4c1a-9f65-00000000000b'

const suggestion = (value: string, base: string[] = ['Bench']) =>
  ({
    field: 'tag',
    value,
    confirm: {
      kind: 'record',
      target: { kind: 'part', part_subject_id: PART },
      operation: { op: 'set_tags', tags: [...base, value], base },
    },
  }) as RecordProposedValueDto

const name = {
  field: 'name',
  value: 'Crystal',
  confirm: { kind: 'record', operation: { op: 'set_name', value: 'Crystal', base: null } },
} as unknown as RecordProposedValueDto

const batchWith = (tags: string[]) =>
  ({
    parts: [{ id: PART, choice: { mode: 'create', spec: { tags } } }],
  }) as unknown as CaptureSnapshotDto

describe('addAllTags', () => {
  it('adds every suggested tag to those the Part has, in one edit', () => {
    const all = addAllTags([name, suggestion('SMD'), suggestion('Audio')], 32)
    expect(all).toEqual({
      count: 2,
      change: {
        kind: 'record',
        target: { kind: 'part', part_subject_id: PART },
        operation: { op: 'set_tags', tags: ['Bench', 'SMD', 'Audio'], base: ['Bench'] },
      },
    })
  })

  it('is not offered for one tag, for none that can be added, or for more than fit', () => {
    const blocked = { ...suggestion('Audio'), confirm: null }
    expect(addAllTags([name, suggestion('SMD'), blocked], 32)).toBeUndefined()
    expect(addAllTags([], 32)).toBeUndefined()
    expect(addAllTags([suggestion('SMD'), suggestion('Audio')], 2)).toBeUndefined()
    expect(addAllTags([suggestion('SMD'), suggestion('Audio')], 3)?.count).toBe(2)
  })
})

describe('tagsMoved', () => {
  it('holds from a save of the Part’s tags until its suggestions are read again', () => {
    expect(tagsMoved(batchWith(['Bench']), suggestion('SMD'))).toBe(false)
    expect(tagsMoved(batchWith(['Bench', 'Audio']), suggestion('SMD'))).toBe(true)
    expect(tagsMoved(batchWith(['Bench', 'Audio']), name)).toBe(false)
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
