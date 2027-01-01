import type { BatchRecordsDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import type { ErrorRecord } from '#/events/error-record.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { failDamaged, ProcessingError } from '#/processing/model.ts'
import { verifyBytes } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'
import { recordsReader, type RecordsReadOptions } from './reader.service.ts'

useSystemClock()

/** The operator's two lots, read as records; `broken` fails the read of Processing. */
function world(options: RecordsReadOptions = {}) {
  const state = { broken: null as (() => unknown) | null, executor: true, matchRead: true }
  const fake = fakeManualBatch({
    routes: [
      { match: "has_table_privilege('executor_run'", reply: () => [{ executor: state.executor }] },
      {
        match: /from "executor_/,
        reply: () => {
          if (!state.executor) {
            throw new Error('permission denied')
          }
          return []
        },
      },
      // `selectAttemptedJobs`, the first thing read of Processing
      {
        match: /^select .* from "processing_job" inner join "processing_lot_work"/,
        reply: () => {
          if (state.broken) {
            state.broken()
          }
          return []
        },
      },
      { match: /^RELEASE SAVEPOINT /, reply: () => [] },
      {
        // `selectBatchMatchIn`
        match: /from "processing_match" where "processing_match"\."batch_id" = \$1 order by/,
        reply: () => {
          if (!state.matchRead) {
            throw new ProcessingError('processing_capacity', 409)
          }
          return []
        },
      },
      // `selectAnswerDeliveries`: no session has been told anything
      { match: "AND i.idempotency_key LIKE 'answer:%'", reply: () => [] },
      // `selectPausedAmong` and `selectSettings`: nothing is paused or saved
      { match: /from "agent_(batch_pause|settings)"/, reply: () => [] },
    ],
  })
  const processing = {
    ...fake.config,
    profileId: 'shared-vm-agent/4',
    channelSecret: 'c'.repeat(32),
  } as unknown as ProcessingConfig
  const reader = (config: ProcessingConfig | undefined = processing) =>
    recordsReader(fake.pool, fake.config, config, false, options)
  return { ...fake, processing, reader, state }
}

/** The lots a stock item will be made for. */
const stockLots = ({ records }: BatchRecordsDto) =>
  records.flatMap(({ lot_ids, type }) => (type === 'stock_item' ? lot_ids : [])).sort()

describe('reader.service', () => {
  test('each lot is a record, whatever deployment reads it', async () => {
    const { pool, config, reader } = world()

    for (const read of [reader(), recordsReader(pool, config, undefined, false)]) {
      assert.deepEqual(stockLots(await read(BATCH)), LOTS)
    }
  })

  test('a role that can’t read rounds still reads the batch’s records', async () => {
    const { reader, state } = world()
    state.executor = false
    assert.deepEqual(stockLots(await reader()(BATCH)), LOTS)
  })

  test('the batch’s attention read has its Processing, stages and Match with it', async () => {
    const { pool, processing } = world()

    const read = await recordsWithProcessing(pool, processing, BATCH)

    assert.deepInclude(read.stageWork, { lots: 2, archived: false })
    assert.isDefined(read.matchWork)
    assert.deepEqual(read.fieldQuestions, [])
  })

  test('Processing that cannot be read leaves the records, but not the attention read', async (t) => {
    const logs = captureLogs(t)
    const { pool, processing, queries, reader, state } = world()
    state.broken = () => {
      throw new ProcessingError('processing_capacity', 409)
    }

    assert.deepEqual(stockLots(await reader()(BATCH)), LOTS)
    assert.deepEqual(stockLots(await reader()(BATCH)), LOTS)
    assert.isTrue(
      queries.some(({ text }) => text === 'ROLLBACK TO SAVEPOINT records_processing'),
      'the snapshot’s other reads go on',
    )
    await expect(recordsWithProcessing(pool, processing, BATCH)).rejects.toMatchObject({
      code: 'processing_capacity',
    })

    state.broken = null
    await reader()(BATCH)
    assert.deepEqual(
      logs.records.map(({ event, level, batch_id, part }) => [event, level, batch_id, part]),
      [
        ['records_part_left_out', 'warn', BATCH, 'records_processing'],
        ['records_part_readable_again', 'info', BATCH, 'records_processing'],
      ],
      'one record for the run of failures, and one when it is over',
    )

    state.broken = () => {
      throw new Error('connection_lost')
    }
    await expect(reader()(BATCH)).rejects.toThrow('connection_lost')
  })

  test('a Processing record that contradicts another is left out and logged; one that fails its digest fails the read', async (t) => {
    const logs = captureLogs(t)
    const { reader, state } = world()
    state.broken = () => failDamaged('retained_proposal_binding_invalid')
    assert.deepEqual(stockLots(await reader()(BATCH)), LOTS)
    state.broken = null
    await reader()(BATCH)
    const [left] = logs.records.filter(({ event }) => event === 'records_part_left_out')
    assert.strictEqual((left!.error as ErrorRecord).code, 'retained_proposal_binding_invalid')

    state.broken = () => verifyBytes(Buffer.from('a'), Buffer.alloc(32))
    await expect(reader()(BATCH)).rejects.toThrow('retained_bytes_corrupt')
  })

  test('confirming what no record offers is refused, and says so if Processing can’t be read', async () => {
    const { pool, config, reader, state } = world()
    const change = {
      kind: 'lot' as const,
      id: LOTS[0]!,
      quantity: { mode: 'set' as const, value: '5' },
    }
    const confirm = (read: ReturnType<typeof recordsReader>) =>
      transaction(pool, async (client) => {
        const { snapshot } = await captureInTransaction(client, config, BATCH)
        await read.checkProposed(client, snapshot, change)
      })
    const refused = { code: 'proposal_changed', statusCode: 409 }

    await expect(confirm(reader())).rejects.toMatchObject(refused)
    await expect(confirm(recordsReader(pool, config, undefined, false))).rejects.toMatchObject(
      refused,
    )
    const unavailable = { code: 'proposed_values_unavailable', statusCode: 409 }
    state.matchRead = false
    await expect(confirm(reader())).rejects.toMatchObject(unavailable)
    state.matchRead = true
    state.broken = () => {
      throw new ProcessingError('processing_capacity', 409)
    }
    await expect(confirm(reader())).rejects.toMatchObject(unavailable)
  })

  test('whether it has a deployment is asked in the read’s own snapshot', async () => {
    const seen: string[] = []
    const { reader } = world({
      afterCapture: async () => {
        seen.push('capture')
      },
      deployed: async () => {
        seen.push('deployed')
        return true
      },
    })

    await reader()(BATCH)

    assert.deepEqual(seen, ['capture', 'deployed'])
  })
})
