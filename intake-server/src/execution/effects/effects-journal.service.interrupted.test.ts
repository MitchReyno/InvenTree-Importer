import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { closeInterruptedWrites, latestSend } from './effects-journal.service.ts'

useSystemClock()

const { plan, keys } = newRecordsPlan({ version: 5, makes: 'stock', stockTags: ['NOS'] })
const ITEM = '7101'
const CRASH = new Error('crash')

/** A run that died once its update of `kind` was journalled and before any reply was kept. */
async function interrupted(kind: 'link_stock_barcode' | 'stock_tags') {
  const run = await effectsRun(plan)
  const step = plan.effects.find((effect) => effect.kind === kind)!
  const died = run.apply([], {
    checkpoint: async (at, requested) => {
      const wanted = run.tables.executor_supported_intent!.at(-1)
      if (
        at === 'intent_committed' &&
        requested === 'create' &&
        wanted?.operation_key === step.operationKey
      ) {
        throw CRASH
      }
    },
  })
  await died.then(
    () => assert.fail('the run was to crash'),
    (error: unknown) => assert.strictEqual(error, CRASH),
  )
  return { run, step }
}

describe('effects-journal.service, interrupted writes', () => {
  test('an update left open by a crash is recorded as lost on the item it named', async () => {
    for (const kind of ['link_stock_barcode', 'stock_tags'] as const) {
      const { run, step } = await interrupted(kind)
      assert.strictEqual(await latestSend(run.context, step), null)
      await closeInterruptedWrites(run.context, step, ITEM)
      const state = await run.state(step.operationKey)
      assert.deepInclude(state, { certainty: 'unknown', remotePks: [ITEM] })
      assert.strictEqual(await latestSend(run.context, step), state.createIntentId)
      await closeInterruptedWrites(run.context, step, ITEM)
      assert.strictEqual((await run.state(step.operationKey)).createIntentId, state.createIntentId)
    }
  })

  test('the latest of several finished sends is the one a read-back names', async () => {
    const run = await effectsRun(plan)
    await run.apply()
    const step = plan.effects.find((effect) => effect.operationKey === keys.newTags)!
    assert.strictEqual(
      await latestSend(run.context, step),
      (await run.state(keys.newTags)).createIntentId,
    )
  })
})
