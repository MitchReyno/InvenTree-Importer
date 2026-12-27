import { assert, describe, expect, test } from 'vitest'
import { cataloguePlan, SMALL } from '#test/support/catalogue-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun, LATER_RUN } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { deletedReply, written } from '#test/support/fake-inventory.ts'
import { requireSupportedIndex } from './effects-index.service.ts'

useSystemClock()

/** A settled run that made one category, and its record as a later plan names it. */
async function settled() {
  let gone = false
  const { plan, keys } = cataloguePlan(SMALL.memory)
  const run = await effectsRun(plan, (call) =>
    gone && call[0] === 'readSupported' ? deletedReply('create_category') : undefined,
  )
  await run.apply()
  const { createIntentId, remotePks } = await run.state(keys.memory)
  const memory = { runId: RUN.runId, intentId: createIntentId!, pk: remotePks[0]! }
  const part = await run.state(keys.createPart)
  const partPrior = {
    runId: RUN.runId,
    intentId: part.createIntentId!,
    pk: part.remotePks[0]!,
  }
  return {
    ...run,
    keys,
    memory,
    partPrior,
    async deleteMemory() {
      gone = true
      await run.apply([await run.recover(keys.memory, 'verify_effect')])
    },
  }
}

describe('effects-index.service', () => {
  test('a later run uses a category by its PK, and never makes it again', async () => {
    const { applyRun, approveLater, client, inventory, memory, partPrior, tables } = await settled()
    const later = cataloguePlan({ ...SMALL.memory, priors: { memory }, partPrior, lines: 20 })

    await approveLater(later.plan)
    await requireSupportedIndex(client, LATER_RUN.runId, later.plan)
    assert.lengthOf(tables.executor_record_identity!, 1)
    assert.deepInclude(tables.executor_record_identity![0], { kind: 'category' })

    const sent = inventory.writes().length
    await applyRun(LATER_RUN.runId, later.plan)
    assert.deepEqual(inventory.writes().slice(sent).map(written), ['create_stock', 'sendStockLink'])
  })

  test('a plan that would make it again, or names another record, is refused', async () => {
    for (const [change, code] of [
      [null, 'unique constraint: executor_record_identity'],
      [{ pk: '14009' }, 'prior_record_unconfirmed'],
      [{ runId: LATER_RUN.runId }, 'prior_record_binding_invalid'],
    ] as const) {
      const { approveLater, memory, partPrior } = await settled()
      const priors = change ? { memory: { ...memory, ...change } } : {}
      const { plan } = cataloguePlan({ ...SMALL.memory, priors, partPrior, lines: 20 })
      await expect(approveLater(plan)).rejects.toThrow(code)
    }
  })

  test('a plan can’t use one its run found deleted', async () => {
    const { approveLater, deleteMemory, memory, partPrior } = await settled()
    await deleteMemory()
    const { plan } = cataloguePlan({ ...SMALL.memory, priors: { memory }, partPrior, lines: 20 })
    await expect(approveLater(plan)).rejects.toThrow('prior_record_unconfirmed')
  })
})
