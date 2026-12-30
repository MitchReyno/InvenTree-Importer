import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { PoolClient } from 'pg'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import {
  datasheetPlan,
  placedKeys,
  type DatasheetOn,
} from '#test/support/manufacturer-datasheets.ts'
import { nothingLeft, stepAskers, type StepLot, type UnmadeStep } from './nothing-left.service.ts'

const [RUN, LATER] = [testId('9', 1), testId('9', 2)]

const lot = (fields: Partial<StepLot> = {}): StepLot => ({
  id: testId('a', 1),
  retired: false,
  excluded: false,
  live: null,
  ...fields,
})
const added = lot({ live: { runId: RUN } })
const taken = lot({ live: { runId: LATER } })
const open = lot()

const step = (
  { kind = 'parameter_change', ...state }: Partial<SupportedState>,
  lots: StepLot[],
  fields: Partial<UnmadeStep> = {},
): UnmadeStep => ({
  state: { kind, conflict: null, ruledOutBy: null, ...state } as SupportedState,
  lots,
  cleared: false,
  onlyByHand: false,
  recordUnmade: false,
  ...fields,
})

describe('nothing-left.service', () => {
  test('a step asks while a lot that could send it is open, whatever stopped it', () => {
    for (const state of [
      {},
      { conflict: 'parameter_present' as const },
      { ruledOutBy: 'kept_as_found' as const },
    ]) {
      assert.isFalse(nothingLeft(RUN, step(state, [taken, open])))
    }
  })

  test('a step ends once later rounds have its lots, or they are excluded', () => {
    assert.isTrue(nothingLeft(RUN, step({}, [taken, lot({ excluded: true })])))
    // Its own round added this lot, so the step can only go in by hand.
    assert.isFalse(nothingLeft(RUN, step({}, [taken, added])))
  })

  test('a step on what its round made asks, though a later round has its lot', () => {
    const byHand = { onlyByHand: true }
    assert.isFalse(nothingLeft(RUN, step({ kind: 'parameter' }, [taken], byHand)))
    assert.isFalse(nothingLeft(RUN, step({ kind: 'parameter' }, [lot({ excluded: true })], byHand)))
  })

  test('a step ends when it was cleared, had nothing to add, or needs what was kept', () => {
    assert.isTrue(nothingLeft(RUN, step({}, [added], { cleared: true })))
    assert.isTrue(nothingLeft(RUN, step({ conflict: 'parameter_present' }, [added])))
    assert.isTrue(nothingLeft(RUN, step({ ruledOutBy: 'kept_as_found' }, [added])))
    assert.isFalse(nothingLeft(RUN, step({ ruledOutBy: 'not_made' }, [added])))
    assert.isFalse(nothingLeft(RUN, step({ conflict: 'part_locked' }, [added])))
    // Found after a lost send, which may still land.
    assert.isFalse(nothingLeft(RUN, step({ conflict: 'link_not_attributed' }, [added])))
  })

  test('a lot split or merged since asks for its own stock, but not for a change to a Part', () => {
    const retired = [lot({ retired: true })]
    assert.isFalse(nothingLeft(RUN, step({}, retired)))
    assert.isTrue(nothingLeft(RUN, step({ kind: 'stock_tags' }, retired)))
    assert.isTrue(nothingLeft(RUN, step({ kind: 'create_stock' }, retired, { recordUnmade: true })))
  })

  test('a step for no lot asks, since nothing says it is settled', () => {
    assert.isFalse(nothingLeft(RUN, step({}, [])))
  })
})

describe('stepAskers', () => {
  /** Who asks for the pages and book on a manufacturer part, once its lot chose `company`. */
  async function askersOf(on: DatasheetOn, company: string | null | undefined) {
    const { plan } = datasheetPlan(on)
    const lot = plan.operations[0]!.operationKey
    const chosen = {
      lot_id: lot,
      part_pk: '144',
      role: 'manufacturer',
      company_pk: company,
      draft_id: null,
      supplier_draft_id: null,
    }
    const rows = company === undefined ? [] : [chosen]
    const query = (sql: unknown) =>
      Promise.resolve({ rows: JSON.stringify(sql).includes('company_part') ? rows : [] })
    const askers = await stepAskers({ query } as unknown as PoolClient, testId('b', 1), plan, [])
    return placedKeys(on).map(
      (key) => askers.has(key) && [...askers.get(key)!].map((id) => id === lot),
    )
  }

  test('a file for a manufacturer part InvenTree has is for the lot that chose it, till it clears it', async () => {
    assert.deepEqual(await askersOf('held', '7'), [[true], [true]])
    assert.deepEqual(await askersOf('held', null), [[], []])
    // Nothing says who asked, so every line that needs it does.
    assert.deepEqual(await askersOf('held', undefined), [false, false])
    assert.deepEqual(await askersOf('new', null), [false, false])
  })
})
