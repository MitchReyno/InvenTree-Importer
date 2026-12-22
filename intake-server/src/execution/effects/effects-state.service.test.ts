import { assert, describe, expect, test } from 'vitest'
import { EXISTING_PART, REUSED_PART, everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { fakeJournal, RUN, type Journalled } from '#test/support/fake-supported-journal.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { provenDeleted, supportedStates } from './effects-state.service.ts'

describe('effects-state', () => {
  const { plan, keys } = everyEffectPlan()
  const PART = '900'
  const WRITE = '00000000-0000-4000-8000-000000000901'
  const PART_GONE = caseNamed('part_read_deleted').response.body

  const createdPart = {
    intentId: WRITE,
    operationKey: keys.createPart,
    certainty: 'confirmed' as const,
    remotePks: [PART],
    reply: { status: 201, body: { pk: 900 } },
  }

  /** One effect of the run, as derived from a journal holding `journalled`. */
  async function derived(key: string, journalled: Journalled) {
    const { pool, unknown } = fakeJournal(journalled)
    const states = await supportedStates(pool, RUN, plan)
    assert.deepEqual(unknown, [])
    return states.find((state) => state.operationKey === key)!
  }

  test('a created Part since deleted stays confirmed but may not be written to', async () => {
    const journalled = {
      creates: [createdPart],
      missing: [{ request: { kind: 'get_part', pk: PART }, body: PART_GONE }],
    }
    const part = await derived(keys.createPart, journalled)
    assert.strictEqual(part.certainty, 'confirmed')
    assert.ok(part.recordDeleted)
    assert.ok((await derived(keys.parameter, journalled)).targetDeleted)
    assert.ok(!(await derived(keys.existingStock, journalled)).targetDeleted)
  })

  test('a created Part InvenTree still answers for is neither deleted nor blocked', async () => {
    const journalled = { creates: [createdPart] }
    assert.ok(!(await derived(keys.createPart, journalled)).recordDeleted)
    assert.ok(!(await derived(keys.parameter, journalled)).targetDeleted)
  })

  test('an unknown write settles once its record and its Part are recorded as gone', async () => {
    const sent = {
      intentId: WRITE,
      operationKey: keys.parameterFill,
      certainty: 'unknown' as const,
      remotePks: ['5501'],
      reply: null,
    }
    const unsettled = await derived(keys.parameterFill, { creates: [sent] })
    assert.strictEqual(unsettled.certainty, 'unknown')
    const settled = await derived(keys.parameterFill, {
      creates: [sent],
      conflicts: [{ operationKey: keys.parameterFill, reason: 'part_missing' }],
    })
    assert.strictEqual(settled.certainty, 'none')
    assert.strictEqual(settled.conflict, 'part_missing')
  })

  test('only the Part a kept reply names is proven deleted', async () => {
    const { pool } = fakeJournal({
      missing: [{ request: { kind: 'get_part', pk: REUSED_PART }, body: PART_GONE }],
    })
    const deleted = await provenDeleted(pool, RUN)
    assert.ok(deleted.has({ model: 'Part', pk: REUSED_PART }))
    assert.ok(!deleted.has({ model: 'Part', pk: EXISTING_PART }))
  })

  test('a kept reply that no longer matches its digest proves nothing and is refused', async () => {
    const { pool } = fakeJournal({
      missing: [{ request: { kind: 'get_part', pk: REUSED_PART }, body: PART_GONE, altered: true }],
    })
    await expect(provenDeleted(pool, RUN)).rejects.toThrow('retained_bytes_corrupt')
  })
})
