import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { PoolClient } from 'pg'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import {
  changesPlan,
  parameterChange,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { datasheetPlan, placedKeys } from '#test/support/manufacturer-datasheets.ts'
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
  const [FIRST, SECOND] = [testId('a', 1), testId('a', 2)]
  type Said = { lot: string; field: string; choice: string | null; number?: string }

  /** Who asks for each of the steps, once the lots of the plan said these in turn. */
  async function askersOf(plan: EffectsPlan, keys: string[], said: Said[]) {
    const [line] = plan.operations
    const two = {
      ...plan,
      operations: [FIRST, SECOND].map((operationKey) => ({ ...line!, operationKey })),
    }
    const rows = said.map(({ lot: lot_id, field, choice, number = null }) => {
      return { lot_id, part_pk: '144', field, choice, number }
    })
    const client = { query: () => Promise.resolve({ rows }) } as unknown as PoolClient
    const askers = await stepAskers(client, testId('b', 1), two, [])
    return keys.map((key) => (askers.has(key) ? [...askers.get(key)!] : 'all'))
  }

  test('a change is for the lots that confirmed that very change, until they clear it', async () => {
    const [value, bought] = [parameterChange(), supplierPartAddition()]
    const { plan } = changesPlan([value, bought])
    const keys = [value, bought].map(existingPartChangeKey)
    const wanted = { lot: FIRST, field: value.template, choice: value.value }
    const company = typeof bought.supplier === 'string' ? bought.supplier : bought.supplier.draftId
    const part = { lot: FIRST, field: 'supplier', choice: company, number: bought.sku }
    const others = [
      { ...wanted, lot: SECOND, choice: 'another value' },
      { ...part, lot: SECOND, number: 'ANOTHER' },
    ]

    assert.deepEqual(await askersOf(plan, keys, [wanted, part, ...others]), [[FIRST], [FIRST]])
    const cleared = [wanted, part].map((item) => ({ ...item, choice: null }))
    assert.deepEqual(await askersOf(plan, keys, [wanted, part, ...others, ...cleared]), [[], []])
    // One that confirms something else instead hasn't cleared it.
    const replaced = [{ ...wanted, choice: 'another value' }]
    assert.deepEqual(await askersOf(plan, keys, [wanted, part, ...replaced]), [[FIRST], [FIRST]])
    // Confirming something else after that doesn't bring the first back, but the same again does.
    const after = [wanted, part, ...cleared, ...replaced]
    assert.deepEqual(await askersOf(plan, keys, after), [[], []])
    assert.deepEqual(await askersOf(plan, keys, [...after, wanted]), [[FIRST], []])
    // Nothing says who asked, so every line that needs it does.
    assert.deepEqual(await askersOf(plan, keys, []), ['all', 'all'])
  })

  test('a file for a manufacturer part InvenTree has is for the lots that chose one', async () => {
    const { plan } = datasheetPlan('held')
    const chosen = { lot: FIRST, field: 'manufacturer', choice: '7', number: 'MPN-1' }
    const of = (said: Said[]) => askersOf(plan, placedKeys('held'), said)
    assert.deepEqual(await of([chosen]), [[FIRST], [FIRST]])
    assert.deepEqual(await of([chosen, { ...chosen, choice: null }]), [[], []])
    assert.deepEqual(await of([]), ['all', 'all'])
  })
})
