import { describe, expect, it } from 'vitest'
import { batchStanding, worstStanding, type Standing } from './standing'

const STANDINGS: Standing[] = ['current', 'updating', 'unavailable']
const REVISIONS = ['9', '10']

describe('worstStanding', () => {
  it('is unavailable before updating before current, and current of nothing', () => {
    expect(worstStanding(['current', 'unavailable', 'updating'])).toBe('unavailable')
    expect(worstStanding(['current', 'updating'])).toBe('updating')
    expect(worstStanding(['current', 'current'])).toBe('current')
    expect(worstStanding([])).toBe('current')
  })
})

describe('batchStanding', () => {
  it('is current only when every read is and none is from an older batch than any read names', () => {
    for (const first of STANDINGS) {
      for (const second of STANDINGS) {
        for (const one of REVISIONS) {
          for (const two of REVISIONS) {
            for (const other of [undefined, ...REVISIONS]) {
              const standing = batchStanding(
                [
                  { revision: one, standing: first },
                  { revision: two, standing: second },
                ],
                [other],
              )
              const newest = [one, two, other].includes('10') ? '10' : '9'
              const failed = [first, second].includes('unavailable')
              const due = [first, second].includes('updating') || one !== newest || two !== newest
              const said = failed ? 'unavailable' : due ? 'updating' : 'current'
              const reads = { first, second, one, two, other }
              expect({ ...reads, standing }).toEqual({ ...reads, standing: said })
            }
          }
        }
      }
    }
  })
})
