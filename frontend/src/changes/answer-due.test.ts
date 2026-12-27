import { describe, expect, it } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import {
  catalogueRun,
  KEYS,
  LOST,
  lostAnswers,
} from '#/components/changes/fixtures/catalogue-round'
import { answerMinute, answerReadIn } from './answer-due'

const FROM = '2026-12-20T11:05:30.000Z'
const NOW = Date.parse(FROM)

const waiting = (from = FROM): ManualRunDto =>
  catalogueRun({
    [KEYS.memory]: {
      ...LOST,
      effect_answers: lostAnswers({ not_made_from: from, not_made_ready: false }),
    },
  })

describe('when to read a run again for its answer', () => {
  it.each([
    ['just after the time, when that is near', NOW - 20_000, 21_000],
    ['within a minute, in case this clock is slow', NOW - 3_600_000, 60_000],
    ['soon again, when the server still says it is early', NOW, 10_000],
    ['no faster for a clock that is hours ahead', NOW + 3_600_000, 10_000],
  ])('is %s', (_case, now, delay) => {
    expect(answerReadIn([catalogueRun({}), waiting()], now)).toBe(delay)
  })

  it('is the same for a file sent to a manufacturer part', () => {
    const file = catalogueRun({
      [KEYS.memory]: {
        ...LOST,
        kind: 'manufacturer_datasheet',
        effect_answers: lostAnswers({ not_made_from: FROM, not_made_ready: false }),
      },
    })
    expect(answerReadIn([file], NOW - 20_000)).toBe(21_000)
  })

  it('is the soonest of several', () => {
    const later = waiting('2026-12-20T11:06:00.000Z')
    expect(answerReadIn([later, waiting()], NOW - 5_000)).toBe(6_000)
  })

  it('is never once every answer is taken, or none is asked for', () => {
    expect(answerReadIn([catalogueRun({ [KEYS.memory]: LOST })], NOW)).toBe(false)
    expect(answerReadIn([], NOW)).toBe(false)
  })
})

it('shows a time at which the answer is taken, never one before it', () => {
  expect(answerMinute(FROM)).toBe('2026-12-20T11:06:00.000Z')
  expect(answerMinute('2026-12-20T11:05:00.000Z')).toBe('2026-12-20T11:05:00.000Z')
})
