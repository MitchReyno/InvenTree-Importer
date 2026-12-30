import { describe, expect, test } from 'vitest'
import type { ManualPreviewDto } from '@invimport/contracts'
import { keptChoices, shownChoices } from './order-choices'

function shown(ticks: { finishes?: boolean; attaches?: boolean }, remaining: string[] = []) {
  const { finishes, attaches } = ticks
  return {
    remaining_lot_ids: remaining,
    ...(finishes === undefined
      ? {}
      : { order_plan: { finishes: { offered: true, chosen: finishes, outstanding: [] } } }),
    ...(attaches === undefined ? {} : { evidence_archive: { chosen: attaches } }),
  } as unknown as ManualPreviewDto
}

describe('the ticks for a batch’s order', () => {
  test('the same lots are prepared again with every tick as it is shown', () => {
    expect(shownChoices(shown({ finishes: true, attaches: false }))).toEqual({
      finishes_order: true,
      attaches_archive: false,
    })
    expect(shownChoices(shown({}))).toEqual({})
    expect(shownChoices(null)).toEqual({})
  })

  test('other lots keep only the ticks taken off', () => {
    const off = { finishes_order: false, attaches_archive: false }
    expect(keptChoices(shown({ finishes: false, attaches: false }), {})).toEqual(off)
    expect(keptChoices(shown({ finishes: true, attaches: true }), off)).toEqual(off)
    expect(keptChoices(null, off)).toEqual(off)
    expect(keptChoices(shown({ finishes: true, attaches: true }), {})).toEqual({})
    // What is shown is the preparation before the operator put the tick back.
    const back = { finishes_order: true, attaches_archive: true }
    expect(keptChoices(shown({ finishes: false, attaches: false }), back)).toEqual({})
    expect(keptChoices(null, {})).toEqual({})
  })

  test('an order open only for its lots still to come isn’t one left open', () => {
    expect(keptChoices(shown({ finishes: false }, ['lot']), {})).toEqual({})
  })
})
