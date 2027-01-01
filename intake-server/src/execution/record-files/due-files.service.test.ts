import { assert, describe, test } from 'vitest'
import { strictJson } from '@invimport/contracts/json'
import { decodeRecordBasis } from './basis.ts'
import { keepDueFiles, roundFiles } from './due-files.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { onCreate } from '#test/support/fake-inventory.ts'
import { recordFilesRun } from '#test/support/record-files-run.ts'

useSystemClock()

describe('due-files.service', () => {
  /** A `/5` run with its rows kept and its files made, but none sent. */
  async function world(...given: Parameters<typeof recordFilesRun>) {
    const run = await recordFilesRun(...given)
    await run.apply()
    const { client, plan, input, runId, approvalId } = run
    const basis = decodeRecordBasis(Buffer.from(input.basis), plan.recordFiles.basisDigest)
    const approval = {
      runId,
      approvalId,
      planDigest: 'f'.repeat(64),
      round: '1',
      approvedAt: input.approvedAt,
    }
    return {
      ...run,
      keep: () => keepDueFiles(client, plan, basis, approval, input.requestId),
      listed: async () => (await roundFiles(client, runId, plan, await run.states())).files,
      settled: async () => (await roundFiles(client, runId, plan, await run.states())).settled,
    }
  }

  test('a settled round owes each record it wrote to one file, kept once', async () => {
    const { keep, listed, tables } = await world({ makes: 'stock' })
    const owed = await listed()
    assert.lengthOf(owed, 2)
    assert.isTrue(owed.every(({ reason, over }) => reason === 'not_sent' && !over))

    assert.isTrue(await keep())
    const kept = structuredClone(tables.executor_record_file)
    assert.isTrue(await keep())

    assert.lengthOf(kept!, 2)
    assert.deepEqual(tables.executor_record_file, kept)
    assert.deepEqual(await listed(), owed)
  })

  test('each file says when its steps were sent and which round they were in', async () => {
    const { keep, tables } = await world({ makes: 'stock' })
    await keep()

    const said = strictJson(String(tables.executor_record_file![0]!.file_bytes)) as {
      import: Record<string, unknown>
      changes: Record<string, unknown>[]
    }

    assert.deepInclude(said.import, { round: '1' })
    assert.isTrue(said.changes.every(({ sent_at }) => typeof sent_at === 'string'))
  })

  test('an unsettled round owes nothing and keeps nothing', async () => {
    const { keep, listed, settled, tables } = await world(
      { makes: 'stock' },
      onCreate('create_stock', 'drop'),
    )

    assert.isFalse(await settled())
    assert.isFalse(await keep())
    assert.deepEqual(await listed(), [])
    assert.deepEqual(tables.executor_record_file, [])
  })
})
