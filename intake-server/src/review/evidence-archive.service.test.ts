import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import {
  encodeEvidenceArchive,
  evidenceArchive,
} from '#/execution/record-files/evidence-archive.ts'
import { evidenceFile } from '#test/support/evidence-archives.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { MADE_ORDER, orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import { planWithArchive, preparationArchive } from './evidence-archive.service.ts'

const PREPARATION = testId('6', 1)
const MIB = 1024 * 1024
const FILES = [
  evidenceFile(1, 'bag.jpg', MIB),
  evidenceFile(2, 'scan.pdf', 11 * MIB, 'application/pdf'),
]
const LIST = encodeEvidenceArchive(evidenceArchive(FILES)!)

const named = (plan: EffectsPlan): EffectsPlan => ({
  ...plan,
  recordFiles: { basisDigest: 'a'.repeat(64) },
})
const ordering = (order: Parameters<typeof orderOf>[0] = {}) =>
  named(orderPlan(orderOf({ lots: [orderLot(1)], ...order })).plan)

/** A database whose order has this confirmed list, or that kept this one for a preparation. */
async function database({ confirmed, kept }: { confirmed?: Buffer; kept?: Buffer } = {}) {
  const asked: string[] = []
  const { pool } = fakePool([
    {
      match: /executor_record_file/,
      reply: (values) => {
        asked.push('confirmed')
        const has = values.some((value) => Buffer.isBuffer(value) && confirmed?.equals(value))
        return has ? [['file']] : []
      },
    },
    { match: /manual_preparation_archive/, reply: () => (kept ? [[kept]] : []) },
  ])
  return { asked, client: (await pool.connect()) as PoolClient }
}

describe('evidence-archive.service', () => {
  test('a new order gets the list the plan then names, and the page says what it holds', async () => {
    const { client, asked } = await database()

    const { plan, list, preview } = await planWithArchive(client, ordering(), FILES, true)

    assert.deepEqual(list, LIST)
    assert.deepEqual(plan.recordFiles, {
      basisDigest: 'a'.repeat(64),
      archiveDigest: LIST.digest.toString('hex'),
    })
    assert.deepInclude(preview, { chosen: true, held_already: false, file_count: '1' })
    assert.deepEqual(preview!.left_out, [{ name: '002 scan.pdf', byte_size: String(11 * MIB) }])
    assert.isEmpty(asked, 'a new order can have none yet')
  })

  test('an order that has the same files is said to, and the plan still names them', async () => {
    const plan = ordering({ prior: MADE_ORDER, status: 'placed', create: null })
    const held = async (confirmed?: Buffer) => {
      const { client } = await database(confirmed && { confirmed })
      const planned = await planWithArchive(client, plan, FILES, true)
      assert.property(planned.plan.recordFiles, 'archiveDigest')
      return planned.preview!.held_already
    }

    assert.isTrue(await held(LIST.digest))
    assert.isFalse(await held(Buffer.alloc(32)))
    assert.isFalse(await held())
  })

  test('one left out is only offered, and a round without an order or evidence has none', async () => {
    const { client } = await database()
    const unordered = named(newRecordsPlan({ version: 5, makes: 'stock' }).plan)
    const plan = ordering()

    const left = await planWithArchive(client, plan, FILES, false)
    assert.strictEqual(left.plan, plan)
    assert.isNull(left.list)
    assert.isFalse(left.preview!.chosen)
    assert.deepEqual(await planWithArchive(client, unordered, FILES, true), {
      plan: unordered,
      list: null,
    })
    assert.deepEqual(await planWithArchive(client, plan, [], true), { plan, list: null })
  })

  test('a kept list is read back only as the one its plan names', async () => {
    const { plan } = await planWithArchive((await database()).client, ordering(), FILES, true)
    const read = async (kept?: Buffer, of = plan) =>
      preparationArchive((await database(kept && { kept })).client, PREPARATION, of)

    assert.deepEqual(await read(LIST.bytes), evidenceArchive(FILES))
    assert.isNull(await read(LIST.bytes, ordering()))
    await expect(read()).rejects.toMatchObject({ code: 'retained_preparation_corrupt' })
    await expect(read(Buffer.from('{}'))).rejects.toThrow()
  })
})
