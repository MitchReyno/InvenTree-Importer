import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { captureService } from '#/capture/capture.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { estimate } from '#test/support/field-figures.ts'
import { formedBatch, type Batch } from '#test/support/lot-pipeline.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import type { ManualConfig } from './authority.service.ts'
import { manualService } from './manual.service.ts'
import { facts, ledLot } from '#test/support/lead-facts.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'

useSystemClock()

/** The pool, recording the text of every statement its transactions run. */
function recorded(pool: Pool) {
  const statements: string[] = []

  const connect = async () => {
    const client = await pool.connect()
    return new Proxy(client, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target)
        if (typeof value !== 'function') {
          return value
        }
        if (key !== 'query') {
          return value.bind(target) as unknown
        }
        return (...args: unknown[]) => {
          const [query] = args as [string | { text: string }]
          statements.push(typeof query === 'string' ? query : query.text)
          return (value as (...given: unknown[]) => unknown).apply(target, args)
        }
      },
    }) as PoolClient
  }

  const spied = new Proxy(pool, {
    get(target, key) {
      const value: unknown = key === 'connect' ? connect : Reflect.get(target, key, target)
      return typeof value === 'function' && key !== 'connect'
        ? (value.bind(target) as unknown)
        : value
    },
  })
  return { pool: spied, statements }
}

/** A batch with an agent's accepted quantity on one lot, so the reads have agent values to use. */
async function workedBatch(t: Parameters<typeof formedBatch>[0]) {
  const batch = await formedBatch(t)
  const lead = await running(batch.fixture, batch.leadAttempt)
  const led = await ledLot(batch)
  const published = await result(
    tools(batch).propose(lead, facts(led, { quantity: estimate(led, '50', 'high') })),
  )
  assert.strictEqual(published.ok, true, JSON.stringify(published))
  return batch
}

async function addLots(batch: Batch, count: number) {
  const { fixture, batchId } = batch
  const capture = captureService(fixture.api.pool, fixture.config)
  for (let index = 0; index < count; index += 1) {
    const { revision } = await snapshotOf(fixture, batchId)
    await capture.edit(batchId, randomUUID(), {
      expected_revision: revision,
      change: { kind: 'add_lot', label: `Extra ${index}`, note: '', part_subject_id: null },
    })
  }
}

describe('the Review and Changes reads as a batch grows', () => {
  for (const mediaEnabled of [true, false]) {
    test(`read the batch once however many lots it has, with media ${mediaEnabled ? 'on' : 'off'}`, async (t) => {
      const batch = await workedBatch(t)
      const { fixture, batchId } = batch
      const config: ManualConfig = { ...fixture.config, mediaEnabled } as ManualConfig

      const count = async () => {
        const manual = recorded(fixture.db.pool)
        await manualService(manual.pool, config, undefined, undefined).workspace(batchId)
        const review = recorded(fixture.db.pool)
        await operatorReviewService(review.pool, config).read(batchId)
        return { manual: manual.statements.length, review: review.statements.length }
      }

      const few = await count()
      const added = 6
      await addLots(batch, added)
      const many = await count()
      const perLot = {
        manual: (many.manual - few.manual) / added,
        review: (many.review - few.review) / added,
      }
      const seen = JSON.stringify({ few, many, perLot })
      // Changes looks up each of a lot's subjects' reviews; nothing reads the batch again.
      assert.isAtMost(perLot.manual, 2, seen)
      assert.strictEqual(perLot.review, 0, seen)
    })
  }
})
