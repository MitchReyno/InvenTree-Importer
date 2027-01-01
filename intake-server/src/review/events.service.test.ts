import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { fakeTables } from '#test/support/fake-tables.ts'
import { publishManualRun } from './events.service.ts'

const RUN = testId('a', 1)
const STREAM = testId('a', 2)
const BATCH = testId('a', 3)

/** A run and its batch's stream, at its seventh event. */
function published() {
  const tables = {
    ui_stream: [{ id: STREAM, head: '7' }],
    ui_event: [] as Record<string, unknown>[],
  }
  const run = {
    match: 'FROM public.manual_run WHERE id=$1',
    reply: ([id]: readonly unknown[]) =>
      id === RUN ? [{ stream_id: STREAM, batch_id: BATCH }] : [],
  }
  return { ...fakeTables(tables, [run]), tables }
}

describe('events.service', () => {
  test('a changed run is the next event of its batch’s stream', async () => {
    const { pool, tables } = published()

    await publishManualRun(await pool.connect(), RUN)

    assert.strictEqual(String(tables.ui_stream[0]!.head), '8')
    const [event] = tables.ui_event
    assert.deepInclude(event, { stream_id: STREAM, kind: 'manual_run_changed' })
    assert.strictEqual(String(event!.sequence), '8')
    assert.deepEqual(JSON.parse(String(event!.public_bytes)), { batch_id: BATCH, run_id: RUN })
  })

  test('a run that does not exist publishes nothing', async () => {
    const { pool, tables } = published()

    await expect(publishManualRun(await pool.connect(), testId('a', 9))).rejects.toThrow(
      'manual_run_missing',
    )
    assert.lengthOf(tables.ui_event, 0)
  })

  test('nor does one whose stream is gone', async () => {
    const run = { stream_id: STREAM, batch_id: BATCH }
    const { pool, queries } = fakePool([
      { match: 'FROM public.manual_run', reply: () => [run] },
      { match: /^update "ui_stream"/, reply: () => [] },
    ])

    await expect(publishManualRun(await pool.connect(), RUN)).rejects.toThrow('stream_missing')
    assert.isFalse(queries.some(({ text }) => text.startsWith('insert')))
  })
})
