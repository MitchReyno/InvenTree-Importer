import { describe, expect, it } from 'vitest'
import { recordRoundText, recordRoundWarns } from './record-round'

const round = { round_number: '2', run_id: null }

describe('recordRoundText', () => {
  it('gives the round and the number of what it made', () => {
    expect(recordRoundText({ ...round, outcome: 'made', pk: '47' })).toBe(
      'Round 2 made this in InvenTree as number 47. Later rounds use it as it is, so change it there, not here.',
    )
  })

  it('says when the batch no longer matches it, by the name it was made with', () => {
    const changed = { ...round, outcome: 'made', pk: '47', changed_since: true } as const
    expect(recordRoundText({ ...changed, made_as: 'Memory' })).toBe(
      'Round 2 made this in InvenTree as “Memory”, number 47. This batch no longer matches it, so a round that needs it can’t be prepared until it does.',
    )
    expect(recordRoundWarns(changed)).toBe(true)
    expect(recordRoundWarns({ ...round, outcome: 'made' })).toBe(false)
  })

  it('says a record was kept, deleted or is unconfirmed, and never that it was made', () => {
    const said = (['kept', 'gone', 'unknown'] as const).map((outcome) =>
      recordRoundText({ ...round, outcome }),
    )
    expect(said).toEqual([
      'Round 2 couldn’t confirm it made this. You kept the record in InvenTree as it is, and it differs from what’s shown here.',
      'Round 2 sent this to InvenTree, and it, or the Part it was for, has been deleted there since.',
      'Round 2 may have made this in InvenTree, but hasn’t confirmed it. Check that round before preparing again.',
    ])
    expect(recordRoundText({ ...round, outcome: 'kept', pk: '47' })).toContain(
      'You kept number 47 in InvenTree as it is',
    )
    expect(recordRoundWarns({ ...round, outcome: 'kept' })).toBe(true)
  })
})
