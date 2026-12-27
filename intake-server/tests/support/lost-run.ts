import { assert, type TestContext } from 'vitest'
import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import { manualClock, useClock } from './clocks.ts'
import { newRecordsRun } from './effects-run.ts'
import { EXISTING_PART } from './effects-run-plan.ts'
import type { FakeExecutor } from './fake-executor.ts'
import { createdText, onCreate, type Fields, type Instead } from './fake-inventory.ts'
import type { NewRecords } from './new-records-plan.ts'

/** The stock line of a plan that only makes stock, as `/4` sends it. */
const LINE = { part: EXISTING_PART, location: '43', quantity: 2.5 }

interface Lost extends Pick<FakeExecutor, 'heldStock'> {
  records?: NewRecords
  /** The kind whose create is lost, and the run's key for it. */
  kind?: string
  instead?: Instead
  /** The existing Part's default location. */
  defaultLocation?: string
}

/** A run whose first create of `kind` was sent and got no answer, at the clock's start. */
export async function lostRun(
  t: TestContext,
  {
    records = { version: 4, makes: 'stock' },
    kind = 'create_stock',
    instead,
    heldStock,
    defaultLocation,
  }: Lost = {},
) {
  const time = manualClock()
  useClock(t, time.clock)
  // A drop loses the reply after the fake carried the create out; `unmake` takes the record back.
  const lost = onCreate(kind, 'drop')
  const run = await newRecordsRun(records, (call) => instead?.(call) ?? lost(call), { heldStock })
  if (defaultLocation) {
    run.inventory.setDefaultLocation(EXISTING_PART, defaultLocation)
  }
  assert.strictEqual((await run.apply()).state, 'recovery_required')
  const key = (await run.states()).find((state) => state.certainty === 'unknown')!.operationKey
  const sent = run.inventory.writes().length

  return {
    ...run,
    key,
    time,
    own: () => run.state(key),
    /** Removes the record the lost create made, as if InvenTree never got the request. */
    unmake: () =>
      [...run.inventory.records.keys()].forEach((name) => run.inventory.records.delete(name)),
    /** An item someone added in InvenTree by hand, equal to the line unless `fields` says. */
    addStock: (pk: string, fields: Fields = {}) =>
      run.inventory.records.set(`create_stock:${pk}`, {
        pk,
        ...LINE,
        batch: '',
        creation_date: createdText(time.clock.wallNow()),
        ...fields,
      }),
    async answer(answer: GivenAnswer) {
      const result = await run.apply([await run.recover(key, answer)])
      assert.lengthOf(run.inventory.writes(), sent, 'an answer sends nothing')
      return result
    },
  }
}

export const notMade = (...shownPks: string[]): GivenAnswer => ({
  kind: 'settle_not_made',
  shownPks,
})
export const found = (remotePk: string): GivenAnswer => ({ kind: 'name_record', remotePk })
