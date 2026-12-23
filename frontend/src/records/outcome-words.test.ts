import { describe, expect, it } from 'vitest'
import { outcomeWords, valueWhy } from './outcome-words'

describe('outcomeWords', () => {
  it('gives each reason a value is unconfirmed, and what the operator does about it', () => {
    expect(
      outcomeWords({ used: 'provisional', reasons: ['low', 'no_sources'], blocks: true }),
    ).toBe(
      'Unconfirmed because its confidence is Low and it has no sources, for an important field. Confirm or replace it before approving the lot.',
    )
    expect(outcomeWords({ used: 'provisional', reasons: ['medium'], blocks: false })).toBe(
      'Unconfirmed because its confidence is Medium. Not imported unless confirmed.',
    )
  })

  it('names the other of the pair when only that one is in doubt', () => {
    expect(outcomeWords({ used: 'provisional', waits_on: 'mpn', blocks: true })).toBe(
      'Unconfirmed because the MPN it is saved with is. Confirm or replace it before approving the lot.',
    )
    expect(outcomeWords({ used: 'held', waits_on: 'manufacturer', blocks: true })).toBe(
      'Not used until the manufacturer’s question is answered.',
    )
  })

  it('says nothing about a value simply used', () => {
    expect(outcomeWords({ used: 'accepted', blocks: true })).toBeUndefined()
    expect(valueWhy('Printed on the label', { blocks: true })).toBe('Printed on the label.')
    expect(valueWhy(undefined, { blocks: true })).toBeUndefined()
  })
})
