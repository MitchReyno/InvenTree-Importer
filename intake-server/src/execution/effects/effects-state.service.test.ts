import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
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

  /** A download answered 404 with a page over 64 KiB, whose body the journal doesn't keep. */
  const OVERSIZED = {
    request: { kind: 'download_part_attachment', pk: '13001', partPk: REUSED_PART },
    body: 'x'.repeat(70_000),
  }
  const REUSED_GONE = { request: { kind: 'get_part', pk: REUSED_PART }, body: PART_GONE }

  test('a 404 too large to keep proves nothing, and the run still reads', async () => {
    const stock = await derived(keys.reusedStock, { missing: [OVERSIZED] })
    assert.deepEqual([stock.certainty, stock.targetDeleted], ['none', false])
  })

  test('a 404 too large to keep hides no other reply’s proof', async () => {
    for (const missing of [
      [OVERSIZED, REUSED_GONE],
      [REUSED_GONE, OVERSIZED],
    ]) {
      assert.ok((await derived(keys.reusedStock, { missing })).targetDeleted)
      assert.ok(!(await derived(keys.existingStock, { missing })).targetDeleted)
    }
  })

  test('a retained request or reply that its digest doesn’t vouch for is refused', async () => {
    const other = sha256('another')
    for (const [reply, corrupt, error] of [
      [REUSED_GONE, { response_digest: other }, 'retained_bytes_corrupt'],
      [REUSED_GONE, { response_digest: null }, 'supported_result_authority_missing'],
      [REUSED_GONE, { request_digest: other }, 'retained_bytes_corrupt'],
      [OVERSIZED, { request_digest: other }, 'retained_bytes_corrupt'],
      [OVERSIZED, { response_digest: null }, 'supported_result_authority_missing'],
    ] as const) {
      const { pool } = fakeJournal({ missing: [{ ...reply, corrupt }] })
      await expect(provenDeleted(pool, RUN)).rejects.toThrow(error)
    }
  })
})
