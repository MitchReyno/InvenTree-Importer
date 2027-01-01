import { describe, expect, it } from 'vitest'
import { editFieldDraft, keepFieldDraft, savedUnseen, sentAfter, settleDraft } from './field-draft'

const trim = (value: string) => value.trim()

describe('settleDraft', () => {
  it('drops a draft the field already holds, and leaves any other alone', () => {
    const draft = { value: 'B', base: 'A' }
    expect(settleDraft(null, 'A')).toBeNull()
    expect(settleDraft(draft, 'B')).toBeNull()
    expect(settleDraft(draft, 'A')).toBe(draft)
    expect(settleDraft(draft, 'C')).toBe(draft)
  })

  it('counts a value the operator put there as seen: typed the same, or sent', () => {
    expect(settleDraft({ value: ' B ', base: 'A' }, 'B', trim)).toEqual({ value: ' B ', base: 'B' })
    expect(settleDraft({ value: 'C', base: 'A', sent: 'B' }, 'B')).toMatchObject({ base: 'B' })
  })

  it('holds an accepted draft only until something is read back', () => {
    const accepted = { value: 'B', base: 'A', acceptedOver: { saved: 'A' } }
    expect(settleDraft(accepted, 'A')).toBe(accepted)
    expect(settleDraft(accepted, 'C')).toBeNull()
  })

  it('compares objects by value, whatever order their keys are in', () => {
    const draft = { value: { company: '1', code: 'X' }, base: { company: '1', code: 'Y' } }
    expect(settleDraft(draft, { code: 'X', company: '1' })).toBeNull()
    expect(savedUnseen(draft, { code: 'Y', company: '1' })).toBe(false)
  })
})

describe('a draft and a value saved since', () => {
  it('is unseen until it is kept over', () => {
    const draft = editFieldDraft(null, 'B', 'A')
    expect(draft).toEqual({ value: 'B', base: 'A' })
    expect(savedUnseen(draft, 'A')).toBe(false)
    expect(savedUnseen(draft, 'C')).toBe(true)
    expect(savedUnseen(null, 'C')).toBe(false)

    const typed = editFieldDraft(draft, 'BB', 'C')
    expect(savedUnseen(typed, 'C')).toBe(true)
    expect(savedUnseen(keepFieldDraft(typed, 'C'), 'C')).toBe(false)
    expect(editFieldDraft(typed, 'C', 'C')).toBeNull()
  })

  it('forgets what was sent once kept, so that value saved again later is asked about', () => {
    const kept = keepFieldDraft({ value: 'D', base: 'A', sent: 'B' }, 'C')
    expect(savedUnseen(settleDraft(kept, 'B'), 'B')).toBe(true)
  })
})

describe('what a save may have left saved', () => {
  it.each([
    { name: 'its answer was lost', result: null, before: 'A', left: 'B' },
    { name: 'it was not applied', result: false, before: undefined, left: undefined },
    { name: 'an earlier one is still unknown', result: false, before: 'A', left: 'A' },
    { name: 'the same save was lost, then refused', result: false, before: 'B', left: undefined },
    { name: 'it was saved', result: true, before: 'A', left: undefined },
  ])('is known when $name', ({ result, before, left }) => {
    expect(sentAfter(result, 'B', before)).toBe(left)
  })
})
