import { describe, expect, it } from 'vitest'
import { outcomeWords, valueWhy } from './outcome-words'

describe('valueWhy', () => {
  it('ends the agent’s reason as one sentence, however it was typed, and leaves out a blank one', () => {
    const outcome = { used: 'shown' as const }
    const shown = 'Shown for reference; it is never imported.'
    expect(valueWhy('The leads are bright. ', outcome)).toBe(`The leads are bright. ${shown}`)
    expect(valueWhy('Bright\n', outcome)).toBe(`Bright. ${shown}`)
    expect(valueWhy(' ', outcome)).toBe(shown)
    expect(valueWhy(' ', {})).toBeUndefined()
  })
})

describe('outcomeWords', () => {
  it('gives each reason a value is unconfirmed, and what the operator does about it', () => {
    expect(
      outcomeWords({ used: 'provisional', reasons: ['low', 'no_sources'], blocks: true }),
    ).toBe(
      'Unconfirmed because its confidence is Low and it has no sources, for an important field. Confirm or replace it before approving the lot.',
    )
    expect(outcomeWords({ used: 'provisional', reasons: ['medium'] })).toBe(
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

  it('says what an MPN or manufacturer read alone is missing', () => {
    expect(outcomeWords({ used: 'shown', waits_on: 'manufacturer' })).toBe(
      'Not imported without a manufacturer.',
    )
    expect(outcomeWords({ used: 'shown', waits_on: 'mpn' })).toBe('Not imported without an MPN.')
    expect(outcomeWords({ used: 'shown' })).toBe('Shown for reference; it is never imported.')
  })

  it('says nothing about a value simply used', () => {
    expect(outcomeWords({ used: 'accepted' })).toBeUndefined()
    expect(valueWhy('Printed on the label', {})).toBe('Printed on the label.')
    expect(valueWhy(undefined, {})).toBeUndefined()
  })
})
