import type { CaptureLotContextDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { driverRow, keepInserted } from '#test/support/driver-rows.ts'
import { readCaptureContexts, retainCaptureContext } from './context.service.ts'
import { captureContexts } from './schema.ts'

const CONTEXT = testId('b', 3)
const LOT = testId('a', 1)
const owner = {
  batchId: testId('b', 1),
  actorId: testId('b', 2),
  targetId: testId('b', 4),
  targetContextId: CONTEXT,
}
const supplier = {
  model: 'company',
  pk: '7',
  observation_id: testId('f', 1),
  target_context_id: CONTEXT,
}

const OBSERVED = [supplier.observation_id, owner.batchId, owner.targetId, CONTEXT, supplier.pk]

const context = (fields: object = {}) =>
  ({
    supplier: { mode: 'inherit' },
    purchase_date: { mode: 'inherit' },
    tags: { mode: 'inherit' },
    ...fields,
  }) as CaptureLotContextDto

/** The context table, and the mapping company 7 was observed with, by its complete reference. */
function store(mapping: unknown = { kind: 'company', supplier: true, manufacturer: false }) {
  const written: Record<string, unknown>[] = []
  const { pool } = fakePool([
    {
      match: 'insert into "capture_context"',
      reply: keepInserted(captureContexts, written),
    },
    {
      match: 'from "capture_context"',
      reply: () => written.map((row) => driverRow(captureContexts, row)),
    },
    {
      match: 'from "capture_observation"',
      reply: (values) => (OBSERVED.every((value) => values.includes(value)) ? [[mapping]] : []),
    },
  ])
  const client = pool as unknown as PoolClient
  return {
    client,
    written,
    retain: (value: CaptureLotContextDto, subject: string | null = LOT) =>
      retainCaptureContext(client, owner, subject, '9007199254740993', value),
  }
}

describe('context.service', () => {
  test('a context is retained for its subject and read back with its exact version', async () => {
    const value = context({
      supplier: { mode: 'set', value: supplier },
      purchase_date: { mode: 'set', value: '2024-02-29' },
    })
    const { client, retain } = store()
    await retain(value)
    const [record, ...others] = await readCaptureContexts(client, owner.batchId)

    assert.deepEqual(others, [])
    assert.deepEqual(record, {
      id: record!.id,
      subject_id: LOT,
      version: '9007199254740993',
      value,
      actor_id: owner.actorId,
      created_at: '2026-01-01T00:00:00.000Z',
    })
  })

  test('a date no calendar has is refused', async () => {
    for (const value of ['2025-02-29', '2025-04-31']) {
      const { retain, written } = store()

      await expect(
        retain(context({ purchase_date: { mode: 'set', value } })),
        value,
      ).rejects.toMatchObject({ code: 'invalid_calendar_date' })
      assert.deepEqual(written, [])
    }
  })

  test('a supplier must have been observed here as one', async () => {
    const chosen = context({ supplier: { mode: 'set', value: supplier } })
    for (const mapping of [
      { kind: 'company', supplier: false, manufacturer: true },
      { kind: 'part' },
      null,
    ]) {
      await expect(store(mapping).retain(chosen), JSON.stringify(mapping)).rejects.toMatchObject({
        code: 'invalid_supplier_reference',
      })
    }
    for (const change of [{ pk: '8' }, { observation_id: testId('f', 2) }]) {
      const unseen = context({ supplier: { mode: 'set', value: { ...supplier, ...change } } })
      await expect(store().retain(unseen)).rejects.toMatchObject({
        code: 'invalid_supplier_reference',
      })
    }
    const older = { ...supplier, target_context_id: testId('b', 9) }
    await expect(
      store().retain(context({ supplier: { mode: 'set', value: older } })),
    ).rejects.toMatchObject({ code: 'invalid_reference' })
  })

  test('the batch has nothing to inherit from', async () => {
    await expect(store().retain(context(), null)).rejects.toThrow('invalid_contract')
  })
})
