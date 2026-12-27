import { describe, expect, it } from 'vitest'
import { ROUND_PROMISES } from '@invimport/contracts'
import { PROMISES, neverSent } from './promises'

describe('the promises', () => {
  it('have words for each key the server tests', () => {
    expect(Object.keys(PROMISES).sort()).toEqual(Object.keys(ROUND_PROMISES).sort())
  })

  it('name the page that has the control, unless they are read on it', () => {
    expect(PROMISES.corrected('Records')).toBe('Correct it in Records, then prepare again.')
    expect(PROMISES.corrected()).toBe('Correct it, then prepare again.')
    expect(PROMISES.confirmed_or_cleared('Records')).toBe(
      'Confirm it again or clear it in Records, then prepare again.',
    )
    expect(PROMISES.confirmed_or_cleared(undefined, true)).toBe(
      'Confirm it again or clear it before approving.',
    )
  })

  it('leave out what is done, or can’t be done here', () => {
    expect(PROMISES.part_unlocked()).toMatch(/^Unlock the Part/)
    expect(PROMISES.part_unlocked(true)).toBe('Prepare again.')
    expect(PROMISES.part_purchaseable(true)).toBe('Prepare again.')
    expect(PROMISES.other_or_fixed()).toBe('Prepare again if you fixed it there.')
    expect(PROMISES.other_or_fixed('Choose another')).toBe(
      'Choose another, or prepare again if you fixed it there.',
    )
    expect(PROMISES.said_not_made('set 1%')).toBe('Prepare again to set 1%.')
  })

  it('ask for a value again at once where it is gone, and only if it is where nobody looked', () => {
    expect(PROMISES.undone_confirmed('it')).toBe('Confirm it again, or clear it.')
    expect(PROMISES.undone_confirmed()).toMatch(/^If it’s been taken out .* confirm it again\.$/)
    expect(PROMISES.matched_again(true)).toMatch(/^If it’s been taken out .* check Match again/)
    expect(PROMISES.matched_again()).toBe('Check Match again, then confirm it again.')
  })
})

it('a step never sent says so for good only when no round can send it', () => {
  expect(neverSent(true)).toBe('Not sent, and never will be')
  expect(neverSent(false)).toBe('Not sent by this round')
})
