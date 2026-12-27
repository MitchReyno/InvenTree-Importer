import { expect, test } from 'vitest'
import type { MatchLotDto } from '@invimport/contracts'
import { matchLot } from '#/test/match'
import { render } from '#/test/render'
import { MatchedBy } from './MatchedBy'

const words = (match: MatchLotDto | undefined) =>
  render(<MatchedBy match={match} />).container.textContent

test('a lot’s keys are listed, with its batch code last', () => {
  const match = matchLot({
    keys: [
      { kind: 'batch_code', batch_code: 'L2348' },
      { kind: 'mpn', mpn: 'LM358N', manufacturer: 'Texas Instruments' },
      { kind: 'mpn', mpn: 'LM358' },
    ],
  })
  expect(words(match)).toMatch(/^LM358N \+ Texas InstrumentsLM358[^+]*L2348$/)
})

test('an earlier contribution is a match by its import reference', () => {
  expect(words(matchLot({ keys: [], contribution: { readable: false } }))).toBe('Import reference')
})

test.each([
  ['no search yet', undefined, '—'],
  ['no key', matchLot({ keys: [] }), '—'],
  ['nothing to search with', matchLot({ keys: [], searchable: false }), 'Nothing to search with'],
])('a lot with %s says so', (_name, match, expected) => {
  expect(words(match)).toBe(expected)
})
