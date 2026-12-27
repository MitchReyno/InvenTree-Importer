import { assert, describe, test, type TestContext } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { EXISTING_PART } from '#test/support/effects-run-plan.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { onCreate, type Instead } from '#test/support/fake-inventory.ts'
import { placedStock } from './placed-stock.service.ts'

/** A finished run of two stock lines on a Part that may have a default location. */
async function stockRun(
  t: TestContext,
  { unplaced = true, defaultLocation }: { unplaced?: boolean; defaultLocation?: string } = {},
  instead?: Instead,
) {
  useClock(t, manualClock().clock)
  const run = await newRecordsRun({ version: 4, makes: 'stock', unplaced }, instead)
  if (defaultLocation) {
    run.inventory.setDefaultLocation(EXISTING_PART, defaultLocation)
  }
  await run.apply()
  const lines = run.plan.operations.map(({ operationKey }) => operationKey)
  return {
    ...run,
    lines,
    placed: async () =>
      Object.fromEntries(await placedStock(run.pool, RUN.runId, run.plan, await run.states())),
  }
}

describe('placed-stock.service', () => {
  test('only a line that names no location, old or new, is one InvenTree places', async (t) => {
    const { pool, plan } = await stockRun(t)
    const [named, made] = plan.operations
    const operations = [
      { ...named!, location: '43' },
      { ...made!, location: null, locationOperationKey: 'new' },
      { ...made!, operationKey: 'neither', location: null, locationOperationKey: null },
    ]

    const placed = await placedStock(pool, RUN.runId, { ...plan, operations }, [])

    assert.deepEqual(Object.fromEntries(placed), { neither: null })
  })

  test('stock sent with no location is confirmed in its Part’s default one, and says so', async (t) => {
    const run = await stockRun(t, { defaultLocation: '55' })

    const { state } = await run.snapshot()

    assert.strictEqual(state, 'settled_complete')
    assert.deepEqual(await run.placed(), { [run.lines[0]!]: '55', [run.lines[1]!]: '55' })
  })

  test('an item in no location is said to be in none, and one its line placed isn’t given', async (t) => {
    const none = await stockRun(t)
    assert.deepEqual(await none.placed(), { [none.lines[0]!]: null, [none.lines[1]!]: null })
    const asked = await stockRun(t, { unplaced: false, defaultLocation: '55' })
    assert.deepEqual(await asked.placed(), {})
  })

  test('an item found by a check is where that check read it', async (t) => {
    const run = await stockRun(t, { defaultLocation: '55' }, onCreate('create_stock', 'drop'))
    const [lost, other] = run.lines
    const unknown = { [lost!]: null, [other!]: null }
    assert.deepEqual(await run.placed(), unknown, 'the unknown line stops the run')

    await run.apply([await run.recover(lost!, { kind: 'name_record', remotePk: '7101' })])
    run.inventory.records.get('create_stock:7101')!.location = '56'
    assert.deepEqual(await run.placed(), { ...unknown, [lost!]: '55' })
    await run.apply([await run.recover(lost!, 'verify_effect')])

    assert.deepEqual(await run.placed(), { ...unknown, [lost!]: '56' })

    assert.strictEqual((await run.state(other!)).certainty, 'none')

    run.inventory.records.get('create_stock:7101')!.quantity = 1
    await run.apply([await run.recover(lost!, 'verify_effect')])
    assert.strictEqual((await run.state(lost!)).verification, 'missing_or_changed')
    assert.deepEqual(await run.placed(), unknown, 'a changed item isn’t the one added')
  })

  test('a check that couldn’t read the item leaves where it was', async (t) => {
    let down = false
    const run = await stockRun(t, { defaultLocation: '55' }, ([method]) =>
      down && method === 'readSupported' ? { status: 503, body: {} } : undefined,
    )
    const [line, other] = run.lines
    down = true
    await run.apply([await run.recover(line!, 'verify_effect')])

    assert.strictEqual((await run.state(line!)).verification, 'unavailable')
    assert.deepEqual(await run.placed(), { [line!]: '55', [other!]: '55' })
  })

  test('an item a later step finds deleted, or its Part, has no place, though it stays confirmed', async (t) => {
    const run = await stockRun(t, { defaultLocation: '55' })
    const [line, other] = run.lines
    const states = await run.states()
    assert.strictEqual((await run.state(line!)).certainty, 'confirmed')

    for (const gone of [{ recordDeleted: true }, { parentDeleted: true }]) {
      const found = states.map((state) =>
        state.operationKey === line ? { ...state, ...gone } : state,
      )
      const placed = await placedStock(run.pool, RUN.runId, run.plan, found)
      assert.deepEqual(Object.fromEntries(placed), { [line!]: null, [other!]: '55' })
    }
  })

  test('an item its reply named but didn’t confirm isn’t given a place', async (t) => {
    const body = [{ pk: 7101, location: 55, quantity: 1 }]
    const run = await stockRun(t, {}, onCreate('create_stock', { status: 201, body }))
    const { certainty, remotePks } = await run.state(run.lines[0]!)
    assert.deepEqual([certainty, remotePks], ['unknown', ['7101']])

    assert.deepEqual(await run.placed(), { [run.lines[0]!]: null, [run.lines[1]!]: null })
  })
})
