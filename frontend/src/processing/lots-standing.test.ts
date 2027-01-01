import { describe, expect, it } from 'vitest'
import { lotsStanding } from './lots-standing'

const REVISIONS = ['7', '8']
const FLAGS = [false, true]

describe('lotsStanding', () => {
  it('is current only when nothing names a newer batch and no read may be out of date', () => {
    for (const match of REVISIONS) {
      for (const capture of REVISIONS) {
        for (const processing of [undefined, ...REVISIONS]) {
          for (const failed of FLAGS) {
            for (const captureFailed of FLAGS) {
              for (const due of FLAGS) {
                const standing = lotsStanding(
                  [
                    { revision: match, failed, due: due || failed },
                    { revision: capture, failed: captureFailed, due: false },
                  ],
                  [processing],
                )
                const newest = [match, capture, processing].includes('8') ? '8' : '7'
                const matchBehind = match !== newest || due || failed
                const captureBehind = capture !== newest
                const blocked = (matchBehind && failed) || (captureBehind && captureFailed)
                const said = blocked
                  ? 'unavailable'
                  : matchBehind || captureBehind
                    ? 'updating'
                    : 'current'
                const reads = { match, capture, processing, failed, captureFailed, due }
                expect({ ...reads, standing }).toEqual({ ...reads, standing: said })
              }
            }
          }
        }
      }
    }
  })

  it('compares revisions as numbers', () => {
    const read = (revision: string) => ({ revision, failed: false, due: false })

    expect(lotsStanding([read('10'), read('9')])).toBe('updating')
    expect(lotsStanding([read('10')], ['9'])).toBe('current')
  })
})
